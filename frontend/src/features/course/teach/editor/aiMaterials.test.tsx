import { act, fireEvent, screen, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import {
  addActivityMaterialLink, ApiError, generateActivityDraft, typedApi, uploadActivityMaterial, type ActivityMaterial,
} from '../../../../contract/classroomClient'
import { mockApi, renderAt } from '../../../../testing/pageHarness'
import { materialKey } from '../../bank/AiDraftPanel'
import { ActivityEditorPage } from './ActivityEditorPage'
import { memoryKV, setDraftBackend } from './draftStorage'

// 新增活動頁的 AI 出題：老師放的 PDF 和連結一加入就帶進下方「給學生看的資料」，不等生成；
// 在 AI 出題按 × 也一併拿掉，在卡片上按 × 只從學生那邊拿掉。

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return {
    ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn(),
    uploadActivityMaterial: jest.fn(), addActivityMaterialLink: jest.fn(), typedApi: jest.fn(),
  }
})

const generate = jest.mocked(generateActivityDraft)
const upload = jest.mocked(uploadActivityMaterial)
const link = jest.mocked(addActivityMaterialLink)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 0, available_actions: [],
}
const RESULT = { title: '電車難題', scenario: '一輛失控的電車衝向五個人。', sources: [], suggestion: null }

function material(id: string, extra: Partial<ActivityMaterial> = {}): ActivityMaterial {
  return { id, kind: 'pdf', display: 'pdf', title: `${id}.pdf`, source: '', url: null, video_id: null, page_count: 3, visible: true, readable: true, ...extra }
}

let made = 0
beforeEach(() => {
  setDraftBackend(memoryKV())
  generate.mockReset().mockResolvedValue(RESULT)
  made = 0
  upload.mockReset().mockImplementation(async (_course, file) => material(`m-${++made}`, { title: file.name }))
  link.mockReset().mockImplementation(async (_course, url) => material(`m-${++made}`, { kind: 'link', display: 'embed', title: 'Trolley problem', url, source: 'wikipedia.org' }))
})
afterAll(() => setDraftBackend(null))

function open() {
  const calls = mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] } })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null,
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />)
  return calls
}

async function aiTab() {
  fireEvent.click(await screen.findByRole('tab', { name: 'AI 出題' }))
  return screen.getByRole('tabpanel', { name: 'AI 出題' })
}

const pdf = (name: string, size = 4096) => {
  const file = new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

function addUrl(panel: HTMLElement, url: string) {
  fireEvent.click(within(panel).getByRole('button', { name: /加入連結/ }))
  fireEvent.change(within(panel).getByLabelText('要加入的網址'), { target: { value: url } })
  fireEvent.click(within(panel).getByRole('button', { name: '加入' }))
}

function pasteText(panel: HTMLElement, text: string) {
  fireEvent.click(within(panel).getByRole('button', { name: /貼上文字/ }))
  fireEvent.change(within(panel).getByLabelText('要加入的文字'), { target: { value: text } })
  fireEvent.click(within(panel).getByRole('button', { name: '加入' }))
}

const card = () => screen.getByRole('region', { name: '給學生看的資料' })
const titles = () => within(card()).queryAllByRole('listitem').map(row => row.querySelector('strong')?.textContent)

async function generateNow(panel: HTMLElement, label = '生成題目') {
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: label })) })
}

const aiRows = (panel: HTMLElement) => within(panel).queryAllByRole('listitem').map(row => row.textContent ?? '')
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })

test('a PDF or link added to AI 出題 joins 給學生看的資料 at once, without generating; Word, pictures and text stay with the AI', async () => {
  open()
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('電車難題講義.pdf'), new File(['x'], '筆記.docx'), new File(['x'], '圖.png')] } })
  addUrl(panel, 'en.wikipedia.org/wiki/Trolley_problem')
  pasteText(panel, '老師的補充')
  // 五份都列在 AI 出題，列上不另外標示；只有 PDF 和連結進給學生看的資料
  expect(within(within(panel).getByRole('list', { name: '已加入的資料' })).getAllByRole('listitem')).toHaveLength(5)
  await settle()
  expect(generate).not.toHaveBeenCalled()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(upload.mock.calls[0][1].name).toBe('電車難題講義.pdf')
  expect(link).toHaveBeenCalledWith('c-1', 'https://en.wikipedia.org/wiki/Trolley_problem')
  expect(titles()).toEqual(['電車難題講義.pdf', 'Trolley problem'])
})

test('a failed generation keeps what was already brought in, and brings nothing twice', async () => {
  open()
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf')] } })
  await settle()
  generate.mockRejectedValue(new ApiError(504, 'AI_DRAFT_TIMEOUT'))
  await generateNow(panel)
  generate.mockResolvedValue(RESULT)
  await generateNow(panel, '生成題目')
  expect(upload).toHaveBeenCalledTimes(1)
  expect(titles()).toEqual(['講義.pdf'])
})

test('× in AI 出題 takes its copy out of 給學生看的資料 too', async () => {
  open()
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf'), pdf('補充.pdf')] } })
  addUrl(panel, 'https://en.wikipedia.org/wiki/Trolley_problem')
  await settle()
  expect(titles()).toEqual(['講義.pdf', '補充.pdf', 'Trolley problem'])

  fireEvent.click(within(panel).getByRole('button', { name: '移除「講義.pdf」' }))
  fireEvent.click(within(panel).getByRole('button', { name: /移除「en\.wikipedia\.org/ }))
  await settle()
  expect(titles()).toEqual(['補充.pdf'])
})

test('× in AI 出題 before its upload comes back keeps it out of 給學生看的資料', async () => {
  let finish!: (value: ActivityMaterial) => void
  upload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  open()
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf')] } })
  await settle()
  expect(upload).toHaveBeenCalledTimes(1)
  fireEvent.click(within(panel).getByRole('button', { name: '移除「講義.pdf」' }))
  await act(async () => { finish(material('m-late', { title: '講義.pdf' })) })
  await settle()
  expect(titles()).toEqual([])
})

test('× on the card takes it from the students only: AI 出題 keeps it, and adding it again does not bring it back', async () => {
  open()
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf')] } })
  addUrl(panel, 'https://en.wikipedia.org/wiki/Trolley_problem')
  await settle()
  fireEvent.click(within(card()).getByRole('button', { name: '移除「Trolley problem」' }))
  expect(titles()).toEqual(['講義.pdf'])
  expect(aiRows(panel).some(row => row.startsWith('en.wikipedia.org/wiki/Trolley_problem'))).toBe(true)

  // Generating still reads both, and brings nothing back.
  await generateNow(panel)
  expect(generate).toHaveBeenCalledTimes(1)
  const sent = generate.mock.calls[0][1]
  expect(sent.files.map(file => file.name)).toEqual(['講義.pdf'])
  expect(sent.urls).toEqual(['https://en.wikipedia.org/wiki/Trolley_problem'])
  await settle()
  expect(titles()).toEqual(['講義.pdf'])

  // The same page written another way, and a new PDF.
  addUrl(panel, 'https://www.en.wikipedia.org/wiki/Trolley_problem/#History')
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('補充.pdf')] } })
  await settle()
  expect(titles()).toEqual(['講義.pdf', '補充.pdf'])
  expect(upload).toHaveBeenCalledTimes(2)
  expect(link).toHaveBeenCalledTimes(1)
})

test('a PDF the teacher uploaded by hand is not brought in again', async () => {
  open()
  const panel = await aiTab()
  fireEvent.change(screen.getByTestId('material-file'), { target: { files: [pdf('講義.pdf')] } })
  expect(await within(card()).findByText('講義.pdf')).toBeInTheDocument()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf')] } })
  await settle()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(titles()).toEqual(['講義.pdf'])
  // Not AI 出題's copy: × there leaves the teacher's own upload alone.
  fireEvent.click(within(panel).getByRole('button', { name: '移除「講義.pdf」' }))
  await settle()
  expect(titles()).toEqual(['講義.pdf'])
})

test('one the server cannot show students is left out and counted', async () => {
  open()
  const panel = await aiTab()
  link.mockRejectedValueOnce(new ApiError(422, 'MATERIAL_LINK_UNSUPPORTED'))
  addUrl(panel, 'https://example.org/data.zip')
  await settle()
  expect(titles()).toEqual([])
  expect(within(card()).getByText('有 1 份 AI 出題用的資料沒辦法給學生看，沒有帶入。')).toBeInTheDocument()
})

// 下個月 24 日 23:59：用選擇器選，和老師的操作一樣
function pickEnd() {
  const later = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 24)
  fireEvent.click(screen.getByRole('button', { name: /^結束時間/ }))
  const picker = screen.getByRole('dialog', { name: '選擇日期' })
  fireEvent.click(within(picker).getByRole('button', { name: '下個月' }))
  fireEvent.click(within(picker).getByRole('button', { name: `${later.getFullYear()}年${later.getMonth() + 1}月24日` }))
  fireEvent.click(within(screen.getByRole('listbox', { name: '時' })).getByRole('option', { name: '23' }))
  fireEvent.click(within(screen.getByRole('listbox', { name: '分' })).getByRole('option', { name: '59' }))
  fireEvent.click(screen.getByRole('button', { name: '確認' }))
}

test('saving sends every listed material for students, the ones taken out not at all', async () => {
  const created = { id: 'a-9', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null,
    draft: { ...RESULT, starts_at: null, ends_at: 4102444800 }, starts_at: null, ends_at: 4102444800, available_actions: ['update'] }
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] },
    'POST /courses/c-1/activities': created, 'GET /activities/a-9': created, 'GET /activities/a-9/materials': { items: [] },
    'PUT /activities/a-9/materials': { items: [] },
  })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, <>
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
    <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
  </>)
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf'), pdf('不要.pdf')] } })
  await generateNow(panel)
  fireEvent.click(within(card()).getByRole('button', { name: '移除「不要.pdf」' }))
  pickEnd()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存至活動列表' })) })
  const put = calls.find(call => call.key === 'PUT /activities/a-9/materials')
  expect(put?.body).toEqual({ items: [{ id: 'm-1', visible: true }] })
})

/** pickEnd with queries that match a label or text instead of computing every element's role and
 * name: this page is large, and on a busy machine those role queries alone took this test past
 * Jest's 5 s. */
function pickEndByLabel() {
  const later = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 24)
  fireEvent.click(screen.getByLabelText(/^結束時間/))
  const picker = screen.getByLabelText('選擇日期')
  fireEvent.click(within(picker).getByLabelText('下個月'))
  fireEvent.click(within(picker).getByLabelText(`${later.getFullYear()}年${later.getMonth() + 1}月24日`))
  fireEvent.click(within(within(picker).getByLabelText('時')).getByText('23'))
  fireEvent.click(within(within(picker).getByLabelText('分')).getByText('59'))
  fireEvent.click(within(picker).getByText('確認'))
}

test('AI 出題\'s PDFs are saved for students, and one taken out with × is not sent at all', async () => {
  const created = { id: 'a-9', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null,
    draft: { ...RESULT, starts_at: null, ends_at: 4102444800 }, starts_at: null, ends_at: 4102444800, available_actions: ['update'] }
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] },
    'POST /courses/c-1/activities': created, 'GET /activities/a-9': created, 'GET /activities/a-9/materials': { items: [] },
    'PUT /activities/a-9/materials': { items: [] },
  })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, <>
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
    <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
  </>)
  // Label and text queries throughout (see pickEndByLabel).
  const tab = (await screen.findByText('AI 出題', { selector: '[role="tab"], [role="tab"] *' })).closest('[role="tab"]') as HTMLElement
  fireEvent.click(tab)
  const panel = document.getElementById(tab.getAttribute('aria-controls') ?? '') as HTMLElement
  // The panel says students will see them, and how to keep one from them.
  expect(within(panel).getByText(/PDF 和連結會一併加進「給學生看的資料」，學生看得到；.*請在那裡按 × 移除。/)).toBeInTheDocument()
  // They come in when dropped, without generating; the question is typed instead (the generate
  // path is in the 先試一次 test below).
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf'), pdf('解答.pdf')] } })
  await settle()
  const list = document.querySelector('[aria-labelledby="editor-materials"]') as HTMLElement
  expect([...list.querySelectorAll('li strong')].map(title => title.textContent)).toEqual(['講義.pdf', '解答.pdf'])
  expect(list.querySelector('input[type="checkbox"]')).toBeNull()
  fireEvent.click(within(list).getByLabelText('移除「解答.pdf」'))
  fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: RESULT.title } })
  fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: RESULT.scenario } })
  pickEndByLabel()
  await act(async () => { fireEvent.click(screen.getByText('儲存至活動列表')) })
  const put = calls.find(call => call.key === 'PUT /activities/a-9/materials')
  expect(put?.body).toEqual({ items: [{ id: 'm-1', visible: true }] })
})

test('先試一次 takes the list along as the trial\'s 老師的資料', async () => {
  mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] } })
  jest.mocked(typedApi).mockResolvedValue({ trial_id: 't-1' } as never)
  renderAt('/teach/courses/c-1/activities/new', '/__none', null,
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />)
  const panel = await aiTab()
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf')] } })
  await generateNow(panel)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /先試一次/ })) })
  expect(typedApi).toHaveBeenCalledWith('/solo/trials', 'POST', { body: { title: RESULT.title, scenario: RESULT.scenario, material_ids: ['m-1'] } })
  // The list waits in this tab for the way back (先試一次 leaves the page).
  expect(sessionStorage.length).toBe(1)
})

test('先試一次 leaves out a material students cannot see', async () => {
  mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] } })
  jest.mocked(typedApi).mockReset().mockResolvedValue({ trial_id: 't-1' } as never)
  renderAt('/teach/courses/c-1/activities/new', '/__none', null,
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />)
  const panel = await aiTab()
  // Only a list kept from before can hold a hidden one.
  upload.mockResolvedValueOnce(material('m-1')).mockResolvedValueOnce(material('m-2', { title: '解答.pdf', visible: false }))
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: [pdf('講義.pdf'), pdf('解答.pdf')] } })
  await generateNow(panel)
  expect(within(card()).getByText('學生看不到')).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /先試一次/ })) })
  expect(typedApi).toHaveBeenCalledWith('/solo/trials', 'POST', { body: { title: RESULT.title, scenario: RESULT.scenario, material_ids: ['m-1'] } })
})

test('materialKey treats the same link written two ways as one', () => {
  expect(materialKey({ kind: 'url', url: 'https://www.Example.org/a/' }))
    .toBe(materialKey({ kind: 'url', url: 'http://example.org/a#top' }))
  expect(materialKey({ kind: 'pdf', name: 'a.pdf', size: 1 })).not.toBe(materialKey({ kind: 'pdf', name: 'a.pdf', size: 2 }))
})
