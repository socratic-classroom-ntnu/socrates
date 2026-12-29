import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError } from '../../../contract/classroomClient'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { BankIndexRedirect, BankPage, defaultTab } from './BankPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown> } = {}) => api(path, method, options.body),
  }
})

// 題庫一頁兩個分頁（A 方案）：預設分頁、分頁切換與題數、跨分頁的「我的題目」列表、頁首只有「＋ 建立題目」、預覽不能直接出成活動
const STORE = [
  { id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。', category: 'life', recommended: true },
  { id: 'lie', title: '說謊救朋友', body: '你的朋友躲進了你家。', category: 'honesty', recommended: true },
  { id: 'theseus', title: '忒修斯之船', body: '全部換完之後，它還是同一艘船嗎？', category: 'self', recommended: false },
]
const MINE = [
  // 跟商店的「說謊救朋友」只差頭尾空白：算同一題
  { id: 'b-lie', title: ' 說謊救朋友', scenario: '你的朋友躲進了你家。\n' },
  { id: 'b-own', title: '我自己的題目', scenario: '一段情境。' },
]

function open(url: string, routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/trials/records': [],
    'GET /solo/practice/bank': STORE,
    'GET /teacher-bank/items': { items: MINE },
    ...routes,
  })
  renderAt(url, '/teach/bank/:tab', <BankPage />, <Route path="/teach/bank" element={<BankIndexRedirect />} />)
  return calls
}

const where = () => screen.getByTestId('where').textContent
const tab = (name: RegExp) => screen.getByRole('tab', { name })

describe('defaultTab', () => {
  test.each([
    [{ items: [{}] }, false, 'mine'],
    [{ items: [] }, false, 'store'],
    [null, true, 'store'],
    [null, false, null],
  ] as const)('my questions %j, failed %s → %s', (mine, failed, expected) => {
    expect(defaultTab(mine as { items: unknown[] } | null, failed)).toBe(expected)
  })
})

describe('opening /teach/bank', () => {
  test('what decides the tab is handed to the page, not read twice', async () => {
    const calls = open('/teach/bank')
    expect(await screen.findByRole('tab', { name: /我的題目/, selected: true })).toBeInTheDocument()
    await screen.findByRole('button', { name: /建立題目/ })
    expect(calls.filter(call => call.key === 'GET /teacher-bank/items')).toHaveLength(1)
  })

  test('a teacher with questions of their own lands on 我的題目', async () => {
    open('/teach/bank')
    await waitFor(() => expect(where()).toMatch(/^\/teach\/bank\/mine(\?|$)/))
    expect(await screen.findByRole('tab', { name: /我的題目/, selected: true })).toBeInTheDocument()
  })

  test('a teacher with no questions yet lands on the store', async () => {
    open('/teach/bank', { 'GET /teacher-bank/items': { items: [] } })
    await waitFor(() => expect(where()).toMatch(/^\/teach\/bank\/store(\?|$)/))
    expect(await screen.findByRole('tab', { name: /題庫商店/, selected: true })).toBeInTheDocument()
  })

  test('if my questions cannot be read it still opens the store', async () => {
    open('/teach/bank', { 'GET /teacher-bank/items': () => { throw new ApiError(500, 'BOOM') } })
    await waitFor(() => expect(where()).toMatch(/^\/teach\/bank\/store(\?|$)/))
  })

  test('while my questions load it waits and does not guess', async () => {
    open('/teach/bank', { 'GET /teacher-bank/items': () => new Promise(() => {}) })
    expect(await screen.findByRole('heading', { level: 1, name: '題庫' })).toBeInTheDocument()
    expect(where()).toBe('/teach/bank')
  })

  test.each([
    ['/teach/bank/mine', '我的題目'],
    ['/teach/bank/store', '題庫商店'],
  ])('%s opens %s even when the rule would pick the other tab', async (url, name) => {
    open(url, { 'GET /teacher-bank/items': { items: url.endsWith('mine') ? [] : MINE } })
    expect(await screen.findByRole('tab', { name: new RegExp(name), selected: true })).toBeInTheDocument()
    // 不會被轉到另一個分頁（選中的題目可能已經寫進 ?item=）
    expect(where()?.split('?')[0]).toBe(url)
  })

  test('an unknown tab goes back through the rule', async () => {
    open('/teach/bank/everything')
    await waitFor(() => expect(where()).toMatch(/^\/teach\/bank\/mine(\?|$)/))
  })
})

test('one page titled 題庫 with both tabs, no counts', async () => {
  open('/teach/bank/mine')
  expect(await screen.findByRole('heading', { level: 1, name: '題庫' })).toBeInTheDocument()
  // 標題下不放說明（使用者要求刪掉），分頁直接接在標題下面
  expect(screen.queryByText(/整理好的題目都在這裡/)).toBeNull()
  const tabs = screen.getByRole('tablist', { name: '題目來源' })
  await waitFor(() => expect(within(tabs).getAllByRole('tab').map(item => item.textContent)).toEqual(['我的題目', '題庫商店']))
  expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', tab(/我的題目/).id)
})

test('switching tabs changes the address and drops the selected question', async () => {
  open('/teach/bank/mine?item=b-own')
  expect(await screen.findByRole('region', { name: '我自己的題目' })).toBeInTheDocument()
  await act(async () => { fireEvent.click(tab(/題庫商店/)) })
  await waitFor(() => expect(where()).toBe('/teach/bank/store?item=trolley'))
  expect(screen.getByRole('group', { name: '分類' })).toBeInTheDocument()
  // 左右鍵也能切
  fireEvent.keyDown(tab(/題庫商店/), { key: 'ArrowLeft' })
  await waitFor(() => expect(where()).toMatch(/^\/teach\/bank\/mine/))
})

test('the search box is shared by both tabs', async () => {
  open('/teach/bank/store')
  await screen.findByRole('list', { name: '題庫商店的題目' })
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋題目' }), { target: { value: '說謊' } })
  await act(async () => { fireEvent.click(tab(/我的題目/)) })
  expect(screen.getByRole('searchbox', { name: '搜尋題目' })).toHaveValue('說謊')
  expect(within(screen.getByRole('list', { name: '我的題目' })).getAllByRole('button')).toHaveLength(1)
})

describe('store tab', () => {
  test('questions already in 我的題目 are marked ✓ 已收進 in the list and on the button', async () => {
    open('/teach/bank/store?item=lie')
    const list = await screen.findByRole('list', { name: '題庫商店的題目' })
    await waitFor(() => expect(within(list).getByRole('button', { name: /說謊救朋友/ })).toHaveTextContent('誠實✓ 已收進'))
    expect(within(list).getByRole('button', { name: /電車難題/ })).not.toHaveTextContent('已收進')
    expect(screen.getByRole('button', { name: '✓ 已收進' })).toBeDisabled()
    const preview = screen.getByRole('region', { name: '說謊救朋友' })
    expect(preview).toHaveTextContent('題庫商店')
  })

  test('收進我的題目 adds it to 我的題目 right away: badge and the other tab', async () => {
    const saved = { id: 'b-trolley', title: '電車難題', scenario: '一輛失控的電車正駛向五名工人。' }
    open('/teach/bank/store?item=trolley', { 'POST /teacher-bank/items': { item: saved, created: true } })
    const save = await screen.findByRole('button', { name: '收進我的題目' })
    await waitFor(() => expect(save).toBeEnabled())
    await act(async () => { fireEvent.click(save) })
    expect(screen.getByRole('button', { name: '✓ 已收進' })).toBeDisabled()
    expect(within(screen.getByRole('list', { name: '題庫商店的題目' })).getByRole('button', { name: /電車難題/ })).toHaveTextContent('已收進')
    await act(async () => { fireEvent.click(tab(/我的題目/)) })
    const rows = within(screen.getByRole('list', { name: '我的題目' })).getAllByRole('button')
    expect(rows[0]).toHaveTextContent('電車難題')
  })
})

describe('header actions', () => {
  // 頁首不另放「AI 出題」：建立視窗的右半邊就是 AI 出題，兩顆按鈕打開的是同一個視窗
  test('the header has only ＋ 建立題目, and its dialog still has the AI half', async () => {
    open('/teach/bank/mine')
    const create = await screen.findByRole('button', { name: '＋ 建立題目' })
    expect(screen.queryByRole('button', { name: /AI 出題/ })).not.toBeInTheDocument()
    await waitFor(() => expect(create).toBeEnabled())
    fireEvent.click(create)
    expect(within(screen.getByRole('dialog', { name: '建立題目' })).getByRole('region', { name: 'AI 出題' })).toBeInTheDocument()
  })

  // 題庫頁找到的題目可以直接用：兩個分頁的預覽都有「使用這題」，打開的是選課視窗（流程在 CoursePickerDialog.test）
  test.each(['/teach/bank/mine', '/teach/bank/store'])('%s offers 使用這題, which asks for a course', async url => {
    open(url, { 'GET /courses': { teaching: [], learning: [] } })
    const preview = await screen.findByRole('region', { name: /電車難題|說謊救朋友|自己的題目/ })
    expect(within(preview).getByRole('button', { name: '先試一次' })).toBeInTheDocument()
    await act(async () => { fireEvent.click(within(preview).getByRole('button', { name: '使用這題' })) })
    expect(await screen.findByRole('dialog', { name: '你還沒有課程' })).toBeInTheDocument()
  })

  test('＋ 建立題目 focuses the title field', async () => {
    open('/teach/bank/mine')
    const create = await screen.findByRole('button', { name: '＋ 建立題目' })
    await waitFor(() => expect(create).toBeEnabled())
    fireEvent.click(create)
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByLabelText(/題目名稱/)).toHaveFocus())
  })

  test('creating from the store tab switches to 我的題目 with the new question selected', async () => {
    const created = { id: 'new', title: '匿名留言的責任', scenario: '匿名留言就不用負責嗎？' }
    open('/teach/bank/store', { 'POST /teacher-bank/items': { item: created, created: true } })
    const create = await screen.findByRole('button', { name: '＋ 建立題目' })
    await waitFor(() => expect(create).toBeEnabled())
    fireEvent.click(create)
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(/題目名稱/), { target: { value: created.title } })
    fireEvent.change(within(dialog).getByLabelText(/情境描述/), { target: { value: created.scenario } })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '收進我的題目' })) })
    await waitFor(() => expect(where()).toBe('/teach/bank/mine?item=new'))
    expect(screen.getByRole('tab', { name: /我的題目/, selected: true })).toHaveTextContent(/^我的題目$/)
    expect(screen.getByRole('region', { name: '匿名留言的責任' })).toBeInTheDocument()
  })

  test('the store tab keeps the header actions even when 我的題目 is empty', async () => {
    open('/teach/bank/store', { 'GET /teacher-bank/items': { items: [] } })
    expect(await screen.findByRole('button', { name: '＋ 建立題目' })).toBeInTheDocument()
  })
})
