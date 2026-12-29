import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError } from '../../../contract/classroomClient'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { BankPage } from './BankPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown>; path?: Record<string, string> } = {}) =>
      api(Object.entries(options.path ?? {}).reduce((p, [k, v]) => p.replace(`{${k}}`, v), path), method, options.body),
  }
})

// 先試一次（題庫 3/3）的按鈕與試答紀錄：題庫商店、個人題庫用同一個元件（挑選視窗在 ActivityEditorPage.test）
const BANK = [
  { id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。', category: 'life', recommended: true },
  { id: 'lie', title: '說謊救朋友', body: '你的朋友躲進了你家。', category: 'honesty', recommended: true },
]
const ITEMS = [
  { id: 'b-lie', title: '說謊救朋友', scenario: '你的朋友躲進了你家。' },
  { id: 'b-own', title: '我自己的題目', scenario: '一段情境。' },
]
const DEC_5 = new Date(2026, 11, 5, 10, 0).getTime() / 1000
// 內容相同（頭尾空白不算）就是同一題，商店和個人題庫共用
const RECORDS = [{ title: ' 說謊救朋友', scenario: '你的朋友躲進了你家。\n', count: 2, last_at: DEC_5, latest_trial_id: 't-9' }]

function openStore(routes: Record<string, unknown> = {}, url = '/teach/bank/store?item=lie') {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/practice/bank': BANK,
    'GET /teacher-bank/items': { items: [] },
    'GET /solo/trials/records': RECORDS,
    ...routes,
  })
  renderAt(url, '/teach/bank/:tab', <BankPage />, <Route path="/teach/trials/:trialId" element={<p>trial-page</p>} />)
  return calls
}

function openMine(routes: Record<string, unknown> = {}, url = '/teach/bank/mine?item=b-lie') {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /teacher-bank/items': { items: ITEMS },
    'GET /solo/practice/bank': BANK,
    'GET /solo/trials/records': RECORDS,
    ...routes,
  })
  renderAt(url, '/teach/bank/:tab', <BankPage />, <Route path="/teach/trials/:trialId" element={<p>trial-page</p>} />)
  return calls
}

const where = () => screen.getByTestId('where').textContent

test('a tried question shows how many times, the date of the latest, and a link to it', async () => {
  openStore()
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  const line = await within(preview).findByText('你試過這題 2 次（12/5）')
  expect(line).toBeInTheDocument()
  expect(within(preview).getByRole('link', { name: '看試答紀錄' })).toHaveAttribute(
    'href', '/teach/trials/t-9?returnTo=%2Fteach%2Fbank%2Fstore%3Fitem%3Dlie&record=1',
  )
})

test('an untried question shows no trial line at all', async () => {
  openStore({}, '/teach/bank/store?item=trolley')
  const preview = await screen.findByRole('region', { name: '電車難題' })
  await waitFor(() => expect(within(preview).getByRole('button', { name: '先試一次' })).toBeEnabled())
  expect(within(preview).queryByText(/你試過這題/)).not.toBeInTheDocument()
  expect(within(preview).queryByRole('link', { name: '看試答紀錄' })).not.toBeInTheDocument()
})

test('the same question in 個人題庫 shares the record', async () => {
  openMine()
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  expect(await within(preview).findByText('你試過這題 2 次（12/5）')).toBeInTheDocument()
})

test('a 個人題庫 question shown in translation finds the record under either text', async () => {
  const item = { id: 'b-lie', title: 'Lying for a friend', scenario: 'A friend hides.', translated_title: '說謊救朋友', translated_scenario: '你的朋友躲進了你家。' }
  openMine({ 'GET /teacher-bank/items': { items: [item] } })
  expect(await screen.findByText('你試過這題 2 次（12/5）')).toBeInTheDocument()
})

test('trying a store topic opens a trial on it and goes to the trial page, back to this topic', async () => {
  let finish: (value: unknown) => void = () => {}
  const calls = openStore({ 'POST /solo/trials': () => new Promise(resolve => { finish = resolve }) })
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  const button = within(preview).getByRole('button', { name: '先試一次' })
  fireEvent.click(button)
  // 開好之前不能再按
  await waitFor(() => expect(button).toBeDisabled())
  expect(button).toHaveTextContent('試答準備中…')
  expect(button).toHaveAttribute('aria-busy', 'true')
  fireEvent.click(button)
  expect(calls.filter(call => call.key === 'POST /solo/trials')).toEqual([{ key: 'POST /solo/trials', body: { topic_id: 'lie' } }])
  await act(async () => { finish({ trial_id: 't-1' }) })
  await waitFor(() => expect(where()).toBe('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fstore%3Fitem%3Dlie'))
})

test('trying a 個人題庫 question sends its id', async () => {
  const calls = openMine({ 'POST /solo/trials': { trial_id: 't-2' } })
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  // ⋮ 還在，排在「先試一次」右邊
  const buttons = within(preview).getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent)
  expect(buttons.slice(0, 2)).toEqual(['先試一次', '「說謊救朋友」的更多動作'])
  fireEvent.click(within(preview).getByRole('button', { name: '先試一次' }))
  await waitFor(() => expect(where()).toBe('/teach/trials/t-2?returnTo=%2Fteach%2Fbank%2Fmine%3Fitem%3Db-lie'))
  expect(calls.find(call => call.key === 'POST /solo/trials')?.body).toEqual({ bank_item_id: 'b-lie' })
})

test('no AI connection says to set one up first, with a link, and stays on the page', async () => {
  openStore({ 'POST /solo/trials': () => { throw new ApiError(503, 'TRIAL_UNAVAILABLE') } })
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  const button = within(preview).getByRole('button', { name: '先試一次' })
  fireEvent.click(button)
  const alert = await within(preview).findByRole('alert')
  // 只寫一行：一句說明＋連結，「AI 連線設定」不重複
  expect(alert).toHaveTextContent(/^還沒有可用的 AI 連線。前往 AI 連線設定$/)
  expect(within(alert).getByRole('link', { name: '前往 AI 連線設定' })).toHaveAttribute('href', '/teach/ai-settings')
  expect(where()).toBe('/teach/bank/store?item=lie')
  expect(button).toBeEnabled()
})

test('a records request that fails only hides the line', async () => {
  openStore({ 'GET /solo/trials/records': () => { throw new ApiError(500, 'INTERNAL') } })
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  expect(within(preview).getByRole('button', { name: '先試一次' })).toBeInTheDocument()
  expect(within(preview).queryByText(/你試過這題/)).not.toBeInTheDocument()
})

test.each([true, false])('the trial page is told whether it is the trial left unfinished (%s)', async resumed => {
  openStore({ 'POST /solo/trials': { trial_id: 't-1', resumed } })
  const preview = await screen.findByRole('region', { name: '說謊救朋友' })
  fireEvent.click(within(preview).getByRole('button', { name: '先試一次' }))
  await waitFor(() => expect(where()).toContain('/teach/trials/t-1'))
  expect(JSON.parse(screen.getByTestId('where').dataset.state ?? '{}')).toEqual({ resumed })
})
