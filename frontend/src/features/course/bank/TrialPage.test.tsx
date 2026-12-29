import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { AuthProvider } from '../../auth/AuthContext'
import { PublicConfigProvider } from '../../../shared/publicConfig'
import { ApiError } from '../../../contract/classroomClient'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { DEFAULT_RETURN, safeReturnTo, TrialPage } from './TrialPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: unknown } = {}) => api(path, method, options.body),
  }
})

const attempt = {
  id: 't-1', activity_id: 'a-1', activity_title: '說謊救朋友',
  course_id: 'c-1', course_name: '試答', display_name: '陳老師', state: 'answering',
  scenario_index: 0,
  scenarios: [{ index: 0, id: 's1', text: '你的朋友躲進了你家。那個人敲門，問你朋友在不在裡面。', answer: null, status: 'in_progress', confirmed_summary: null }],
  messages: [], candidate_summary: null, summary_digest: null, principle_hint: null,
  revising: false, rejected_summary: null, notice: null, available_actions: ['send_message'],
}

function open(url: string, routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/trials/t-1': { title: '說謊救朋友', attempt },
    'GET /solo/trials/t-1?record=1': { title: '說謊救朋友', attempt: { ...attempt, available_actions: [] } },
    ...routes,
  })
  renderAt(url, '/teach/trials/:trialId', <TrialPage />)
  return calls
}

const where = () => screen.getByTestId('where')

describe('returnTo', () => {
  it.each([
    ['/teach/bank/store?item=lie', '/teach/bank/store?item=lie'],
    ['/teach/courses/c-1/activities/new', '/teach/courses/c-1/activities/new'],
    [null, DEFAULT_RETURN],
    ['', DEFAULT_RETURN],
    ['https://evil.example/', DEFAULT_RETURN],
    ['//evil.example/', DEFAULT_RETURN],
    ['/\\evil.example', DEFAULT_RETURN],
    ['teach/bank/mine', DEFAULT_RETURN],
    ['/teach/trials/t-2', DEFAULT_RETURN],
    ['/teach/trials', DEFAULT_RETURN],
  ])('%s → %s', (value, expected) => {
    expect(safeReturnTo(value)).toBe(expected)
  })
})

test('shows the dialogue under the trial header, with the note and no avatar', async () => {
  open('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fstore%3Fitem%3Dlie')
  expect(await screen.findByText('試答 · 說謊救朋友')).toBeInTheDocument()
  expect(screen.getByText('試答中')).toBeInTheDocument()
  // 頁首只有標題那一列；說明框只講試答的隱私，不再有「蘇格拉底不評對錯…」
  expect(screen.queryByText('和蘇格拉底談談你的想法')).toBeNull()
  expect(screen.queryByText(/不評對錯/)).toBeNull()
  // 第一個情境是原文
  expect(screen.getByText('你的朋友躲進了你家。那個人敲門，問你朋友在不在裡面。')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '這段對話在做什麼' })).toBeInTheDocument()
  expect(screen.getByText('這是試答，對話只有你看得到，不會出現在任何課程或統計裡。')).toBeInTheDocument()
  // Figma 5-1：黑板正下方那行（第一個情境是原文，後面依回答延伸）
  expect(screen.getByText('初始情境固定，後續根據學生回答獨立延伸討論')).toBeInTheDocument()
  expect(screen.getByLabelText('你的回答')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '回到課程' })).not.toBeInTheDocument()
  expect(screen.queryByLabelText('陳老師')).not.toBeInTheDocument()
})

test('ending the trial goes back to the page it came from, saying so in the navigation state', async () => {
  const calls = open('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fstore%3Fitem%3Dlie')
  fireEvent.click(await screen.findByRole('button', { name: '結束試答' }))
  await waitFor(() => expect(where()).toHaveTextContent('/teach/bank/store?item=lie'))
  expect(JSON.parse(where().dataset.state ?? '{}')).toEqual({ fromTrial: true })
  // 結束不改變對話：沒有任何 POST
  expect(calls.filter(call => !call.key.startsWith('GET '))).toEqual([])
})

test('a returnTo that is not a page of this site goes back to the store', async () => {
  open('/teach/trials/t-1?returnTo=%2F%2Fevil.example')
  fireEvent.click(await screen.findByRole('button', { name: '結束試答' }))
  await waitFor(() => expect(where()).toHaveTextContent(DEFAULT_RETURN))
})

test('no returnTo goes back to the store too', async () => {
  open('/teach/trials/t-1')
  fireEvent.click(await screen.findByRole('button', { name: '結束試答' }))
  await waitFor(() => expect(where()).toHaveTextContent(DEFAULT_RETURN))
})

test('record=1 reads the trial read-only once, with 返回 and the record tag', async () => {
  const calls = open('/teach/trials/t-1?record=1&returnTo=%2Fteach%2Fbank%2Fmine')
  expect(await screen.findByText('試答紀錄')).toBeInTheDocument()
  expect(screen.queryByText('試答中')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('你的回答')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '結束試答' })).not.toBeInTheDocument()
  expect(calls.map(call => call.key)).toContain('GET /solo/trials/t-1?record=1')
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  await waitFor(() => expect(where()).toHaveTextContent('/teach/bank/mine'))
})

// Fizzy #290：聊完的試答，總結卡片沒有學生頁的「回到活動」（那是學生的頁面），沒統整的標題也換成試答的
const finished = {
  ...attempt, state: 'completed', available_actions: [],
  scenarios: [{ ...attempt.scenarios[0], answer: '開門前先問他要做什麼。', status: 'completed' }],
}
const finalSummary = {
  points: [{ text: '你認為誠實有例外。', sources: [] }],
  trajectory: [{ position: '先問清楚再決定', shift_reason: '', sources: [] }],
  final_position: '你最後選擇保護朋友。',
  reasoning_style: '你常從後果來判斷。',
  open_question: null,
}

test.each([
  ['the trial', '/teach/trials/t-1', 'GET /solo/trials/t-1'],
  ['the record', '/teach/trials/t-1?record=1', 'GET /solo/trials/t-1?record=1'],
])('a finished trial’s summary card has no 回到活動 (%s)', async (_, url, key) => {
  open(url, { [key]: { title: '說謊救朋友', attempt: { ...finished, final_summary: finalSummary, final_status: 'confirmed' } } })
  expect(await screen.findByRole('heading', { name: '你的思路統整' })).toBeInTheDocument()
  expect(screen.getByText('你最後選擇保護朋友。')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '回到活動' })).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: /learn/ })).not.toBeInTheDocument()
})

test('a trial finished without a summary says the trial has ended, not the activity', async () => {
  open('/teach/trials/t-1?record=1', { 'GET /solo/trials/t-1?record=1': { title: '說謊救朋友', attempt: { ...finished, final_summary: null } } })
  expect(await screen.findByRole('heading', { name: '這次試答已經結束' })).toBeInTheDocument()
  expect(screen.queryByText('這個活動已經完成')).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '回到活動' })).not.toBeInTheDocument()
})

test('another teacher’s or a missing trial says so and offers a way back', async () => {
  open('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fmine', {
    'GET /solo/trials/t-1': () => { throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND') },
  })
  expect(await screen.findByRole('heading', { name: '找不到這場試答。' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '返回' }))
  await waitFor(() => expect(where()).toHaveTextContent('/teach/bank/mine'))
})

// 完成標準 2「語音能用」：語音照學生頁現有的，後台開著語音時試答頁有語音入口；看紀錄時沒有（唯讀）
describe('voice, when the admin has it on', () => {
  function openWithVoice(url: string) {
    const voiceAvailableAttempt = { ...attempt, voice_available: true }
    mockApi({
      'GET /auth/me': signedInTeacher,
      'GET /solo/trials/t-1': { title: '說謊救朋友', attempt: voiceAvailableAttempt },
      'GET /solo/trials/t-1?record=1': { title: '說謊救朋友', attempt: { ...voiceAvailableAttempt, available_actions: [] } },
    })
    render(<MemoryRouter initialEntries={[url]}>
      <PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
        <AuthProvider><Routes><Route path="/teach/trials/:trialId" element={<TrialPage />} /></Routes></AuthProvider>
      </PublicConfigProvider>
    </MemoryRouter>)
  }

  test('the trial offers the same voice card as the student page, in the left column', async () => {
    openWithVoice('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fstore')
    const input = await screen.findByRole('textbox', { name: '你的回答' })
    const start = within(document.querySelector<HTMLElement>('.solo-question')!).getByRole('button', { name: '開始語音模式' })
    expect(within(input.closest<HTMLElement>('.solo-composer')!).getByRole('button', { name: '開始語音模式' })).toBeEnabled()
    expect(start.closest('.solo-question')).not.toBeNull()
  })

  test('the record offers no voice', async () => {
    openWithVoice('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fstore&record=1')
    await screen.findByText('試答紀錄', { exact: true })
    expect(screen.queryByRole('button', { name: '開始語音模式' })).toBeNull()
  })
})

// 試答左邊只有情境和查一查：老師的資料是給學生的，試答不顯示、也不去讀
test('the trial has 情境 and 查一查 only, no 老師的資料', async () => {
  const calls = open('/teach/trials/t-1?returnTo=%2Fteach%2Fcourses%2Fc-1%2Factivities%2Fnew', {
    'GET /solo/activities/a-1/searches': { limit: 20, used: 0, items: [] },
  })
  const tabs = await screen.findAllByRole('tab')
  expect(tabs.map(tab => tab.textContent)).toEqual(['情境', '查一查Alt K'])
  fireEvent.keyDown(tabs[0], { key: 'ArrowRight' })
  expect(screen.getByRole('tab', { name: /查一查/ })).toHaveAttribute('aria-selected', 'true')
  expect(calls.map(call => call.key)).not.toContain('GET /activities/a-1/materials')
})

test('看試答紀錄 keeps the board alone', async () => {
  open('/teach/trials/t-1?record=1&returnTo=%2Fteach%2Fbank%2Fstore')
  expect(await screen.findByText('試答 · 說謊救朋友')).toBeInTheDocument()
  expect(screen.queryByRole('tab')).toBeNull()
})

test('a teacher cut off while sending in a trial gets the same: what arrived leaves the box', async () => {
  let cut = false
  let online = true
  const down = () => new ApiError(0, 'Network Error')
  const stored = { ...attempt, state: 'in_dialogue', messages: [
    { id: 'm-1', scenario_index: 0, role: 'student', text: '我會說謊。', created_at: 1 },
    { id: 'm-2', scenario_index: 0, role: 'tutor', text: '為什麼？', created_at: 2 }] }
  const read = () => { if (!online) throw down(); return cut ? stored : attempt }
  const calls = open('/teach/trials/t-1', {
    'GET /solo/trials/t-1': () => ({ title: '說謊救朋友', attempt: read() }),
    'GET /solo/attempts/t-1': read,
    'POST /solo/attempts/t-1/send_message': () => { cut = true; online = false; throw down() },
  })
  fireEvent.change(await screen.findByLabelText('你的回答'), { target: { value: '我會說謊。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  online = true
  fireEvent(window, new Event('online'))
  expect(await screen.findByText('為什麼？')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue(''))
  expect(calls.filter(call => call.key.startsWith('POST'))).toHaveLength(1)
})

// 離開後再試同一題：接回上一場；要從頭來按「重新開始」
const RESUMED = '這題上次的試答還沒聊完，已接回那一場。想從頭來，按右上的「重新開始」。'

test('says so when it is the trial left unfinished, and only then', async () => {
  mockApi({ 'GET /auth/me': signedInTeacher, 'GET /solo/trials/t-1': { title: '說謊救朋友', attempt } })
  const { unmount } = renderAt({ pathname: '/teach/trials/t-1', state: { resumed: true } }, '/teach/trials/:trialId', <TrialPage />)
  expect(await screen.findByText(RESUMED)).toBeInTheDocument()
  unmount()
  open('/teach/trials/t-1')
  expect(await screen.findByLabelText('你的回答')).toBeInTheDocument()
  expect(screen.queryByText(RESUMED)).not.toBeInTheDocument()
})

test('重新開始 asks first, then opens a new trial in place of this one, back to the same page', async () => {
  const calls = open('/teach/trials/t-1?returnTo=%2Fteach%2Fbank%2Fmine', {
    'POST /solo/trials': { trial_id: 't-2', resumed: false },
    'GET /solo/trials/t-2': { title: '說謊救朋友', attempt: { ...attempt, id: 't-2' } },
  })
  const posts = () => calls.filter(call => call.key === 'POST /solo/trials')
  fireEvent.click(await screen.findByRole('button', { name: '重新開始' }))
  fireEvent.click(within(screen.getByRole('dialog', { name: '重新開始這題試答？' })).getByRole('button', { name: '取消' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(posts()).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: '重新開始' }))
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: '重新開始' })
  fireEvent.click(confirm)
  fireEvent.click(confirm)
  await waitFor(() => expect(where()).toHaveTextContent('/teach/trials/t-2?returnTo=%2Fteach%2Fbank%2Fmine'))
  expect(posts()).toEqual([{ key: 'POST /solo/trials', body: { restart_of: 't-1' } }])
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByText(RESUMED)).not.toBeInTheDocument()
})

test('a restart that fails says why and stays on this trial', async () => {
  open('/teach/trials/t-1', { 'POST /solo/trials': () => { throw new ApiError(503, 'TRIAL_UNAVAILABLE') } })
  fireEvent.click(await screen.findByRole('button', { name: '重新開始' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新開始' }))
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(where()).toHaveTextContent('/teach/trials/t-1')
})

test('看試答紀錄 has no 重新開始', async () => {
  open('/teach/trials/t-1?record=1')
  expect(await screen.findByText('試答紀錄')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重新開始' })).not.toBeInTheDocument()
})

test('while the new trial is being prepared the dialog cannot be closed; a failure lets go of it', async () => {
  let fail: (reason: unknown) => void = () => {}
  open('/teach/trials/t-1', { 'POST /solo/trials': () => new Promise((_, reject) => { fail = reject }) })
  fireEvent.click(await screen.findByRole('button', { name: '重新開始' }))
  const dialog = screen.getByRole('dialog')
  const cancel = within(dialog).getByRole('button', { name: '取消' })
  const close = within(dialog).getByRole('button', { name: '關閉' })
  fireEvent.click(within(dialog).getByRole('button', { name: '重新開始' }))
  expect(await within(dialog).findByRole('button', { name: '試答準備中…' })).toBeDisabled()
  expect(cancel).toBeDisabled()
  expect(close).toBeDisabled()
  fireEvent.keyDown(document, { key: 'Escape' })
  fireEvent.mouseDown(dialog.parentElement!)
  expect(dialog).toBeInTheDocument()
  await act(async () => { fail(new ApiError(503, 'TRIAL_UNAVAILABLE')) })
  expect(within(dialog).getByRole('alert')).toBeInTheDocument()
  expect(cancel).toBeEnabled()
  expect(close).toBeEnabled()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test.each([true, false])('a restart says when the materials had expired (%s)', async expired => {
  open('/teach/trials/t-1', {
    'POST /solo/trials': { trial_id: 't-2', resumed: false, materials_expired: expired },
    'GET /solo/trials/t-2': { title: '說謊救朋友', attempt: { ...attempt, id: 't-2' } },
  })
  fireEvent.click(await screen.findByRole('button', { name: '重新開始' }))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新開始' }))
  await waitFor(() => expect(where()).toHaveTextContent('/teach/trials/t-2'))
  expect(await screen.findByLabelText('你的回答')).toBeInTheDocument()
  expect(screen.queryAllByText(/附的資料超過一天，已經清掉/)).toHaveLength(expired ? 1 : 0)
  expect(screen.queryByText(RESUMED)).not.toBeInTheDocument()
})
