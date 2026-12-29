import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError } from '../../../contract/classroomClient'
import { keepResource, resourceGeneration } from '../../../contract/resourceCache'
import { applyLocale } from '../../../i18n'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { ActivityEditorPage } from '../teach/editor/ActivityEditorPage'
import { memoryKV, setDraftBackend } from '../teach/editor/draftStorage'
import { BankPage } from './BankPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown>; path?: Record<string, string> } = {}) =>
      api(path.replace('{item_id}', options.path?.item_id ?? '{item_id}'), method, options.body),
  }
})

const BANK = [
  { id: 'social-16', title: '16歲以下禁用社群媒體，是保護還是剝奪？', body: '有國家立法禁止 16 歲以下使用社群媒體。', category: 'tech', recommended: true },
]
const MINE = { items: [{ id: 'b-1', title: '電車難題', scenario: '一輛失控的電車正駛向五名工人。' }] }

const card = (id: string, name: string, students: number, activities: number, last: number | null) => ({
  id, name, teacher_name: '陳老師', code: 'ABC123', code_enabled: true,
  student_count: students, activity_count: activities, open_activity_count: 0, last_activity_created_at: last,
})
const COURSES = {
  teaching: [card('c-1', '哲學概論', 40, 1, 100), card('c-2', '科技倫理', 32, 3, 300), card('c-3', '資訊社會', 28, 5, null)],
  learning: [],
}

function openStore(routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/trials/records': [],
    'GET /solo/practice/bank': BANK,
    'GET /teacher-bank/items': { items: [] },
    'GET /courses': COURSES,
    ...routes,
  })
  renderAt('/teach/bank/store', '/teach/bank/:tab', <BankPage />)
  return calls
}

function openMine(routes: Record<string, unknown> = {}) {
  mockApi({ 'GET /auth/me': signedInTeacher, 'GET /solo/trials/records': [], 'GET /teacher-bank/items': MINE, 'GET /solo/practice/bank': BANK, 'GET /courses': COURSES, ...routes })
  renderAt('/teach/bank/mine', '/teach/bank/:tab', <BankPage />)
}

// 視窗一打開就去讀 /courses：包在 async act 裡，讀完的那次更新才不會落在 act 外面
async function clickUse() {
  const use = await screen.findByRole('button', { name: '使用這題' })
  await act(async () => { fireEvent.click(use) })
}

const where = () => screen.getByTestId('where').textContent

test('lists every course with counts and preselects the one with the latest activity', async () => {
  openStore()
  await clickUse()
  const dialog = await screen.findByRole('dialog', { name: '要放進哪門課？' })
  expect(dialog).toHaveTextContent('「16歲以下禁用社群媒體，是保護還是剝奪？」')
  const radios = await within(dialog).findAllByRole('radio')
  expect(radios.map(radio => radio.getAttribute('value'))).toEqual(['c-1', 'c-2', 'c-3'])
  expect(within(dialog).getByRole('radio', { name: '科技倫理' })).toBeChecked()
  expect(within(dialog).getByText('32 位學生 · 3 個活動')).toBeInTheDocument()
  expect(where()).toBe('/teach/bank/store?item=social-16')
})

test('English counts use the singular for one student or one activity', async () => {
  openStore({ 'GET /courses': { teaching: [card('c-1', '哲學概論', 1, 1, 100), card('c-2', '科技倫理', 32, 3, 300)], learning: [] } })
  await clickUse()
  const dialog = await screen.findByRole('dialog', { name: '要放進哪門課？' })
  await act(async () => { await applyLocale('en') })
  expect(within(dialog).getByText('1 student · 1 activity')).toBeInTheDocument()
  expect(within(dialog).getByText('32 students · 3 activities')).toBeInTheDocument()
})

test('preselects the first course when no course has an activity yet', async () => {
  openStore({ 'GET /courses': { teaching: [card('c-1', '哲學概論', 0, 0, null), card('c-2', '科技倫理', 0, 0, null)], learning: [] } })
  await clickUse()
  expect(await screen.findByRole('radio', { name: '哲學概論' })).toBeChecked()
})

test('from the store, 前往新增活動 opens the new-activity page of the chosen course with ?topic=', async () => {
  openStore()
  await clickUse()
  fireEvent.click(await screen.findByRole('radio', { name: '資訊社會' }))
  fireEvent.click(screen.getByRole('button', { name: '前往新增活動' }))
  await waitFor(() => expect(where()).toBe('/teach/courses/c-3/activities/new?topic=social-16'))
})

test('from my bank, 前往新增活動 carries ?bankItem=', async () => {
  openMine()
  await clickUse()
  expect(await screen.findByRole('radio', { name: '科技倫理' })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: '前往新增活動' }))
  await waitFor(() => expect(where()).toBe('/teach/courses/c-2/activities/new?bankItem=b-1'))
})

test('cancel closes the picker without changing the address', async () => {
  openStore()
  await clickUse()
  fireEvent.click(await screen.findByRole('button', { name: '取消' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(where()).toBe('/teach/bank/store?item=social-16')
})

test('a failed course list shows an error and retries', async () => {
  let fail = true
  openStore({ 'GET /courses': () => { if (fail) throw new Error('down'); return COURSES } })
  await clickUse()
  const dialog = await screen.findByRole('dialog', { name: '要放進哪門課？' })
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('課程載入失敗，請稍後再試。')
  expect(within(dialog).getByRole('button', { name: '前往新增活動' })).toBeDisabled()
  fail = false
  fireEvent.click(within(dialog).getByRole('button', { name: '重試' }))
  expect(await within(dialog).findByRole('radio', { name: '科技倫理' })).toBeChecked()
})

describe('a teacher with no course', () => {
  const NONE = { 'GET /courses': { teaching: [], learning: [] } }

  test('from the store: save first keeps the dialog open and flips the button', async () => {
    const calls = openStore({
      ...NONE,
      'POST /teacher-bank/items': { item: { id: 'b-9', title: BANK[0].title, scenario: BANK[0].body }, created: true },
    })
    await clickUse()
    const dialog = await screen.findByRole('dialog', { name: '你還沒有課程' })
    expect(dialog).toHaveTextContent('先建立一門課，才能把「16歲以下禁用社群媒體，是保護還是剝奪？」放進去，建好課程後會直接帶入這題。')
    fireEvent.click(within(dialog).getByRole('button', { name: '先收進我的題目' }))
    expect(await within(dialog).findByRole('button', { name: '✓ 已收進' })).toBeDisabled()
    expect(calls.filter(call => call.key === 'POST /teacher-bank/items')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: '你還沒有課程' })).toBeInTheDocument()
  })

  test('from the store: an already-saved topic opens with the saved button', async () => {
    openStore({ ...NONE, 'GET /teacher-bank/items': { items: [{ id: 'b-9', title: ` ${BANK[0].title}\n`, scenario: BANK[0].body }] } })
    await clickUse()
    const dialog = await screen.findByRole('dialog', { name: '你還沒有課程' })
    expect(within(dialog).getByRole('button', { name: '✓ 已收進' })).toBeDisabled()
  })

  test('from the store: 建立課程 opens the home drawer carrying ?topic=', async () => {
    openStore(NONE)
    await clickUse()
    fireEvent.click(await screen.findByRole('button', { name: '建立課程' }))
    await waitFor(() => expect(where()).toBe('/?tab=teach&create=1&topic=social-16'))
  })

  test('from my bank: only 建立課程, carrying ?bankItem=', async () => {
    openMine(NONE)
    await clickUse()
    const dialog = await screen.findByRole('dialog', { name: '你還沒有課程' })
    expect(within(dialog).queryByRole('button', { name: /收進我的題目|已收進/ })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '建立課程' }))
    await waitFor(() => expect(where()).toBe('/?tab=teach&create=1&bankItem=b-1'))
  })
})

// 整條路走一次（題庫 1/3〈使用這題 → 選課 → 新增活動頁帶入題目〉）：到了新增活動頁，兩欄已經是這一題
describe('all the way to the new-activity page', () => {
  beforeEach(() => setDraftBackend(memoryKV()))
  afterAll(() => setDraftBackend(null))
  const editor = <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
  const teacherCourse = {
    role: 'teacher', id: 'c-2', name: '科技倫理', teacher_name: '陳老師', intro: '', goals: '', code: 'ABC123',
    code_enabled: true, student_count: 32, activity_count: 3, available_actions: [],
  }

  test.each([
    ['store', '/teach/bank/store', BANK[0].title, BANK[0].body],
    ['mine', '/teach/bank/mine', MINE.items[0].title, MINE.items[0].scenario],
  ])('from %s the question is filled in', async (_tab, url, title, scenario) => {
    mockApi({
      'GET /auth/me': signedInTeacher, 'GET /solo/trials/records': [], 'GET /solo/practice/bank': BANK,
      'GET /teacher-bank/items': MINE, 'GET /courses': COURSES, 'GET /courses/c-2?role=teacher': teacherCourse,
      'GET /teacher-bank/items/b-1': { ...MINE.items[0], created_at: 1, updated_at: 1 },
    })
    renderAt(url, '/teach/bank/:tab', <BankPage />, editor)
    await clickUse()
    expect(await screen.findByRole('radio', { name: '科技倫理' })).toBeChecked()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '前往新增活動' })) })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue(title))
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue(scenario)
    // 帶入之後網址上的題目就拿掉了
    await waitFor(() => expect(where()).toBe('/teach/courses/c-2/activities/new'))
  })
})

test('kept courses say so only when reading them again failed', async () => {
  let fail!: (reason: unknown) => void
  openStore({ 'GET /courses': () => new Promise((_, no) => { fail = no }) })
  await screen.findByRole('button', { name: '使用這題' })
  act(() => { keepResource('/courses', COURSES, resourceGeneration()) })
  await clickUse()
  const dialog = await screen.findByRole('dialog', { name: '要放進哪門課？' })
  expect(within(dialog).queryByRole('status')).toBeNull()
  await act(async () => { fail(new ApiError(500, 'DOWN')) })
  expect(within(dialog).getByRole('alert')).toHaveTextContent('讀不到最新內容')
  expect(within(dialog).getByRole('button', { name: '重試' })).toBeEnabled()
})
