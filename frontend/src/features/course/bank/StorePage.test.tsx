import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { StorePage } from './StorePage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown> } = {}) => api(path, method, options.body),
  }
})

const BANK = [
  { id: 'llm-school', title: '語言模型與學校學習', body: '學校要不要開放使用語言模型？', category: 'tech', recommended: true },
  { id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。', category: 'life', recommended: true },
  { id: 'lie', title: '說謊救朋友', body: '你的朋友躲進了你家。', category: 'honesty', recommended: true },
  { id: 'theseus', title: '忒修斯之船', body: '全部換完之後，它還是同一艘船嗎？', category: 'self', recommended: false },
  { id: 'ai-actor', title: 'AI 演員', body: '電影公司可以用 AI 取代真人演員嗎？', category: 'tech', recommended: true },
]

function open(routes: Record<string, unknown> = {}, url = '/teach/bank/store') {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/trials/records': [],
    'GET /solo/practice/bank': BANK,
    'GET /teacher-bank/items': { items: [] },
    ...routes,
  })
  renderAt(url, '/teach/bank/store', <StorePage />)
  return calls
}

const list = () => screen.getByRole('list', { name: '題庫商店的題目' })
const rows = () => within(list()).queryAllByRole('button').map(row => row.querySelector('span')?.textContent)
const where = () => screen.getByTestId('where').textContent

test('lists every topic in file order and previews the first one', async () => {
  open()
  expect(await screen.findByRole('heading', { level: 1, name: '題庫商店' })).toBeInTheDocument()
  await waitFor(() => expect(rows()).toEqual(['語言模型與學校學習', '電車難題', '說謊救朋友', '忒修斯之船', 'AI 演員']))
  expect(within(list()).getAllByRole('button')[1]).toHaveTextContent('生命與責任')
  const preview = screen.getByRole('region', { name: '語言模型與學校學習' })
  expect(preview).toHaveTextContent('學校要不要開放使用語言模型？')
  expect(preview).toHaveTextContent('科技')
  expect(preview).toHaveTextContent('蘇格拉底會以這段描述為起點，替每位學生寫出第一個情境。')
  expect(within(preview).getByRole('button', { name: '使用這題' })).toBeEnabled()
  await waitFor(() => expect(where()).toBe('/teach/bank/store?item=llm-school'))
})

test('category chips count every topic and combine with the search box', async () => {
  open()
  const chips = await screen.findByRole('group', { name: '分類' })
  await waitFor(() => expect(within(chips).getByRole('button', { name: '全部 5', pressed: true })).toBeInTheDocument())
  expect(within(chips).getAllByRole('button').map(chip => chip.textContent)).toEqual(['全部 5', '生命與責任 1', '誠實 1', '自我與身分 1', '科技 2'])

  fireEvent.click(within(chips).getByRole('button', { name: '科技 2' }))
  expect(rows()).toEqual(['語言模型與學校學習', 'AI 演員'])

  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋題目' }), { target: { value: '電影' } })
  expect(rows()).toEqual(['AI 演員'])
  // 題數是全部題目的數量，不隨搜尋變動
  expect(within(chips).getByRole('button', { name: '科技 2', pressed: true })).toBeInTheDocument()
  // 原本選中的不在結果裡 → 選結果的第一題
  await waitFor(() => expect(where()).toBe('/teach/bank/store?item=ai-actor'))
  expect(screen.getByRole('region', { name: 'AI 演員' })).toBeInTheDocument()
})

test('no match shows one line and no preview', async () => {
  open()
  await waitFor(() => expect(rows()).toHaveLength(5))
  fireEvent.change(screen.getByRole('searchbox', { name: '搜尋題目' }), { target: { value: '石虎' } })
  expect(within(list()).getByText('找不到符合的題目')).toBeInTheDocument()
  expect(screen.queryByRole('region')).not.toBeInTheDocument()
})

test('keeps the topic in the address after a reload', async () => {
  open({}, '/teach/bank/store?item=lie')
  expect(await screen.findByRole('region', { name: '說謊救朋友' })).toBeInTheDocument()
  expect(within(list()).getByRole('button', { name: /說謊救朋友/ })).toHaveAttribute('aria-current', 'true')
})

test('loading shows a line and the chips cannot be pressed; a failure offers a retry', async () => {
  let reject: (error: unknown) => void = () => {}
  let fail = true
  open({ 'GET /solo/practice/bank': () => fail ? new Promise((_, no) => { reject = no }) : BANK })
  const loadingList = await screen.findByRole('list', { name: '題庫商店的題目' })
  expect(within(loadingList).getByText('載入中')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '全部 0' })).toBeDisabled()
  await act(async () => { reject(new ApiError(500, 'BOOM')) })
  expect(await screen.findByRole('alert')).toHaveTextContent('題目載入失敗')
  fail = false
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重試' })) })
  await waitFor(() => expect(rows()).toHaveLength(5))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

describe('save to my bank', () => {
  test('saves a copy and turns into "saved" right away', async () => {
    const calls = open({ 'POST /teacher-bank/items': { item: { id: 'b-1', title: '語言模型與學校學習', scenario: '學校要不要開放使用語言模型？' }, created: true } })
    const save = await screen.findByRole('button', { name: '存到個人題庫' })
    await waitFor(() => expect(save).toBeEnabled())
    await act(async () => { fireEvent.click(save) })
    expect(calls.find(call => call.key === 'POST /teacher-bank/items')?.body).toEqual({ title: '語言模型與學校學習', scenario: '學校要不要開放使用語言模型？' })
    expect(screen.getByRole('button', { name: '✓ 已存到個人題庫' })).toBeDisabled()
  })

  test('a topic already in my bank (after stripping) shows as saved', async () => {
    open({ 'GET /teacher-bank/items': { items: [{ id: 'b-1', title: ' 語言模型與學校學習\n', scenario: '學校要不要開放使用語言模型？　' }] } })
    expect(await screen.findByRole('button', { name: '✓ 已存到個人題庫' })).toBeDisabled()
    // 改過的那題不算已存
    fireEvent.click(within(list()).getByRole('button', { name: /電車難題/ }))
    expect(await screen.findByRole('button', { name: '存到個人題庫' })).toBeEnabled()
  })

  test('a failed save shows the error next to the button and can be tried again', async () => {
    let fail = true
    open({ 'POST /teacher-bank/items': () => { if (fail) throw new ApiError(500, 'BOOM'); return { item: { id: 'b-1', title: '語言模型與學校學習', scenario: '學校要不要開放使用語言模型？' }, created: true } } })
    const save = await screen.findByRole('button', { name: '存到個人題庫' })
    await waitFor(() => expect(save).toBeEnabled())
    await act(async () => { fireEvent.click(save) })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(save).toBeEnabled()
    fail = false
    await act(async () => { fireEvent.click(save) })
    expect(screen.getByRole('button', { name: '✓ 已存到個人題庫' })).toBeDisabled()
  })

  test('cannot save while my bank failed to load', async () => {
    open({ 'GET /teacher-bank/items': () => { throw new ApiError(500, 'BOOM') } })
    await waitFor(() => expect(rows()).toHaveLength(5))
    expect(screen.getByRole('button', { name: '存到個人題庫' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '使用這題' })).toBeEnabled()
  })
})
