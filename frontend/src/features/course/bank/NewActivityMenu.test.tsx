import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { Route } from 'react-router-dom'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { NewActivityMenu } from './NewActivityMenu'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown> } = {}) => api(path, method, options.body),
  }
})

const STORE = [
  { id: 't-1', title: '電車難題', body: '一輛失控的電車正駛向五名工人。', category: 'life', recommended: true },
  { id: 't-2', title: '說謊救朋友', body: '你的朋友為了躲一個想傷害他的人，躲進了你家。', category: 'honesty', recommended: false },
]
const MINE = { items: [{ id: 'b-1', title: '借錢不還', scenario: '朋友向你借了錢。\n一直沒有還。', created_at: 1, updated_at: 1 }] }
const where = () => screen.getByTestId('where').textContent

function open(routes: Record<string, unknown> = {}) {
  const calls = mockApi({ 'GET /auth/me': signedInTeacher, 'GET /solo/practice/bank': STORE, 'GET /teacher-bank/items': MINE, 'GET /solo/trials/records': [], ...routes })
  renderAt('/teach/courses/c-1', '/teach/courses/:courseId', <NewActivityMenu courseId="c-1" />, <Route path="/teach/trials/:trialId" element={<p>trial-page</p>} />)
  return calls
}

async function openPicker(routes: Record<string, unknown> = {}) {
  const calls = open(routes)
  fireEvent.click(await screen.findByRole('button', { name: '新增活動' }))
  // 視窗一打開就讀兩份資料：包在 async act 裡，讀回來的更新才不會跑到 act 外面
  const item = screen.getByRole('menuitem', { name: /^從題庫挑選/ })
  await act(async () => { fireEvent.click(item) })
  return { calls, dialog: screen.getByRole('dialog', { name: '從題庫挑選題目' }) }
}

describe('＋新增活動 ▾', () => {
  test('two options: blank activity links to the editor; nothing is read before the picker opens', async () => {
    const calls = open()
    const button = await screen.findByRole('button', { name: '新增活動' })
    expect(button).toHaveAttribute('aria-haspopup', 'menu')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: '新增活動' })
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '空白活動自己寫活動名稱和情境', '從題庫挑選打開挑選視窗，選好後帶進新增活動頁',
    ])
    expect(within(menu).getByRole('menuitem', { name: /^空白活動/ })).toHaveAttribute('href', '/teach/courses/c-1/activities/new')
    expect(calls.some(call => call.key === 'GET /solo/practice/bank')).toBe(false)
  })

  test('keyboard: arrow down opens on the first option, arrows wrap, Esc closes back to the button', async () => {
    open()
    const button = await screen.findByRole('button', { name: '新增活動' })
    button.focus()
    fireEvent.keyDown(button, { key: 'ArrowDown' })
    const [blank, fromBank] = screen.getAllByRole('menuitem')
    expect(blank).toHaveFocus()
    fireEvent.keyDown(blank, { key: 'ArrowDown' })
    expect(fromBank).toHaveFocus()
    fireEvent.keyDown(fromBank, { key: 'ArrowDown' })
    expect(blank).toHaveFocus()
    fireEvent.keyDown(blank, { key: 'ArrowUp' })
    expect(fromBank).toHaveFocus()
    fireEvent.keyDown(fromBank, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button).toHaveFocus()
  })

  test('opening with the mouse focuses the first option; hovering another moves focus, so only one is highlighted', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: '新增活動' }))
    const [blank, fromBank] = screen.getAllByRole('menuitem')
    expect(blank).toHaveFocus()
    fireEvent.mouseEnter(fromBank)
    expect(fromBank).toHaveFocus()
  })

  test('clicking outside closes the menu', async () => {
    open()
    fireEvent.click(await screen.findByRole('button', { name: '新增活動' }))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('pick dialog from the course page', () => {
  test('starts on the store tab with every question and the first one previewed', async () => {
    const { calls, dialog } = await openPicker()
    expect(within(dialog).getByRole('tab', { name: '題庫商店' })).toHaveAttribute('aria-selected', 'true')
    const list = await within(dialog).findByRole('list', { name: '題庫商店' })
    expect(within(list).getAllByRole('button').map(row => row.textContent)).toEqual(['電車難題生命與責任', '說謊救朋友誠實'])
    const preview = within(dialog).getByRole('region', { name: '電車難題' })
    expect(within(preview).getByText('活動名稱')).toBeInTheDocument()
    expect(within(preview).getByText('一輛失控的電車正駛向五名工人。')).toBeInTheDocument()
    // 視窗裡沒有搜尋、分類、存到個人題庫
    expect(within(dialog).queryByRole('searchbox')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: /存到個人題庫/ })).toBeNull()
    expect(calls.map(call => call.key)).toEqual(expect.arrayContaining(['GET /solo/practice/bank', 'GET /teacher-bank/items']))
  })

  test('use from the store goes to the editor with ?topic=', async () => {
    const { dialog } = await openPicker()
    fireEvent.click(await within(dialog).findByRole('button', { name: /^說謊救朋友/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '使用這題' }))
    expect(where()).toBe('/teach/courses/c-1/activities/new?topic=t-2')
  })

  test('my bank tab lists the first scenario line and uses ?bankItem=', async () => {
    const { dialog } = await openPicker()
    const mine = within(dialog).getByRole('tab', { name: '個人題庫' })
    fireEvent.click(mine)
    expect(mine).toHaveAttribute('aria-selected', 'true')
    const list = await within(dialog).findByRole('list', { name: '個人題庫' })
    expect(within(list).getByRole('button').textContent).toBe('借錢不還朋友向你借了錢。')
    fireEvent.click(within(dialog).getByRole('button', { name: '使用這題' }))
    expect(where()).toBe('/teach/courses/c-1/activities/new?bankItem=b-1')
  })

  test('arrow keys switch tabs and switching selects that tab’s first question', async () => {
    const { dialog } = await openPicker()
    fireEvent.click(await within(dialog).findByRole('button', { name: /^說謊救朋友/ }))
    const store = within(dialog).getByRole('tab', { name: '題庫商店' })
    fireEvent.keyDown(store, { key: 'ArrowRight' })
    expect(within(dialog).getByRole('tab', { name: '個人題庫' })).toHaveFocus()
    fireEvent.keyDown(within(dialog).getByRole('tab', { name: '個人題庫' }), { key: 'ArrowLeft' })
    expect(store).toHaveAttribute('aria-selected', 'true')
    expect(within(dialog).getByRole('region', { name: '電車難題' })).toBeInTheDocument()
  })

  test('empty personal bank: one line, no preview, use disabled', async () => {
    const { dialog } = await openPicker({ 'GET /teacher-bank/items': { items: [] } })
    fireEvent.click(within(dialog).getByRole('tab', { name: '個人題庫' }))
    expect(await within(dialog).findByText('個人題庫還沒有題目')).toBeInTheDocument()
    expect(within(dialog).queryByRole('region')).toBeNull()
    expect(within(dialog).getByRole('button', { name: '使用這題' })).toBeDisabled()
  })

  test('loading keeps use disabled; one tab failing does not break the other, and retry works', async () => {
    let fail = true
    let answer: (value: unknown) => void = () => {}
    const { dialog } = await openPicker({
      'GET /solo/practice/bank': () => new Promise(resolve => { answer = resolve }),
      'GET /teacher-bank/items': () => { if (fail) throw new ApiError(500, 'INTERNAL'); return MINE },
    })
    expect(within(dialog).getByText('載入中')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '使用這題' })).toBeDisabled()
    await act(async () => { answer(STORE) })
    expect(await within(dialog).findByRole('region', { name: '電車難題' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('tab', { name: '個人題庫' }))
    const retry = within(dialog).getByRole('button', { name: '重試' })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('題目載入失敗')
    fail = false
    await act(async () => { fireEvent.click(retry) })
    expect(await within(dialog).findByRole('region', { name: '借錢不還' })).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('tab', { name: '題庫商店' }))
    expect(within(dialog).getByRole('region', { name: '電車難題' })).toBeInTheDocument()
  })

  test('cancel closes, and reopening starts on the store tab again', async () => {
    const { dialog } = await openPicker()
    fireEvent.click(within(dialog).getByRole('tab', { name: '個人題庫' }))
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(where()).toBe('/teach/courses/c-1')
    fireEvent.click(screen.getByRole('button', { name: '新增活動' }))
    const again = screen.getByRole('menuitem', { name: /^從題庫挑選/ })
    await act(async () => { fireEvent.click(again) })
    await waitFor(() => expect(screen.getByRole('tab', { name: '題庫商店' })).toHaveAttribute('aria-selected', 'true'))
  })
})

describe('先試一次 in the picker (題庫 3/3)', () => {
  const RECORDS = [{ title: '借錢不還', scenario: '朋友向你借了錢。\n一直沒有還。', count: 1, last_at: new Date(2026, 10, 12, 9).getTime() / 1000, latest_trial_id: 't-7' }]

  test('both tabs offer 先試一次 next to the name and show the record of a tried question', async () => {
    const { dialog } = await openPicker({ 'GET /solo/trials/records': RECORDS })
    const store = within(dialog).getByRole('region', { name: '電車難題' })
    expect(within(store).getByRole('button', { name: '先試一次' })).toBeInTheDocument()
    expect(within(store).queryByText(/你試過這題/)).toBeNull()
    await act(async () => { fireEvent.click(within(dialog).getByRole('tab', { name: '個人題庫' })) })
    const mine = within(dialog).getByRole('region', { name: '借錢不還' })
    expect(within(mine).getByRole('button', { name: '先試一次' })).toBeInTheDocument()
    expect(within(mine).getByText('你試過這題 1 次（11/12）')).toBeInTheDocument()
    expect(within(mine).getByRole('link', { name: '看試答紀錄' })).toHaveAttribute('href', '/teach/trials/t-7?returnTo=%2Fteach%2Fcourses%2Fc-1&record=1')
  })

  test('trying from the picker goes to the trial and comes back to the course page, the picker closed', async () => {
    const { calls, dialog } = await openPicker({ 'POST /solo/trials': { trial_id: 't-3' } })
    const store = within(dialog).getByRole('region', { name: '電車難題' })
    await act(async () => { fireEvent.click(within(store).getByRole('button', { name: '先試一次' })) })
    await waitFor(() => expect(where()).toBe('/teach/trials/t-3?returnTo=%2Fteach%2Fcourses%2Fc-1'))
    expect(calls.find(call => call.key === 'POST /solo/trials')?.body).toEqual({ topic_id: 't-1' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
