import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { applyLocale } from '../../../i18n'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { MinePage } from './MinePage'
import { StorePage } from './StorePage'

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
    'GET /solo/practice/bank': BANK,
    'GET /teacher-bank/items': { items: [] },
    'GET /courses': COURSES,
    ...routes,
  })
  renderAt('/teach/bank/store', '/teach/bank/store', <StorePage />)
  return calls
}

function openMine(routes: Record<string, unknown> = {}) {
  mockApi({ 'GET /auth/me': signedInTeacher, 'GET /teacher-bank/items': MINE, 'GET /courses': COURSES, ...routes })
  renderAt('/teach/bank/mine', '/teach/bank/mine', <MinePage />)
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
    fireEvent.click(within(dialog).getByRole('button', { name: '先存到個人題庫' }))
    expect(await within(dialog).findByRole('button', { name: '✓ 已存到個人題庫' })).toBeDisabled()
    expect(calls.filter(call => call.key === 'POST /teacher-bank/items')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: '你還沒有課程' })).toBeInTheDocument()
  })

  test('from the store: an already-saved topic opens with the saved button', async () => {
    openStore({ ...NONE, 'GET /teacher-bank/items': { items: [{ id: 'b-9', title: ` ${BANK[0].title}\n`, scenario: BANK[0].body }] } })
    await clickUse()
    const dialog = await screen.findByRole('dialog', { name: '你還沒有課程' })
    expect(within(dialog).getByRole('button', { name: '✓ 已存到個人題庫' })).toBeDisabled()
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
    expect(within(dialog).queryByRole('button', { name: /個人題庫/ })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '建立課程' }))
    await waitFor(() => expect(where()).toBe('/?tab=teach&create=1&bankItem=b-1'))
  })
})
