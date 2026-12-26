import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { uploadActivityMaterial } from '../../../../contract/classroomClient'
import { mockApi, renderAt } from '../../../../testing/pageHarness'
import { ActivityEditorPage } from './ActivityEditorPage'
import { memoryKV, setDraftBackend } from './draftStorage'

// 附件上傳與活動存檔、清單載入互相競速：學生不能因此收不到老師上傳的講義
jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, uploadActivityMaterial: jest.fn(), addActivityMaterialLink: jest.fn(), command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown> } = {}) => api(path, method, options.body),
  }
})

let counter = 0
beforeEach(() => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` } })
  setDraftBackend(memoryKV())
  jest.mocked(uploadActivityMaterial).mockReset()
})
afterAll(() => setDraftBackend(null))

const now = Math.floor(Date.now() / 1000)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 1, available_actions: [],
}
const draft = { title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: now + 86400 }
function view(extra: Record<string, unknown> = {}) {
  return {
    id: 'a-1', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null,
    draft, starts_at: null, ends_at: draft.ends_at, available_actions: ['update', 'publish', 'copy', 'delete'], ...extra,
  }
}
const pdf = (id: string, title: string) => ({ id, kind: 'pdf', display: 'pdf', title, source: '', url: null, video_id: null, page_count: 1, visible: true, readable: true })
const where = () => screen.getByTestId('where').textContent
const editorRoutes = <>
  <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
  <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
</>
const pick = (name: string) => fireEvent.change(screen.getByTestId('material-file'), { target: { files: [new File(['pdf'], name, { type: 'application/pdf' })] } })

const later = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 24)
function pickEnd() {
  fireEvent.click(screen.getByRole('button', { name: /^結束時間/ }))
  const picker = screen.getByRole('dialog', { name: '選擇日期' })
  fireEvent.click(within(picker).getByRole('button', { name: '下個月' }))
  fireEvent.click(within(picker).getByRole('button', { name: `${later.getFullYear()}年${later.getMonth() + 1}月24日` }))
  fireEvent.click(within(screen.getByRole('listbox', { name: '時' })).getByRole('option', { name: '23' }))
  fireEvent.click(within(screen.getByRole('listbox', { name: '分' })).getByRole('option', { name: '59' }))
  fireEvent.click(screen.getByRole('button', { name: '確認' }))
}

test('建立活動 while a PDF is still uploading waits for it and attaches it before publishing', async () => {
  let finish!: (value: unknown) => void
  jest.mocked(uploadActivityMaterial).mockImplementation(() => new Promise(resolve => { finish = resolve as typeof finish }))
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] },
    'POST /courses/c-1/activities': view({ id: 'a-9' }),
    'PUT /activities/a-9/materials': { items: [pdf('pdf-one', '講義.pdf')] },
    'GET /activities/a-9': view({ id: 'a-9' }), 'GET /activities/a-9/materials': { items: [] },
    'POST /activities/a-9/publish': view({ id: 'a-9', status: 'open' }),
  })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, editorRoutes)
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: draft.title } })
  fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: draft.scenario } })
  pickEnd()
  pick('講義.pdf')
  await waitFor(() => expect(uploadActivityMaterial).toHaveBeenCalled())

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '建立活動' })) })
  // 上傳還沒回來：活動不能先發布
  expect(calls.some(call => call.key === 'POST /activities/a-9/publish')).toBe(false)
  expect(screen.getByRole('button', { name: '建立活動' })).toBeDisabled()

  await act(async () => { finish(pdf('pdf-one', '講義.pdf')) })
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  const keys = calls.map(call => call.key)
  expect(calls.find(call => call.key === 'PUT /activities/a-9/materials')?.body).toEqual({ items: [{ id: 'pdf-one', visible: true }] })
  expect(keys.indexOf('PUT /activities/a-9/materials')).toBeLessThan(keys.indexOf('POST /activities/a-9/publish'))
})

test('a slow first materials list cannot wipe out a file: nothing can be added until it arrives', async () => {
  let finishList!: (value: unknown) => void
  jest.mocked(uploadActivityMaterial).mockResolvedValue(pdf('pdf-new', '新講義.pdf') as never)
  const calls = mockApi({
    'GET /activities/a-1': view(), 'GET /courses/c-1?role=teacher': course,
    'GET /activities/a-1/materials': () => new Promise(resolve => { finishList = resolve }),
    'PUT /activities/a-1': view(),
    'PUT /activities/a-1/materials': { items: [pdf('pdf-old', '舊講義.pdf'), pdf('pdf-new', '新講義.pdf')] },
  })
  renderAt('/teach/activities/a-1/edit', '/__none', null, editorRoutes)
  await screen.findByLabelText(/^活動名稱/)

  // 清單還在讀：上傳按鈕停用，偷塞進來的檔也不會送出去
  expect(screen.getByRole('button', { name: /上傳 PDF/ })).toBeDisabled()
  pick('搶先.pdf')
  expect(uploadActivityMaterial).not.toHaveBeenCalled()

  await act(async () => { finishList({ items: [pdf('pdf-old', '舊講義.pdf')] }) })
  expect(await screen.findByText('舊講義.pdf')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /上傳 PDF/ })).toBeEnabled()
  pick('新講義.pdf')
  expect(await screen.findByText('新講義.pdf')).toBeInTheDocument()

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await waitFor(() => expect(calls.some(call => call.key === 'PUT /activities/a-1/materials')).toBe(true))
  expect(calls.find(call => call.key === 'PUT /activities/a-1/materials')?.body)
    .toEqual({ items: [{ id: 'pdf-old', visible: true }, { id: 'pdf-new', visible: true }] })
})

test('先試一次 while a PDF is still uploading waits for it and gives the trial that PDF', async () => {
  let finish!: (value: unknown) => void
  jest.mocked(uploadActivityMaterial).mockImplementation(() => new Promise(resolve => { finish = resolve as typeof finish }))
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] },
    'POST /solo/trials': { trial_id: 't-1' },
  })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, editorRoutes)
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: draft.title } })
  fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: draft.scenario } })
  pick('講義.pdf')
  await waitFor(() => expect(uploadActivityMaterial).toHaveBeenCalled())

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '先試一次' })) })
  // 上傳還沒回來：試答不能先開、頁面不能先走
  expect(calls.some(call => call.key === 'POST /solo/trials')).toBe(false)
  expect(where()).toBe('/teach/courses/c-1/activities/new')

  await act(async () => { finish(pdf('pdf-one', '講義.pdf')) })
  await waitFor(() => expect(where()).toMatch(/^\/teach\/trials\/t-1\?/))
  expect(calls.find(call => call.key === 'POST /solo/trials')?.body)
    .toEqual({ title: draft.title, scenario: draft.scenario, material_ids: ['pdf-one'] })
})

test('取消 while 先試一次 waits for a PDF: no trial is opened and the page stays where the teacher went', async () => {
  let finish!: (value: unknown) => void
  jest.mocked(uploadActivityMaterial).mockImplementation(() => new Promise(resolve => { finish = resolve as typeof finish }))
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] },
    'POST /solo/trials': { trial_id: 't-1' },
  })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, <>
    {editorRoutes}
    <Route path="/teach/courses/:courseId" element={<p>課程頁</p>} />
  </>)
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: draft.title } })
  fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: draft.scenario } })
  pick('講義.pdf')
  await waitFor(() => expect(uploadActivityMaterial).toHaveBeenCalled())

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '先試一次' })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消' })) })
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))

  await act(async () => { finish(pdf('pdf-one', '講義.pdf')) })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(calls.some(call => call.key === 'POST /solo/trials')).toBe(false)
  expect(where()).toBe('/teach/courses/c-1')
})
