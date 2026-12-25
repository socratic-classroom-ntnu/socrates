import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ApiError, api } from '../../../contract/classroomClient'
import { MINE_IN_SIDEBAR, QuestionSidebar, sidebarCards } from './QuestionSidebar'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn() }
})

// 新增活動頁右欄「題庫推薦」：老師自己的題目（最近放進題庫的在前）排在商店推薦題上面，
// 商店題已經收進我的題目的不重複；我的題目讀不到就維持只有商店推薦
const STORE = [
  { id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。', category: 'life', recommended: true },
  { id: 'lie', title: '說謊救朋友', body: '你的朋友躲進了你家。', category: 'honesty', recommended: true },
  { id: 'theseus', title: '忒修斯之船', body: '全部換完之後，它還是同一艘船嗎？', category: 'self', recommended: false },
] as const
const MINE = [
  { id: 'b-own', title: '我自己的題目', scenario: '一段情境。' },
  // 跟商店的「說謊救朋友」只差頭尾空白：同一題
  { id: 'b-lie', title: ' 說謊救朋友', scenario: '你的朋友躲進了你家。\n' },
]

function serve(mine: unknown | (() => unknown)) {
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/solo/practice/bank') return STORE
    if (path === '/teacher-bank/items') return typeof mine === 'function' ? (mine as () => unknown)() : mine
    throw new Error('unexpected request ' + path)
  })
}

function open(onApply = jest.fn()) {
  render(<MemoryRouter><QuestionSidebar courseId="c-1" current={{ title: '', scenario: '' }} blocked={false} onApply={onApply} /></MemoryRouter>)
  return onApply
}

const list = () => screen.findByRole('list', { name: '推薦題目' })
const cards = async () => within(await list()).getAllByRole('listitem').map(card => [
  within(card).getByRole('heading').textContent,
  card.querySelector('[class*="mineTag"], [class*="category"]')?.textContent,
])

test('my own questions come first, tagged 我的題目, then the store picks without the one I already have', async () => {
  serve({ items: MINE })
  open()
  expect(await cards()).toEqual([
    ['我自己的題目', '我的題目'],
    [' 說謊救朋友', '我的題目'],
    ['電車難題', '生命與責任'],
  ])
})

test('without questions of my own it is the store picks as before', async () => {
  serve({ items: [] })
  open()
  expect(await cards()).toEqual([['電車難題', '生命與責任'], ['說謊救朋友', '誠實']])
})

test('if my questions cannot be read it still shows the store picks, with no error', async () => {
  serve(() => { throw new ApiError(500, 'BOOM') })
  open()
  expect(await cards()).toEqual([['電車難題', '生命與責任'], ['說謊救朋友', '誠實']])
  expect(screen.queryByRole('alert')).toBeNull()
})

test('while my questions are still loading, the list waits instead of jumping later', async () => {
  let answer: (value: unknown) => void = () => {}
  serve(() => new Promise(resolve => { answer = resolve }))
  open()
  expect(await screen.findByText('載入中')).toBeInTheDocument()
  expect(screen.queryByRole('list', { name: '推薦題目' })).toBeNull()
  await act(async () => { answer({ items: MINE }) })
  expect((await cards())[0]).toEqual(['我自己的題目', '我的題目'])
})

test('使用這題 on my own question fills the form like a store pick', async () => {
  serve({ items: MINE })
  const onApply = open()
  const card = within(await list()).getAllByRole('listitem')[0]
  fireEvent.click(within(card).getByRole('button', { name: '使用這題' }))
  await waitFor(() => expect(onApply).toHaveBeenCalledWith({ title: '我自己的題目', scenario: '一段情境。' }, 'bank'))
})

describe('sidebarCards', () => {
  const store = STORE.map(topic => ({ ...topic }))
  test(`keeps the server order and at most ${MINE_IN_SIDEBAR} of my questions`, () => {
    const many = Array.from({ length: MINE_IN_SIDEBAR + 3 }, (_, index) => ({ id: `b-${index}`, title: `題目 ${index}`, scenario: '情境' }))
    const result = sidebarCards(store, many)
    expect(result.filter(card => card.source.kind === 'mine').map(card => card.title)).toEqual(many.slice(0, MINE_IN_SIDEBAR).map(item => item.title))
    expect(result.filter(card => card.source.kind === 'store').map(card => card.title)).toEqual(['電車難題', '說謊救朋友'])
  })

  test('a store pick only matching one of my questions beyond the limit still shows', () => {
    const many = [...Array.from({ length: MINE_IN_SIDEBAR }, (_, index) => ({ id: `b-${index}`, title: `題目 ${index}`, scenario: '情境' })), MINE[1]]
    expect(sidebarCards(store, many).some(card => card.title === '說謊救朋友')).toBe(true)
  })

  test('null (not loaded or failed) means store picks only', () => {
    expect(sidebarCards(store, null).map(card => card.title)).toEqual(['電車難題', '說謊救朋友'])
  })
})
