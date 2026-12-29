import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AppRoutes } from '../../app/routes'
import { AuthProvider } from '../auth/AuthContext'
import { applyLocale } from '../../i18n'
import { ApiError } from '../../contract/classroomClient'
import { mockApi, signedIn } from '../../testing/pageHarness'
import { readSoloDraft, soloDraftKey, soloSendId, unsentSoloDraft, writeSoloDraft } from './soloDraft'

// O12：情境整理卡用「再聊聊」「繼續」，「不太對」留成小連結；O10：最終統整先問對不對，確認後才問要不要再聊；
// 學生下載自己的對話與統整。按鈕一律只看後端給的 available_actions。
jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('../../app/legacyRoutes', () => ({
  LegacyClassroomRoute: () => null,
  LegacyTeacherCourseRoute: () => null,
  LegacyTeacherRoute: () => null,
}))

const activity = {
  activity_id: 'a-1', title: '電車難題', course_id: 'c-1', course_name: '哲學導論',
  status: 'open', ends_at: 1_782_317_940,
  attempt: { id: 'attempt-1', state: 'confirming', scenario_index: 0 },
}
const summary = {
  current_position: '不拉下拉桿', reason_summary: '主動介入會讓我直接承擔另一個人的死亡。',
  relevant_conditions: [], unresolved_issue: '', principle_note: '', sources: [],
}
const message = (id: string, role: 'student' | 'tutor', text: string, over: Record<string, unknown> = {}) => ({
  id, scenario_index: 0, role, text, created_at: 1, move: null, revise_hint: null,
  final_feedback: false, after_summary: false, locale: null, ...over,
})
const confirming = {
  id: 'attempt-1', activity_id: 'a-1', activity_title: '電車難題', course_id: 'c-1', course_name: '哲學導論',
  display_name: '小華', state: 'confirming', scenario_index: 0,
  scenarios: [{ index: 0, id: 's1', text: '一輛失控的電車正駛向五名工人。', answer: '不拉', status: 'in_progress', confirmed_summary: null, capped_summary: null, change: null, lead: null }],
  messages: [message('m-1', 'student', '不拉'), message('m-2', 'tutor', '為什麼？')],
  candidate_summary: summary, summary_digest: 'digest-1', principle_hint: null,
  revising: false, rejected_summary: null, notice: null, voice_available: false,
  final_summary: null, final_digest: null, final_status: null, final_revised: false, next_scenario_failed: false, writing_next_scenario: false, after_summary_capped: false,
  available_actions: ['confirm_viewpoint', 'talk_more', 'revise_viewpoint'],
}
const finalSummary = {
  points: [{ text: '你認為主動介入和任其發生不一樣。', sources: [] }],
  trajectory: [{ position: '不拉下拉桿', shift_reason: '', sources: [] }],
  final_position: '你最後選擇不拉下拉桿。', reasoning_style: '你常看傷害是誰造成的。', open_question: '',
}
const reflecting = {
  ...confirming, state: 'reflecting', candidate_summary: null, summary_digest: null,
  scenarios: [{ ...confirming.scenarios[0], status: 'goal_met', confirmed_summary: summary }],
  final_summary: finalSummary, final_digest: 'final-digest',
  available_actions: ['submit_reflection', 'continue_reflection'],
}
const talking = {
  ...reflecting, state: 'talking_after_summary', final_digest: null, final_status: 'confirmed',
  available_actions: ['talk_after_summary'],
}
/** Someone who had talked on while it was still offered: only they have the box. */
const talked = {
  ...talking,
  messages: [
    ...talking.messages,
    message('t-1', 'student', '先前說過的話', { after_summary: true }),
    message('t-2', 'tutor', '先前的回覆', { after_summary: true }),
  ],
}

function renderPage(routes: Record<string, unknown>) {
  const calls = mockApi({ 'GET /auth/me': { ...signedIn, locale: 'zh-Hant' }, 'GET /solo/activities/a-1': activity, ...routes })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)
  return calls
}

/** 不太對 opens its box; the one for talking on (null) is already there. */
async function openBox(button: string | null) {
  if (button) fireEvent.click(await screen.findByRole('button', { name: button }))
}

beforeEach(async () => {
  localStorage.clear()
  await applyLocale('zh-Hant')
})

describe('O12: a scenario summary offers 再聊聊 and 繼續', () => {
  test('再聊聊 goes back to talking without asking what was wrong', async () => {
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': confirming,
      'POST /solo/attempts/attempt-1/talk_more': {
        ...confirming, state: 'in_dialogue', candidate_summary: null, summary_digest: null, available_actions: ['send_message'],
      },
    })
    expect(await screen.findByRole('button', { name: '繼續' })).toBeEnabled()
    // 不太對 is still there, as a small link.
    expect(screen.getByRole('button', { name: '這段整理不太對？說清楚一點' })).toHaveClass('solo-link')
    fireEvent.click(screen.getByRole('button', { name: '再聊聊' }))
    await waitFor(() => expect(calls).toContainEqual({ key: 'POST /solo/attempts/attempt-1/talk_more', body: undefined }))
    expect(await screen.findByLabelText('回答蘇格拉底')).toBeInTheDocument()
    expect(screen.queryByText('哪裡不太對？（可選一項）')).toBeNull()
    expect(calls.some(call => call.key.endsWith('/revise_viewpoint'))).toBe(false)
  })

  test('繼續 confirms the summary shown', async () => {
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': confirming,
      'POST /solo/attempts/attempt-1/confirm_viewpoint': { ...reflecting, state: 'awaiting_reflection_prompt', available_actions: [] },
    })
    fireEvent.click(await screen.findByRole('button', { name: '繼續' }))
    await waitFor(() => expect(calls).toContainEqual({
      key: 'POST /solo/attempts/attempt-1/confirm_viewpoint', body: { summary_digest: 'digest-1' },
    }))
  })

  test('no 再聊聊 when the backend does not offer it', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': { ...confirming, available_actions: ['confirm_viewpoint'] } })
    expect(await screen.findByRole('button', { name: '繼續' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '再聊聊' })).toBeNull()
    expect(screen.queryByRole('button', { name: '這段整理不太對？說清楚一點' })).toBeNull()
  })
})

describe('整理我的想法: the card again after talking on', () => {
  const inDialogue = { ...confirming, state: 'in_dialogue', candidate_summary: null, summary_digest: null }
  const back = { ...inDialogue, available_actions: ['send_message', 'refresh_summary'] }
  const latest = { ...confirming, candidate_summary: { ...summary, reason_summary: '是家人的話更不能傷害' }, summary_digest: 'digest-2' }

  test('is shown only when the backend offers it', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': { ...inDialogue, available_actions: ['send_message'] } })
    expect(await screen.findByLabelText('回答蘇格拉底')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '整理我的想法' })).toBeNull()
  })

  test('shows the latest card and keeps the words not sent yet', async () => {
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': back,
      'POST /solo/attempts/attempt-1/refresh_summary': latest,
      'POST /solo/attempts/attempt-1/talk_more': { ...inDialogue, available_actions: ['send_message'] },
      'POST /solo/attempts/attempt-1/confirm_viewpoint': { ...reflecting, state: 'awaiting_reflection_prompt', available_actions: [] },
    })
    fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '打到一半的話' } })
    fireEvent.click(screen.getByRole('button', { name: '整理我的想法' }))
    expect(await screen.findByText('是家人的話更不能傷害')).toBeInTheDocument()
    expect(calls).toContainEqual({ key: 'POST /solo/attempts/attempt-1/refresh_summary', body: undefined })
    expect(screen.getByText('打到一半的話')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '再聊聊' }))
    expect(await screen.findByLabelText('回答蘇格拉底')).toHaveValue('打到一半的話')
  })

  test.each([['zh-Hans', '整理我的想法'], ['en', 'Sum up my thinking'], ['es', 'Resumir mis ideas']] as const)('is named in %s', async (locale, name) => {
    renderPage({ 'GET /auth/me': { ...signedIn, locale }, 'GET /solo/attempts/attempt-1': back })
    expect(await screen.findByRole('button', { name })).toBeInTheDocument()
  })
})

describe('O10: talking on after the confirmed final summary', () => {
  test('first it only asks whether the summary is right', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': reflecting })
    const card = (await screen.findByRole('heading', { name: '我試著整理你整個思路，這樣說對嗎？' })).closest('section')!
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['不太對', '對，確認'])
    expect(screen.queryByText('還想再聊聊嗎？')).toBeNull()
    expect(screen.queryByRole('button', { name: '再聊聊' })).toBeNull()
  })

  test('對，確認 confirms it and that is the end: only 下載 and 回到活動 are left', async () => {
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': reflecting,
      'POST /solo/attempts/attempt-1/submit_reflection': talking,
    })
    fireEvent.click(await screen.findByRole('button', { name: '對，確認' }))
    await waitFor(() => expect(calls).toContainEqual({
      key: 'POST /solo/attempts/attempt-1/submit_reflection', body: { summary_digest: 'final-digest' },
    }))
    expect(await screen.findByText('已確認')).toBeInTheDocument()
    const card = screen.getByRole('heading', { name: '你的思路統整' }).closest('section')!
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['下載對話與統整'])
    expect(within(card).getAllByRole('link').map(link => link.textContent)).toEqual(['回到活動'])
    expect(screen.queryByText('還想再聊聊嗎？')).toBeNull()
    expect(screen.queryByRole('button', { name: '再聊聊' })).toBeNull()
    expect(screen.queryByLabelText('你還想聊什麼？')).toBeNull()
  })

  test('who had talked on still sees it all and can go on', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': talked })
    const talk = await screen.findByRole('region', { name: '再聊聊' })
    expect(within(talk).getByText('先前說過的話')).toBeInTheDocument()
    expect(within(talk).getByText('先前的回覆')).toBeInTheDocument()
    expect(within(talk).getByLabelText('你還想聊什麼？')).toBeEnabled()
    expect(within(talk).getByLabelText('你還想聊什麼？')).not.toHaveFocus()
  })

  test.each([
    ['ended as 未確認', 'open', { state: 'completed', final_status: 'unconfirmed' }],
    ['confirmed, but the activity has ended', 'ended', {}],
  ])('%s: it does not ask whether to talk on', async (_, status, over) => {
    renderPage({
      'GET /solo/activities/a-1': { ...activity, status },
      'GET /solo/attempts/attempt-1': { ...talking, ...over, available_actions: [] },
    })
    expect(await screen.findByRole('heading', { name: '你的思路統整' })).toBeInTheDocument()
    expect(screen.queryByText('還想再聊聊嗎？')).toBeNull()
    expect(screen.queryByRole('button', { name: '再聊聊' })).toBeNull()
    expect(screen.queryByLabelText('你還想聊什麼？')).toBeNull()
  })

  test('a message goes out as talk_after_summary and shows below the summary, not in the scenario', async () => {
    const answered = {
      ...talked,
      messages: [
        ...talked.messages,
        message('m-3', 'student', '我還是覺得很難選', { after_summary: true }),
        message('m-4', 'tutor', '最讓你放不下的是哪一點？', { after_summary: true }),
      ],
    }
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': talked,
      'POST /solo/attempts/attempt-1/talk_after_summary': answered,
    })
    fireEvent.change(await screen.findByLabelText('你還想聊什麼？'), { target: { value: '  我還是覺得很難選 ' } })
    fireEvent.click(screen.getByRole('button', { name: '送出' }))
    await waitFor(() => expect(calls).toContainEqual({
      key: 'POST /solo/attempts/attempt-1/talk_after_summary', body: { text: '我還是覺得很難選', send_id: expect.any(String) },
    }))
    const talk = await screen.findByRole('region', { name: '再聊聊' })
    expect(within(talk).getByText('最讓你放不下的是哪一點？')).toBeInTheDocument()
    expect(within(talk).getByText('我還是覺得很難選')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: /對話/ })).queryByText('最讓你放不下的是哪一點？')).toBeNull()
  })

  test('a reply that failed offers retry, as the backend allows', async () => {
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': {
        ...talking, state: 'after_summary_unavailable', notice: 'tutor_unavailable', available_actions: ['retry'],
        messages: [...talking.messages, message('m-3', 'student', '還想說', { after_summary: true })],
      },
      'POST /solo/attempts/attempt-1/retry': talking,
    })
    expect(await screen.findByText('蘇格拉底暫時無法回應')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重試' }))
    await waitFor(() => expect(calls).toContainEqual({ key: 'POST /solo/attempts/attempt-1/retry', body: undefined }))
  })

  test('while the reply is still on its way it says so and offers nothing to press', async () => {
    const said = message('m-3', 'student', '還想說', { after_summary: true })
    const waiting = { ...talking, state: 'awaiting_after_summary', available_actions: [], messages: [...talking.messages, said] }
    // Still waiting: thinking, and nothing to press.
    const first = renderPage({ 'GET /solo/attempts/attempt-1': waiting })
    const talk = await screen.findByRole('region', { name: '再聊聊' })
    expect(within(talk).getByText('還想說')).toBeInTheDocument()
    expect(within(talk).getByText('正在想你說的話…')).toBeInTheDocument()
    expect(within(talk).queryByRole('button', { name: '重試' })).toBeNull()
    expect(first.some(call => call.key.endsWith('/retry'))).toBe(false)
  })

  test('after a reload into a stale wait, retry recovers the reply', async () => {
    const said = message('m-3', 'student', '還想說', { after_summary: true })
    const stale = { ...talking, state: 'awaiting_after_summary', available_actions: ['retry'], messages: [...talking.messages, said] }
    const answered = { ...talking, messages: [...stale.messages, message('m-4', 'tutor', '你最放不下哪一點？', { after_summary: true })] }
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': stale,
      'POST /solo/attempts/attempt-1/retry': answered,
    })
    const talk = await screen.findByRole('region', { name: '再聊聊' })
    expect(within(talk).getByText('蘇格拉底暫時無法回應')).toBeInTheDocument()
    expect(within(talk).queryByText('正在想你說的話…')).toBeNull()
    fireEvent.click(within(talk).getByRole('button', { name: '重試' }))
    await waitFor(() => expect(calls).toContainEqual({ key: 'POST /solo/attempts/attempt-1/retry', body: undefined }))
    expect(await within(talk).findByText('你最放不下哪一點？')).toBeInTheDocument()
    expect(within(talk).queryByRole('button', { name: '重試' })).toBeNull()
    expect(within(talk).queryByText('蘇格拉底暫時無法回應')).toBeNull()
  })

  test('without talk_after_summary (the activity ended) there is no box and no 再聊聊', async () => {
    renderPage({
      'GET /solo/attempts/attempt-1': {
        ...talking, available_actions: [],
        messages: [...talking.messages, message('m-3', 'student', '還想說', { after_summary: true })],
      },
    })
    expect(await screen.findByText('還想說')).toBeInTheDocument()
    expect(screen.queryByLabelText('你還想聊什麼？')).toBeNull()
    expect(screen.queryByRole('button', { name: '再聊聊' })).toBeNull()
    // Nothing offered is not the same as out of messages.
    expect(screen.queryByText('這段續聊的訊息已達上限。')).toBeNull()
  })

  test.each(['open', 'ended'])('out of messages, it says so (activity %s)', async status => {
    renderPage({
      'GET /solo/activities/a-1': { ...activity, status },
      'GET /solo/attempts/attempt-1': {
        ...talking, available_actions: [], after_summary_capped: true,
        messages: [...talking.messages, message('m-3', 'student', '還想說', { after_summary: true })],
      },
    })
    expect(await screen.findByText('這段續聊的訊息已達上限。')).toBeInTheDocument()
    expect(screen.queryByLabelText('你還想聊什麼？')).toBeNull()
  })
})

describe('sentences on the final review', () => {
  test('one that is too long is kept whole, says by how much, and cannot be sent', async () => {
    const calls = renderPage({ 'GET /solo/attempts/attempt-1': reflecting })
    fireEvent.click(await screen.findByRole('button', { name: '不太對' }))
    const box = screen.getByLabelText('哪裡不對？寫一句就好')
    fireEvent.change(box, { target: { value: '字'.repeat(4003) } })
    expect(box).toHaveValue('字'.repeat(4003))
    expect(screen.getByText('超過 3 字。一則最多 4000 字，刪短後才能送出。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '請蘇格拉底重寫' })).toBeDisabled()
    fireEvent.submit(box.closest('form')!)
    expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
  })

  test('the same limit holds for talking on', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': talked })
    fireEvent.change(await screen.findByLabelText('你還想聊什麼？'), { target: { value: '字'.repeat(4001) } })
    expect(screen.getByText('超過 1 字。一則最多 4000 字，刪短後才能送出。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '送出' })).toBeDisabled()
  })

  test.each([
    ['what was wrong', reflecting, 'continue_reflection', '不太對', '哪裡不對？寫一句就好', '請蘇格拉底重寫'],
    ['talking on', talked, 'talk_after_summary', null, '你還想聊什麼？', '送出'],
  ])('%s, refused because the activity ended, stays on the page to copy', async (_, view, action, open, label, send) => {
    let ended = false
    renderPage({
      'GET /solo/activities/a-1': () => ended ? { ...activity, status: 'ended' } : activity,
      'GET /solo/attempts/attempt-1': () => ended ? { ...view, available_actions: [] } : view,
      [`POST /solo/attempts/attempt-1/${action}`]: () => { ended = true; throw new ApiError(409, 'ACTIVITY_ENDED') },
    })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: '這句來不及送出' } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    const unsent = await screen.findByRole('region', { name: '還沒送出的內容' })
    expect(within(unsent).getByText('這句來不及送出')).toBeInTheDocument()
    expect(within(unsent).getByRole('button', { name: '複製' })).toBeInTheDocument()
    expect(screen.queryByLabelText(label)).toBeNull()
  })
})

describe('a sentence on the final review survives leaving the page', () => {
  const REVISE = '哪裡不對？寫一句就好'
  const TALK = '你還想聊什麼？'
  const SAID = '我其實沒有那麼確定'
  const boxes = [
    ['what was wrong', reflecting, 'continue_reflection', '不太對', REVISE, '請蘇格拉底重寫', 'final'],
    ['talking on', talked, 'talk_after_summary', null, TALK, '送出', 'after'],
  ] as const
  /** The page as it is after a reload: nothing but the browser's storage carries over. */
  function reload(routes: Record<string, unknown>) {
    cleanup()
    return renderPage(routes)
  }

  test.each(boxes)('%s: half written, it is back in an open box, unfocused and unsent', async (_, view, __, open, label) => {
    renderPage({ 'GET /solo/attempts/attempt-1': view })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: SAID } })
    const calls = reload({ 'GET /solo/attempts/attempt-1': view })
    expect(await screen.findByLabelText(label)).toHaveValue(SAID)
    // A phone must not raise its keyboard by itself.
    expect(screen.getByLabelText(label)).not.toHaveFocus()
    expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
  })

  test.each(boxes)('%s: cut off and never stored, it is back after a reload', async (_, view, action, open, label, send) => {
    renderPage({
      'GET /solo/attempts/attempt-1': view,
      [`POST /solo/attempts/attempt-1/${action}`]: () => { throw new ApiError(0, 'Network Error') },
    })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: SAID } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    reload({ 'GET /solo/attempts/attempt-1': view })
    expect(await screen.findByLabelText(label)).toHaveValue(SAID)
    expect(screen.getByRole('button', { name: send })).toBeEnabled()
  })

  const saidIn = (view: typeof reflecting | typeof talking, over: Record<string, unknown>) =>
    ({ ...view, final_digest: 'final-digest-2', messages: [...view.messages, message('m-9', 'student', SAID, over)] })

  test.each([
    [...boxes[0], saidIn(reflecting, { final_feedback: true })],
    [...boxes[1], saidIn(talked, { after_summary: true })],
  ])('%s: cut off but stored, it does not come back, now or later', async (_, view, action, open, label, send, box, stored) => {
    let online = true
    renderPage({
      'GET /solo/attempts/attempt-1': () => { if (!online) throw new ApiError(0, 'Network Error'); return view },
      [`POST /solo/attempts/attempt-1/${action}`]: () => { online = false; throw new ApiError(0, 'Network Error') },
    })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: SAID } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    for (let time = 0; time < 2; time++) {
      reload({ 'GET /solo/attempts/attempt-1': stored })
      expect(await screen.findByRole('heading', { name: /你的思路統整|我試著整理你整個思路/ })).toBeInTheDocument()
      expect(screen.queryByDisplayValue(SAID)).toBeNull()
      await waitFor(() => expect(localStorage.getItem(soloDraftKey('attempt-1', 0, box))).toBeNull())
    }
  })

  test.each([
    [...boxes[0], saidIn(reflecting, { final_feedback: true })],
    [...boxes[1], saidIn(talked, { after_summary: true })],
  ])('%s: sent, its draft is gone', async (_, view, action, open, label, send, box, stored) => {
    renderPage({ 'GET /solo/attempts/attempt-1': view, [`POST /solo/attempts/attempt-1/${action}`]: stored })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: SAID } })
    expect(localStorage.getItem(soloDraftKey('attempt-1', 0, box))).toBe(SAID)
    fireEvent.click(screen.getByRole('button', { name: send }))
    await waitFor(() => expect(localStorage.getItem(soloDraftKey('attempt-1', 0, box))).toBeNull())
  })

  test('each box and each attempt keeps its own', async () => {
    localStorage.setItem(soloDraftKey('attempt-1', 0), '作答框的字')
    localStorage.setItem(soloDraftKey('attempt-1', 0, 'after'), '再聊的字')
    localStorage.setItem(soloDraftKey('attempt-2', 0, 'final'), '別次作答的字')
    renderPage({ 'GET /solo/attempts/attempt-1': reflecting })
    fireEvent.click(await screen.findByRole('button', { name: '不太對' }))
    expect(screen.getByLabelText(REVISE)).toHaveValue('')
    reload({ 'GET /solo/attempts/attempt-1': talking })
    expect(await screen.findByLabelText(TALK)).toHaveValue('再聊的字')
  })

  test('the last revision: back in the open form, it ends nothing until the student sends it', async () => {
    localStorage.setItem(soloDraftKey('attempt-1', 0, 'final'), SAID)
    const calls = renderPage({ 'GET /solo/attempts/attempt-1': { ...reflecting, final_revised: true } })
    expect(await screen.findByLabelText(REVISE)).toHaveValue(SAID)
    expect(screen.getByRole('button', { name: '送出並結束' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByRole('button', { name: '對，確認' })).toBeEnabled()
    expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
  })

  test('confirmed instead, the sentence begun against the summary is dropped', async () => {
    localStorage.setItem(soloDraftKey('attempt-1', 0, 'final'), SAID)
    renderPage({ 'GET /solo/attempts/attempt-1': reflecting, 'POST /solo/attempts/attempt-1/submit_reflection': talking })
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '對，確認' }))
    expect(await screen.findByText('已確認')).toBeInTheDocument()
    await waitFor(() => expect(localStorage.getItem(soloDraftKey('attempt-1', 0, 'final'))).toBeNull())
  })

  test.each(boxes)('%s: the activity ended meanwhile, so it is there to copy', async (_, view, __, ___, label, ____, box) => {
    localStorage.setItem(soloDraftKey('attempt-1', 0, box), SAID)
    renderPage({
      'GET /solo/activities/a-1': { ...activity, status: 'ended' },
      'GET /solo/attempts/attempt-1': { ...view, available_actions: [] },
    })
    expect(within(await screen.findByRole('region', { name: '還沒送出的內容' })).getByText(SAID)).toBeInTheDocument()
    expect(screen.queryByLabelText(label)).toBeNull()
  })

  test.each(boxes)('%s: refused because the teacher deleted the activity, it is there to copy', async (_, view, action, open, label, send) => {
    renderPage({
      'GET /solo/attempts/attempt-1': view,
      [`POST /solo/attempts/attempt-1/${action}`]: () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') },
    })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: SAID } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    expect(await screen.findByRole('heading', { name: '找不到這個活動' })).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '還沒送出的內容' })).getByText(SAID)).toBeInTheDocument()
  })
})

describe('on a phone, talking on follows the latest reply', () => {
  const VIEW = { top: 100, bottom: 600 }
  let scrollTop = 0
  let heights: Record<string, number> = {}
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect
  /** Where a piece of 再聊聊 is: its pieces stand on each other, 1000 down the conversation. */
  function layout(this: Element): DOMRect {
    if (this.matches('.solo-conversation')) return rect(VIEW.top, VIEW.bottom - VIEW.top)
    const section = this.closest('.solo-after')
    if (!section) return rect(0, 0)
    const pieces = [...section.children]
    const tall = (piece: Element) => piece.matches('form') ? 150 : piece.matches('.solo-unavailable') ? 120
      : heights[piece.querySelector('p')?.textContent ?? ''] ?? 60
    const upTo = (piece: Element) => pieces.slice(0, pieces.indexOf(piece)).reduce((sum, item) => sum + tall(item), 0)
    const start = VIEW.top + 1000 - scrollTop
    return this === section ? rect(start, pieces.reduce((sum, item) => sum + tall(item), 0)) : rect(start + upTo(this), tall(this))
  }
  function phone(matches: boolean) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
      matches: matches && query.includes('max-width: 767px'), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }) })
  }
  beforeEach(() => {
    scrollTop = 0
    heights = {}
    phone(true)
    jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(layout)
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', { configurable: true, get: () => scrollTop, set: () => undefined })
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value(this: Element, to: { top: number }) {
      if (this.matches('.solo-conversation')) scrollTo(to.top)
    } })
  })
  afterEach(() => {
    jest.restoreAllMocks()
    for (const name of ['scrollTo', 'scrollTop']) Reflect.deleteProperty(HTMLElement.prototype, name)
    Reflect.deleteProperty(window, 'matchMedia')
  })
  function scrollTo(top: number) {
    scrollTop = top
    fireEvent.scroll(document.querySelector('.solo-conversation')!)
  }
  const at = (element: Element) => element.getBoundingClientRect()
  const REPLY = '最讓你放不下的是哪一點？'
  const answered = (reply = REPLY) => ({ ...talked, messages: [...talked.messages,
    message('m-3', 'student', '我很難選', { after_summary: true }), message('m-4', 'tutor', reply, { after_summary: true })] })
  /** Sends one sentence; `meanwhile` happens while Socrates thinks, then `outcome` is the answer. */
  async function talk(outcome: unknown, meanwhile: () => void = () => undefined) {
    let answer: () => void = () => undefined
    renderPage({
      'GET /solo/attempts/attempt-1': talked,
      'POST /solo/attempts/attempt-1/talk_after_summary': () => new Promise(resolve => { answer = () => resolve(outcome) }),
    })
    await screen.findByLabelText('你還想聊什麼？')
    scrollTo(820)
    fireEvent.change(screen.getByLabelText('你還想聊什麼？'), { target: { value: '我很難選' } })
    fireEvent.click(screen.getByRole('button', { name: '送出' }))
    await screen.findByText('正在想你說的話…')
    meanwhile()
    await act(async () => { answer() })
  }

  test('a reply that fits is whole, with the box below it, and no keyboard comes up', async () => {
    heights = { [REPLY]: 200 }
    const focus = jest.spyOn(HTMLElement.prototype, 'focus')
    await talk(answered(), () => focus.mockClear())
    expect(at(screen.getByText(REPLY).closest('article')!).top).toBeGreaterThanOrEqual(VIEW.top)
    expect(at(screen.getByLabelText('你還想聊什麼？').closest('form')!).bottom).toBeLessThanOrEqual(VIEW.bottom)
    expect(focus).not.toHaveBeenCalled()
  })

  test('a reply longer than the screen is read from its start', async () => {
    heights = { [REPLY]: 1400 }
    await talk(answered())
    expect(at(screen.getByText(REPLY).closest('article')!).top).toBe(VIEW.top + 12)
  })

  test('重試 comes into view', async () => {
    await talk({ ...answered(), state: 'after_summary_unavailable', notice: 'tutor_unavailable', available_actions: ['retry'], messages: answered().messages.slice(0, -1) })
    expect(at(screen.getByRole('button', { name: '重試' }).closest('.solo-unavailable')!).bottom).toBeLessThanOrEqual(VIEW.bottom)
  })

  test('a student who scrolled up meanwhile is left there', async () => {
    await talk(answered(), () => scrollTo(100))
    expect(screen.getByText(REPLY)).toBeInTheDocument()
    expect(scrollTop).toBe(100)
  })

  test('nothing moves on a desktop', async () => {
    phone(false)
    heights = { [REPLY]: 1400 }
    await talk(answered())
    expect(screen.getByText(REPLY)).toBeInTheDocument()
    expect(scrollTop).toBe(820)
  })

  test('coming back to an earlier reply leaves the page at the summary', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': answered() })
    expect(await screen.findByText(REPLY)).toBeInTheDocument()
    expect(scrollTop).toBe(0)
    expect(screen.getByLabelText('你還想聊什麼？')).not.toHaveFocus()
  })

  test('a reply found after a lost connection does not move the page under a student who is typing', async () => {
    let state: 'before' | 'down' | 'after' = 'before'
    renderPage({
      'GET /solo/attempts/attempt-1': () => { if (state === 'down') throw new ApiError(0, 'Network Error'); return state === 'before' ? talked : answered() },
      'POST /solo/attempts/attempt-1/talk_after_summary': () => { state = 'down'; throw new ApiError(0, 'Network Error') },
    })
    const box = await screen.findByLabelText('你還想聊什麼？')
    fireEvent.change(box, { target: { value: '我很難選' } })
    fireEvent.click(screen.getByRole('button', { name: '送出' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    box.focus()
    fireEvent.change(box, { target: { value: '我很難選，因為' } })
    scrollTo(820)
    heights = { [REPLY]: 1400 }
    state = 'after'
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(await screen.findByText(REPLY)).toBeInTheDocument()
    expect(scrollTop).toBe(820)
  })
})

const inDialogue = {
  ...confirming, state: 'in_dialogue', candidate_summary: null, summary_digest: null, available_actions: ['send_message'],
}

/** An answer whose reply takes over a second (the page then reads it as saved, waiting for the
 * reply) and leads to `next`; `net.down` cuts every request about the attempt from then on. */
async function slowAnswer(next: Record<string, unknown>) {
  const said = message('m-9', 'student', '我想了很久')
  const net = { down: false }
  const offline = () => { throw new ApiError(0, 'Network Error') }
  let sent = false
  let reply!: (view: unknown) => void
  renderPage({
    'GET /solo/attempts/attempt-1': () => net.down ? offline() : sent ? { ...inDialogue, state: 'awaiting_tutor', messages: [...inDialogue.messages, said], available_actions: [] } : inDialogue,
    'POST /solo/attempts/attempt-1/send_message': () => { sent = true; return new Promise((resolve, reject) => { reply = value => value instanceof Error ? reject(value) : resolve(value) }) },
    'POST /solo/attempts/attempt-1/continue_reflection': offline,
    'POST /solo/attempts/attempt-1/talk_after_summary': offline,
    'POST /solo/attempts/attempt-1/confirm_viewpoint': offline,
  })
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '我想了很久' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  expect(await screen.findByText('已保存', undefined, { timeout: 3000 })).toBeInTheDocument()
  return { net, reply: async () => { await act(async () => { reply(next) }) }, cut: async () => { net.down = true; await act(async () => { reply(new ApiError(0, 'Network Error') as never) }) } }
}

describe('offline after an answer that took over a second', () => {
  test.each([
    ['the sentence on what was wrong', reflecting, '不太對', '哪裡不對？寫一句就好', '請蘇格拉底重寫'],
    ['the sentence talking on', talked, null, '你還想聊什麼？', '送出'],
  ])('%s stays in its box, and the page does not go back to waiting', async (_, next, open, label, send) => {
    const { net, reply } = await slowAnswer(next)
    await reply()
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: '這句很重要' } })
    net.down = true
    fireEvent.click(screen.getByRole('button', { name: send }))
    expect(await screen.findByRole('alert')).toHaveTextContent('連不上伺服器，請檢查網路連線後再試。')
    expect(screen.getByLabelText(label)).toHaveValue('這句很重要')
    expect(screen.queryByText('正在想你說的話…')).toBeNull()
  })

  test('繼續 says it was not done and can be pressed again', async () => {
    const { net, reply } = await slowAnswer(confirming)
    await reply()
    const go = await screen.findByRole('button', { name: '繼續' })
    net.down = true
    fireEvent.click(go)
    expect(await screen.findByRole('alert')).toHaveTextContent('連不上伺服器，請檢查網路連線後再試。')
    expect(screen.getByRole('button', { name: '繼續' })).toBeEnabled()
    expect(screen.queryByText('正在想你說的話…')).toBeNull()
  })

  test('that answer itself, cut off after it was seen saved, still counts as sent', async () => {
    const { cut } = await slowAnswer(reflecting)
    await cut()
    await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue(''))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(within(screen.getByRole('region', { name: '對話紀錄' })).getAllByText('我想了很久')).toHaveLength(1)
    expect(readSoloDraft(soloDraftKey('attempt-1', 0))).toBe('')
  })
})

describe('the teacher deletes the activity while a review sentence is being written', () => {
  const boxes = [
    ['what was wrong', 'final', reflecting, 'continue_reflection', '不太對', '哪裡不對？寫一句就好', '請蘇格拉底重寫'],
    ['talking on', 'after', talked, 'talk_after_summary', null, '你還想聊什麼？', '送出'],
  ] as const

  test.each(boxes)('%s stays on the not-found page to copy', async (_, box, view, action, open, label, send) => {
    renderPage({
      'GET /solo/attempts/attempt-1': view,
      [`POST /solo/attempts/attempt-1/${action}`]: () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') },
    })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: '這句來不及送出' } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    expect(await screen.findByRole('heading', { name: '找不到這個活動' })).toBeInTheDocument()
    const unsent = screen.getByRole('region', { name: '還沒送出的內容' })
    expect(within(unsent).getByText('這句來不及送出')).toBeInTheDocument()
    expect(within(unsent).getByRole('button', { name: '複製' })).toBeInTheDocument()
    expect(readSoloDraft(soloDraftKey('attempt-1', 0, box))).toBe('這句來不及送出')
  })

  test.each(boxes)('%s, once sent, is not shown as unsent when the activity is deleted later', async (_, box, view, action, open, label, send) => {
    const flag = box === 'final' ? { final_feedback: true } : { after_summary: true }
    const answered = { ...view, final_digest: view.final_digest && 'final-digest-2', messages: [...view.messages, message('m-3', 'student', '這句送到了', flag)] }
    let gone = false
    renderPage({
      'GET /solo/attempts/attempt-1': view,
      [`POST /solo/attempts/attempt-1/${action}`]: () => { if (gone) throw new ApiError(404, 'ACTIVITY_NOT_FOUND'); return answered },
    })
    await openBox(open)
    fireEvent.change(await screen.findByLabelText(label), { target: { value: '這句送到了' } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    await screen.findByText(box === 'final' ? '你說：「這句送到了」' : '這句送到了')
    await waitFor(() => expect(readSoloDraft(soloDraftKey('attempt-1', 0, box))).toBe(''))

    gone = true
    await openBox(open)
    expect(screen.getByLabelText(label)).toHaveValue('')
    fireEvent.change(screen.getByLabelText(label), { target: { value: '第二句' } })
    fireEvent.click(screen.getByRole('button', { name: send }))
    const unsent = await screen.findByRole('region', { name: '還沒送出的內容' })
    expect(within(unsent).getByText('第二句')).toBeInTheDocument()
    expect(within(unsent).queryByText('這句送到了')).toBeNull()
  })

  test('a sentence whose answer was lost but is in the record is not shown as unsent', async () => {
    writeSoloDraft(soloDraftKey('attempt-1', 0, 'after'), '這句送到了')
    const said = message('m-3', 'student', '這句送到了', { after_summary: true })
    renderPage({
      'GET /solo/attempts/attempt-1': { ...talking, available_actions: ['talk_after_summary'], messages: [...talking.messages, said] },
    })
    // Not put back into the box either, where it would be sent a second time.
    expect(await screen.findByLabelText('你還想聊什麼？')).toHaveValue('')
    const view = { id: 'attempt-1', scenario_index: 0, messages: [said] } as Parameters<typeof unsentSoloDraft>[0]
    expect(unsentSoloDraft(view, 'after')).toBe('')
    expect(unsentSoloDraft({ ...view, messages: [] }, 'after')).toBe('這句送到了')
    // Said again on purpose and cut off: this one has not arrived.
    soloSendId(view, '這句送到了')
    expect(unsentSoloDraft(view, 'after')).toBe('這句送到了')
  })

  test('對，確認 drops a sentence begun against that summary', async () => {
    renderPage({ 'GET /solo/attempts/attempt-1': reflecting, 'POST /solo/attempts/attempt-1/submit_reflection': talking })
    fireEvent.click(await screen.findByRole('button', { name: '不太對' }))
    fireEvent.change(screen.getByLabelText('哪裡不對？寫一句就好'), { target: { value: '算了' } })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    fireEvent.click(screen.getByRole('button', { name: '對，確認' }))
    await screen.findByRole('heading', { name: '你的思路統整' })
    await waitFor(() => expect(readSoloDraft(soloDraftKey('attempt-1', 0, 'final'))).toBe(''))
  })
})

describe('downloading one\'s own conversation', () => {
  // UTC+8，不管測試機器在哪個時區；後端只知道 UTC
  beforeEach(() => { jest.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-480) })
  afterEach(() => { jest.restoreAllMocks() })

  test('the file comes from the backend and is saved as Markdown', async () => {
    const created: Blob[] = []
    const createObjectURL = jest.fn((blob: Blob) => { created.push(blob); return 'blob:file' })
    Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() })
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    const calls = renderPage({
      'GET /solo/attempts/attempt-1': talking,
      'GET /solo/attempts/attempt-1/export?utc_offset=480': { filename: '電車難題 2026-12-19.md', markdown: '# 電車難題\n' },
    })
    fireEvent.click(await screen.findByRole('button', { name: '下載對話與統整' }))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(calls.some(call => call.key === 'GET /solo/attempts/attempt-1/export?utc_offset=480')).toBe(true)
    expect(created[0].type).toBe('text/markdown;charset=utf-8')
    const link = click.mock.instances[0] as unknown as HTMLAnchorElement
    expect(link.download).toBe('電車難題 2026-12-19.md')
    click.mockRestore()
  })

  test('a failed download says so', async () => {
    renderPage({
      'GET /solo/attempts/attempt-1': talking,
      'GET /solo/attempts/attempt-1/export?utc_offset=480': () => { throw new Error('offline') },
    })
    fireEvent.click(await screen.findByRole('button', { name: '下載對話與統整' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('下載失敗，請再試一次。')
  })
})
