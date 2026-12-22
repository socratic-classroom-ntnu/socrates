import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ApiError, generateActivityDraft } from '../../../contract/classroomClient'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { BankPage } from './BankPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  type Options = { path?: Record<string, string>; body?: Record<string, unknown> }
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn(),
    typedApi: (path: string, method: string, options: Options = {}) =>
      api(path.replace(/\{(\w+)\}/g, (_: string, name: string) => options.path?.[name] ?? ''), method, options.body),
  }
})

const ITEMS = [
  { id: 'phone', title: '上課該不該把手機交出去？', scenario: '有些學校規定一進教室就把手機放進講台的盒子。\n第二行' },
  { id: 'trolley', title: '電車難題', scenario: '一輛失控的電車正駛向五名工人。' },
  { id: 'lie', title: '說謊救朋友', scenario: '你的朋友為了躲一個想傷害他的人，躲進了你家。' },
]
const STORE = [
  { id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。', category: 'life', recommended: true },
  { id: 'theseus', title: '忒修斯之船', body: '全部換完之後，它還是同一艘船嗎？', category: 'self', recommended: false },
]

function open(routes: Record<string, unknown> = {}, url = '/teach/bank/mine') {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/trials/records': [],
    'GET /teacher-bank/items': { items: ITEMS },
    'GET /solo/practice/bank': STORE,
    ...routes,
  })
  renderAt(url, '/teach/bank/:tab', <BankPage />, <></>)
  return calls
}

const list = () => screen.getByRole('list', { name: '我的題目' })
const rows = () => within(list()).queryAllByRole('button').map(row => row.querySelector('span')?.textContent)
const where = () => screen.getByTestId('where').textContent
const dialog = () => screen.getByRole('dialog')

async function openMenu(item: string) {
  fireEvent.click(await screen.findByRole('button', { name: `「${item}」的更多動作` }))
}

test('lists my questions with the first scenario line and previews the first one', async () => {
  open()
  expect(await screen.findByRole('heading', { level: 1, name: '題庫' })).toBeInTheDocument()
  await waitFor(() => expect(rows()).toEqual(['上課該不該把手機交出去？', '電車難題', '說謊救朋友']))
  const first = within(list()).getAllByRole('button')[0]
  expect(first).toHaveTextContent('有些學校規定一進教室就把手機放進講台的盒子。')
  expect(first).not.toHaveTextContent('第二行')
  const preview = screen.getByRole('region', { name: '上課該不該把手機交出去？' })
  expect(preview).toHaveTextContent('要出成活動，到課程頁按「新增活動」，在右邊的題庫推薦或「查看所有題目」裡挑。')
  expect(within(preview).queryByRole('button', { name: '使用這題' })).not.toBeInTheDocument()
  await waitFor(() => expect(where()).toBe('/teach/bank/mine?item=phone'))
})

test('search filters the list; no match shows one line and no preview', async () => {
  open()
  await waitFor(() => expect(rows()).toHaveLength(3))
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋題目' }), { target: { value: '電車' } })
  expect(rows()).toEqual(['電車難題'])
  await waitFor(() => expect(where()).toBe('/teach/bank/mine?item=trolley'))
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋題目' }), { target: { value: '石虎' } })
  expect(within(list()).getByText('找不到符合的題目')).toBeInTheDocument()
  expect(screen.queryByRole('region')).not.toBeInTheDocument()
})

test('loading shows a line and the create button waits; a failure offers a retry', async () => {
  let reject: (error: unknown) => void = () => {}
  let fail = true
  open({ 'GET /teacher-bank/items': () => fail ? new Promise((_, no) => { reject = no }) : { items: ITEMS } })
  expect(within(await screen.findByRole('list', { name: '我的題目' })).getByText('載入中')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '＋ 建立題目' })).toBeDisabled()
  await act(async () => { reject(new ApiError(500, 'BOOM')) })
  expect(await screen.findByRole('alert')).toHaveTextContent('題目載入失敗')
  fail = false
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重試' })) })
  await waitFor(() => expect(rows()).toHaveLength(3))
})

test('an empty bank shows the empty state with create and a way to the store', async () => {
  open({ 'GET /teacher-bank/items': { items: [] } })
  expect(await screen.findByRole('heading', { level: 2, name: '還沒有自己的題目' })).toBeInTheDocument()
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('list')).not.toBeInTheDocument()
  // 建立的按鈕只在空白卡片裡，頁首不重複
  expect(screen.getAllByRole('button', { name: '＋ 建立題目' })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: /AI 出題/ })).not.toBeInTheDocument()
  expect(await screen.findByRole('link', { name: '逛逛題庫商店 →' })).toHaveAttribute('href', '/teach/bank/store')
  fireEvent.click(screen.getByRole('button', { name: '＋ 建立題目' }))
  expect(within(dialog()).getByRole('heading', { name: '建立題目' })).toBeInTheDocument()
})

describe('create', () => {
  test('saves the stripped fields, clears the search and selects the new question on top', async () => {
    const created = { id: 'new', title: '匿名留言的責任', scenario: '在網路上匿名留言，是不是就不用負責？' }
    const calls = open({ 'POST /teacher-bank/items': { item: created, created: true } })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.change(screen.getByRole('searchbox', { name: '搜尋題目' }), { target: { value: '電車' } })
    fireEvent.click(screen.getByRole('button', { name: '＋ 建立題目' }))
    const save = within(dialog()).getByRole('button', { name: '收進我的題目' })
    expect(save).toBeDisabled()
    fireEvent.change(within(dialog()).getByLabelText(/題目名稱/), { target: { value: '  匿名留言的責任 ' } })
    fireEvent.change(within(dialog()).getByLabelText(/情境描述/), { target: { value: '在網路上匿名留言，是不是就不用負責？\n' } })
    expect(within(dialog()).getByText('10／40')).toBeInTheDocument()
    await act(async () => { fireEvent.click(save) })
    expect(calls.find(call => call.key === 'POST /teacher-bank/items')?.body).toEqual({ title: '匿名留言的責任', scenario: '在網路上匿名留言，是不是就不用負責？' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: '搜尋題目' })).toHaveValue('')
    expect(rows()).toEqual(['匿名留言的責任', '上課該不該把手機交出去？', '電車難題', '說謊救朋友'])
    await waitFor(() => expect(where()).toBe('/teach/bank/mine?item=new'))
  })

  test('an identical question is not added twice: the existing one moves to the top and is selected', async () => {
    open({ 'POST /teacher-bank/items': { item: ITEMS[2], created: false } })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: '＋ 建立題目' }))
    fireEvent.change(within(dialog()).getByLabelText(/題目名稱/), { target: { value: ITEMS[2].title } })
    fireEvent.change(within(dialog()).getByLabelText(/情境描述/), { target: { value: ITEMS[2].scenario } })
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '收進我的題目' })) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(rows()).toEqual(['說謊救朋友', '上課該不該把手機交出去？', '電車難題'])
    await waitFor(() => expect(where()).toBe('/teach/bank/mine?item=lie'))
  })

  test('a failure keeps the dialog and its text so it can be tried again', async () => {
    open({ 'POST /teacher-bank/items': () => { throw new ApiError(500, 'BOOM') } })
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: '＋ 建立題目' }))
    fireEvent.change(within(dialog()).getByLabelText(/題目名稱/), { target: { value: '新題目' } })
    fireEvent.change(within(dialog()).getByLabelText(/情境描述/), { target: { value: '描述' } })
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '收進我的題目' })) })
    expect(within(dialog()).getByRole('alert')).toBeInTheDocument()
    expect(within(dialog()).getByLabelText(/題目名稱/)).toHaveValue('新題目')
    expect(within(dialog()).getByRole('button', { name: '收進我的題目' })).toBeEnabled()
  })
})

describe('AI 出題 in 建立題目', () => {
  const generate = jest.mocked(generateActivityDraft)
  const DRAFT = {
    title: 'AI 幫你寫的作業，算是你的嗎？',
    scenario: '小安自己想好論點，再請 AI 寫成文章。你覺得這份作業算是小安的嗎？',
    sources: [{ kind: 'text' as const, index: 0, name: '某國中', url: null, outlet: null, ok: true, note: null }],
    suggestion: null,
  }
  beforeEach(() => generate.mockReset())

  async function openCreate(routes: Record<string, unknown> = {}) {
    const calls = open(routes)
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: '＋ 建立題目' }))
    const panel = within(dialog()).getByRole('region', { name: 'AI 出題' })
    return { calls, panel }
  }

  function pasteText(panel: HTMLElement, text: string) {
    fireEvent.click(within(panel).getByRole('button', { name: /貼上文字/ }))
    fireEvent.change(within(panel).getByLabelText('要加入的文字'), { target: { value: text } })
    fireEvent.click(within(panel).getByRole('button', { name: '加入' }))
  }

  test('the create dialog has the AI panel beside the fields; edit does not', async () => {
    const { panel } = await openCreate()
    expect(within(panel).getByRole('button', { name: /生成題目/ })).toBeDisabled()
    // 個人題庫沒有「給學生看的資料」：不說會帶過去
    expect(within(panel).queryByText(/給學生看的資料/)).not.toBeInTheDocument()
    expect(panel).toHaveTextContent('放進講義、文章或連結，AI 幫你寫好左邊兩欄；看過、改好再存。')
    fireEvent.click(within(dialog()).getByRole('button', { name: '取消' }))
    await openMenu('上課該不該把手機交出去？')
    fireEvent.click(screen.getByRole('menuitem', { name: '編輯' }))
    expect(within(dialog()).queryByRole('region', { name: 'AI 出題' })).not.toBeInTheDocument()
  })

  test('generating without a course fills both fields; nothing is saved until 收進我的題目', async () => {
    generate.mockResolvedValue(DRAFT)
    const created = { id: 'new', title: DRAFT.title, scenario: DRAFT.scenario }
    const { calls, panel } = await openCreate({ 'POST /teacher-bank/items': { item: created, created: true } })
    pasteText(panel, '某國中近三成心得作業句型相似。')
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /生成題目/ })) })
    expect(generate).toHaveBeenCalledWith(null, { files: [], texts: ['某國中近三成心得作業句型相似。'], urls: [] }, expect.any(AbortSignal))
    const title = within(dialog()).getByLabelText(/題目名稱/)
    expect(title).toHaveValue(DRAFT.title)
    expect(within(dialog()).getByLabelText(/情境描述/)).toHaveValue(DRAFT.scenario)
    expect(panel).toHaveTextContent('已填入左邊')
    expect(calls.some(call => call.key === 'POST /teacher-bank/items')).toBe(false)
    // 老師改一個字再存：存的是改過的
    fireEvent.change(title, { target: { value: 'AI 寫的作業算誰的？' } })
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '收進我的題目' })) })
    expect(calls.find(call => call.key === 'POST /teacher-bank/items')?.body).toEqual({ title: 'AI 寫的作業算誰的？', scenario: DRAFT.scenario })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('typed fields are only replaced after confirming, with the bank wording', async () => {
    generate.mockResolvedValue(DRAFT)
    const { panel } = await openCreate()
    fireEvent.change(within(dialog()).getByLabelText(/題目名稱/), { target: { value: '我自己寫的' } })
    pasteText(panel, '資料')
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /生成題目/ })) })
    const confirm = screen.getByRole('dialog', { name: '要覆蓋目前的題目名稱和情境描述嗎？' })
    // 預覽不截斷：整段情境都在（太長就在框裡捲）
    expect(within(confirm).getByText(DRAFT.scenario)).toBeInTheDocument()
    fireEvent.click(within(confirm).getByRole('button', { name: '保留原本的' }))
    expect(screen.getByLabelText(/題目名稱/)).toHaveValue('我自己寫的')
    fireEvent.click(within(panel).getByRole('button', { name: '填入左邊' }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '要覆蓋目前的題目名稱和情境描述嗎？' })).getByRole('button', { name: '覆蓋' }))
    expect(screen.getByLabelText(/題目名稱/)).toHaveValue(DRAFT.title)
  })

  test('a teacher without an AI connection is told where to set one up', async () => {
    generate.mockRejectedValue(new ApiError(424, 'AI_DRAFT_UNAVAILABLE'))
    const { panel } = await openCreate()
    pasteText(panel, '資料')
    await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: /生成題目/ })) })
    expect(within(panel).getByRole('alert')).toHaveTextContent('還沒有可用的 AI 連線')
    expect(within(within(panel).getByRole('alert')).getByRole('link', { name: '前往 AI 連線設定' })).toHaveAttribute('href', '/teach/ai-settings')
    expect(within(dialog()).getByLabelText(/題目名稱/)).toHaveValue('')
  })
})

describe('edit', () => {
  test('always shows the reminder; saving moves the question to the top', async () => {
    const calls = open({ 'PATCH /teacher-bank/items/lie': { id: 'lie', title: '說謊救朋友（改寫）', scenario: ITEMS[2].scenario } }, '/teach/bank/mine?item=lie')
    await openMenu('說謊救朋友')
    fireEvent.click(screen.getByRole('menuitem', { name: '編輯' }))
    expect(within(dialog()).getByRole('heading', { name: '編輯題目' })).toBeInTheDocument()
    expect(dialog()).toHaveTextContent('修改只會存到我的題目。已經出到課程裡的活動不會跟著改。')
    const title = within(dialog()).getByLabelText(/題目名稱/)
    expect(title).toHaveValue('說謊救朋友')
    fireEvent.change(title, { target: { value: '說謊救朋友（改寫）' } })
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '儲存' })) })
    expect(calls.find(call => call.key === 'PATCH /teacher-bank/items/lie')?.body).toEqual({ title: '說謊救朋友（改寫）', scenario: ITEMS[2].scenario })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(rows()).toEqual(['說謊救朋友（改寫）', '上課該不該把手機交出去？', '電車難題'])
    expect(screen.getByRole('region', { name: '說謊救朋友（改寫）' })).toBeInTheDocument()
  })

  test('saving without a change just closes and sends nothing', async () => {
    const calls = open({}, '/teach/bank/mine?item=lie')
    await openMenu('說謊救朋友')
    fireEvent.click(screen.getByRole('menuitem', { name: '編輯' }))
    fireEvent.change(within(dialog()).getByLabelText(/題目名稱/), { target: { value: '說謊救朋友 ' } })
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '儲存' })) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(calls.some(call => call.key.startsWith('PATCH'))).toBe(false)
    expect(rows()).toEqual(['上課該不該把手機交出去？', '電車難題', '說謊救朋友'])
  })

  test('becoming identical to another question is refused with a message above the fields', async () => {
    open({ 'PATCH /teacher-bank/items/lie': () => { throw new ApiError(409, 'TEACHER_BANK_DUPLICATE') } }, '/teach/bank/mine?item=lie')
    await openMenu('說謊救朋友')
    fireEvent.click(screen.getByRole('menuitem', { name: '編輯' }))
    fireEvent.change(within(dialog()).getByLabelText(/題目名稱/), { target: { value: '電車難題' } })
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '儲存' })) })
    expect(within(dialog()).getByRole('alert')).toHaveTextContent('我的題目裡已經有一樣的題目')
    expect(within(dialog()).getByLabelText(/題目名稱/)).toHaveValue('電車難題')
  })
})

describe('delete', () => {
  test('asks first, then removes it and selects the next question', async () => {
    const calls = open({ 'DELETE /teacher-bank/items/trolley': null }, '/teach/bank/mine?item=trolley')
    await openMenu('電車難題')
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除' }))
    expect(within(dialog()).getByRole('heading', { name: '刪除題目' })).toBeInTheDocument()
    expect(dialog()).toHaveTextContent('確定要刪除「電車難題」嗎？')
    expect(dialog()).toHaveTextContent('只會從我的題目移除，已經出到課程裡的活動不受影響。刪除後無法恢復。')
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '確認刪除' })) })
    expect(calls.some(call => call.key === 'DELETE /teacher-bank/items/trolley')).toBe(true)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(rows()).toEqual(['上課該不該把手機交出去？', '說謊救朋友'])
    await waitFor(() => expect(where()).toBe('/teach/bank/mine?item=lie'))
  })

  test('cancel keeps the question', async () => {
    const calls = open({}, '/teach/bank/mine?item=trolley')
    await openMenu('電車難題')
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除' }))
    fireEvent.click(within(dialog()).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(rows()).toHaveLength(3)
    expect(calls.some(call => call.key.startsWith('DELETE'))).toBe(false)
  })

  test('deleting the last question shows the empty state', async () => {
    open({ 'GET /teacher-bank/items': { items: [ITEMS[0]] }, 'DELETE /teacher-bank/items/phone': null })
    await openMenu('上課該不該把手機交出去？')
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除' }))
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '確認刪除' })) })
    expect(screen.getByRole('heading', { level: 2, name: '還沒有自己的題目' })).toBeInTheDocument()
  })

  test('a failure keeps the dialog open with the error', async () => {
    open({ 'DELETE /teacher-bank/items/trolley': () => { throw new ApiError(500, 'BOOM') } }, '/teach/bank/mine?item=trolley')
    await openMenu('電車難題')
    fireEvent.click(screen.getByRole('menuitem', { name: '刪除' }))
    await act(async () => { fireEvent.click(within(dialog()).getByRole('button', { name: '確認刪除' })) })
    expect(within(dialog()).getByRole('alert')).toBeInTheDocument()
    expect(within(dialog()).getByRole('button', { name: '確認刪除' })).toBeEnabled()
  })
})
