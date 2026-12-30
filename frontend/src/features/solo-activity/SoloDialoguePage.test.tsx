import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import { api, ApiError, openSoloVoiceSocket } from '../../contract/classroomClient'
import { AppRoutes } from '../../app/routes'
import { AuthProvider } from '../auth/AuthContext'
import { applyLocale } from '../../i18n'
import { AccountLocaleContext } from '../../shared/useLocalizedResource'
import { readableText } from '../auth/testText'
import { mockApi, signedIn, Where } from '../../testing/pageHarness'
import { LanguageSwitcher, languageServer, switchLanguage } from '../../testing/languageSwitch'
import { readSoloDraft, soloDraftKey } from './soloDraft'
import { clearSpeechCooldown } from './useSoloSpeechInput'
import { PublicConfigProvider } from '../../shared/publicConfig'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), openSoloVoiceSocket: jest.fn() }
})
jest.mock('../../app/legacyRoutes', () => ({
  LegacyClassroomRoute: () => null,
  LegacyTeacherCourseRoute: () => null,
  LegacyTeacherRoute: () => null,
}))

const activity = {
  activity_id: 'a-1', title: '第三週倫理討論', course_id: 'c-1', course_name: '哲學導論',
  status: 'open', ends_at: 1_782_317_940,
  attempt: { id: 'attempt-1', state: 'answering', scenario_index: 0 },
}
const scenario = '一輛失控的電車正駛向五名工人。\n你可以拉下拉桿，讓電車轉向另一條軌道。'
const firstScenario = {
  index: 0, id: 's1', text: scenario, answer: null, status: 'in_progress', confirmed_summary: null,
}
const attempt = {
  id: 'attempt-1', activity_id: 'a-1', activity_title: '第三週倫理討論',
  course_id: 'c-1', course_name: '哲學導論', display_name: '小華', state: 'answering',
  scenario_index: 0, scenarios: [firstScenario],
  messages: [], candidate_summary: null, summary_digest: null, principle_hint: null,
  revising: false, rejected_summary: null, voice_available: true,
  notice: null, available_actions: ['send_message'],
}

type FakeRecognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  onerror: ((event: { error: string }) => void) | null
  starts: number
  stops: number
  start(): void
  stop(): void
}

let recognitionInstances: FakeRecognition[] = []

function enableSpeechRecognition() {
  class Recognition implements FakeRecognition {
    lang = ''
    continuous = false
    interimResults = false
    onresult: FakeRecognition['onresult'] = null
    onend: FakeRecognition['onend'] = null
    onerror: FakeRecognition['onerror'] = null
    constructor() { recognitionInstances.push(this) }
    starts = 0
    stops = 0
    start() { this.starts += 1 }
    stop() { this.stops += 1; this.onend?.() }
  }
  Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: Recognition })
}

function deliverTranscript(recognition: FakeRecognition, transcript: string) {
  recognition.onresult?.({ resultIndex: 0, results: [[{ transcript }]] })
}

function renderPage(routes: Record<string, unknown>, locale = 'zh-Hant') {
  mockApi({ 'GET /auth/me': { ...signedIn, locale }, ...routes })
  return render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /><Where /></AuthProvider>
  </MemoryRouter>)
}

function renderPageWithCalls(routes: Record<string, unknown>) {
  const calls = mockApi({ 'GET /auth/me': signedIn, ...routes })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /><Where /></AuthProvider>
  </MemoryRouter>)
  return calls
}

beforeEach(async () => {
  jest.useRealTimers()
  localStorage.clear()
  sessionStorage.clear()
  recognitionInstances = []
  clearSpeechCooldown()
  Reflect.deleteProperty(window, 'SpeechRecognition')
  Reflect.deleteProperty(window, 'webkitSpeechRecognition')
  await applyLocale('zh-Hant')
})

test('dialogue shows scenario verbatim and the fixed opening', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })

  const renderedScenario = await screen.findByText((_, node) => node?.textContent === scenario)
  expect(renderedScenario.textContent).toBe(scenario)
  expect(screen.getByText(/小華，先讀一讀黑板上的情境/)).toBeInTheDocument()
})

test('a line between the scenario and the conversation lets the student resize the columns', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })

  const divider = await screen.findByRole('separator', { name: '調整情境欄寬度' })
  expect(divider.previousElementSibling).toHaveClass('solo-question')
  expect(divider.nextElementSibling).toHaveClass('solo-conversation')
})

test('fb023: brought back to an unfinished dialogue from the picker, the page says so', async () => {
  mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': attempt })
  render(<MemoryRouter initialEntries={[{ pathname: '/learn/activities/a-1/dialogue', state: { resumed: true } }]}>
    <AuthProvider><AppRoutes /><Where /></AuthProvider>
  </MemoryRouter>)
  expect(await screen.findByText('這題還有一段未完成的練習，已帶你回到那一段。完成後可以再開一段。')).toHaveAttribute('role', 'status')
})

function ResumedState() {
  const state = useLocation().state as { resumed?: boolean } | null
  return <output data-testid="resumed-state">{String(state?.resumed ?? null)}</output>
}

function renderResumed(routes: Record<string, unknown> = {}) {
  const calls = mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': attempt, ...routes })
  render(<MemoryRouter initialEntries={[{ pathname: '/learn/activities/a-1/dialogue', state: { resumed: true } }]}>
    <AuthProvider><AppRoutes /><ResumedState /></AuthProvider>
  </MemoryRouter>)
  return calls
}

test('fb023: the resumed notice sits right above the answer box, below the conversation', async () => {
  renderResumed()
  const notice = await screen.findByText(/已帶你回到那一段/)
  const opening = screen.getByText(/小華，先讀一讀黑板上的情境/)
  const box = screen.getByLabelText('你的回答')
  expect(opening.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(notice.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  // The feedback button floats above it, as it does above the answer box (features/feedback/placement.ts).
  expect(notice).toHaveAttribute('data-feedback-avoid')
})

test('fb023: the resumed notice goes away once the first message is sent, and stays away', async () => {
  renderResumed({ 'POST /solo/attempts/attempt-1/send_message': { ...attempt, state: 'awaiting_tutor', available_actions: [] } })
  await screen.findByText(/已帶你回到那一段/)

  fireEvent.change(screen.getByLabelText('你的回答'), { target: { value: '主動介入和不介入不一樣。' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送出回答' })) })

  expect(screen.queryByText(/已帶你回到那一段/)).toBeNull()
  // The history entry no longer says resumed, so a reload does not bring the notice back.
  expect(screen.getByTestId('resumed-state')).toHaveTextContent('null')
})

test('fb023: stepping back to an entry that still says resumed does not bring the notice back', async () => {
  // A page read in 查一查 adds an entry over this one, with the same state (useBackCloses).
  mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': attempt, 'POST /solo/attempts/attempt-1/send_message': { ...attempt, state: 'awaiting_tutor', available_actions: [] } })
  const entry = { pathname: '/learn/activities/a-1/dialogue', state: { resumed: true } }
  let back = () => undefined as void
  function Back() {
    const navigate = useNavigate()
    back = () => navigate(-1)
    return null
  }
  render(<MemoryRouter initialEntries={[entry, entry]} initialIndex={1}>
    <AuthProvider><AppRoutes /><ResumedState /><Back /></AuthProvider>
  </MemoryRouter>)
  await screen.findByText(/已帶你回到那一段/)
  fireEvent.change(screen.getByLabelText('你的回答'), { target: { value: '主動介入和不介入不一樣。' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送出回答' })) })
  await act(async () => back())
  expect(screen.queryByText(/已帶你回到那一段/)).toBeNull()
  expect(screen.getByTestId('resumed-state')).toHaveTextContent('null')
})

test('opened the usual way, the page has no resumed notice', async () => {
  renderPage({ 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': attempt })
  await screen.findByText(/小華，先讀一讀黑板上的情境/)
  expect(screen.queryByText(/已帶你回到那一段/)).toBeNull()
})

test('every Socrates message carries the avatar, like the opening', async () => {
  const { container } = renderPage({
    'GET /solo/activities/a-1': { ...activity, attempt: { ...activity.attempt, state: 'in_dialogue' } },
    'GET /solo/attempts/attempt-1': {
      ...attempt,
      state: 'in_dialogue',
      scenarios: [{ ...firstScenario, answer: '不能主動害人' }],
      messages: [
        { id: 'm-1', scenario_index: 0, role: 'student', text: '不能主動害人', created_at: 1 },
        { id: 'm-2', scenario_index: 0, role: 'tutor', text: '「主動」指的是什麼？', created_at: 2 },
      ],
      available_actions: ['send_message'],
    },
  })

  await screen.findByText('「主動」指的是什麼？')
  const tutorMessages = Array.from(container.querySelectorAll('.solo-message--tutor'))
  expect(tutorMessages).toHaveLength(2)
  for (const message of tutorMessages) {
    expect(message.querySelector('.solo-message__avatar')).not.toBeNull()
  }
})

test('hypothetical move shows the scenario tag', async () => {
  renderPage({
    'GET /solo/activities/a-1': { ...activity, attempt: { ...activity.attempt, state: 'in_dialogue' } },
    'GET /solo/attempts/attempt-1': {
      ...dialogueAttempt,
      messages: [
        ...dialogueAttempt.messages,
        {
          id: 'm-hypothetical', scenario_index: 0, role: 'tutor',
          text: '延伸情境：如果另一條軌道上的人也已經身處危險呢？', created_at: 3,
          move: 'hypothetical', revise_hint: null,
        },
      ],
    },
  })

  const reply = await screen.findByText('延伸情境：如果另一條軌道上的人也已經身處危險呢？')
  expect(reply.closest('article')).toHaveTextContent('換個情境想想 · 不改變原題')
})

test('the first answer is written in the same composer, in the student’s own words', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })

  const input = await screen.findByLabelText('你的回答')
  expect(input).toBeEnabled()
  expect(screen.getByPlaceholderText('用你自己的話說說，你會怎麼做、為什麼…')).toBe(input)
  // 第一次回答時輸入框下面也沒有常駐小字
  expect(document.querySelector('.solo-composer__hint')).toBeNull()
  expect(screen.queryByRole('button', { name: /拉下拉桿|不拉/ })).toBeNull()
  expect(screen.queryByRole('group', { name: '我的立場' })).toBeNull()
})

test('composer uses the A1 copy', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  expect(await screen.findByPlaceholderText('說說你的理由，或者你在猶豫什麼…')).toBeEnabled()
  // 輸入框下面沒有常駐小字，頁首也只有標題那一列
  expect(document.querySelector('.solo-composer__hint')).toBeNull()
  expect(screen.queryByText('和蘇格拉底談談你的想法')).toBeNull()
  expect(screen.getByRole('button', { name: '送出回答' })).toBeInTheDocument()
})

test('voice button is hidden when Web Speech is unsupported', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  await screen.findByLabelText('回答蘇格拉底')
  expect(screen.queryByRole('button', { name: '用說的' })).toBeNull()
})

test('voice transcript fills the composer without sending', async () => {
  enableSpeechRecognition()
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '用說的' }))
  expect(recognitionInstances).toHaveLength(1)
  expect(recognitionInstances[0].lang).toBe('zh-TW')
  act(() => deliverTranscript(recognitionInstances[0], '這是我說的理由。'))

  expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('這是我說的理由。')
  expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
})

test('voice transcript fills the first answer without submitting', async () => {
  enableSpeechRecognition()
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '用說的' }))
  act(() => deliverTranscript(recognitionInstances[0], '我不想主動介入。'))

  expect(screen.getByLabelText('你的回答')).toHaveValue('我不想主動介入。')
  expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
})

test.each([
  ['zh-Hant', '用說的', 'zh-TW'],
  ['zh-Hans', '用说的', 'zh-CN'],
  ['en', 'Use voice', 'en-US'],
  ['es', 'Usar la voz', 'es-ES'],
] as const)('voice uses the %s interface language', async (locale, voiceLabel, expectedLanguage) => {
  enableSpeechRecognition()
  await applyLocale(locale)
  const localized = {
    ...dialogueAttempt,
    activity_title: 'Debate de ética', course_name: 'Filosofía', display_name: 'Ana',
    scenarios: [{ ...dialogueAttempt.scenarios[0], text: 'Un tranvía se acerca a cinco personas.' }],
    messages: [],
  }
  renderPage({
    'GET /solo/activities/a-1': { ...activity, title: 'Debate de ética', course_name: 'Filosofía' },
    'GET /solo/attempts/attempt-1': localized,
  }, locale)

  fireEvent.click(await screen.findByRole('button', { name: voiceLabel }))
  expect(recognitionInstances[0].lang).toBe(expectedLanguage)
})

describe('when dictation stops without text it says why (PR-19)', () => {
  async function pressMic() {
    enableSpeechRecognition()
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
    })
    fireEvent.click(await screen.findByRole('button', { name: '用說的' }))
    return recognitionInstances[0]
  }

  test('a browser without a speech service (Helium) is told to use Chrome or Edge', async () => {
    const recognition = await pressMic()
    act(() => recognition.onerror?.({ error: 'network' }))
    expect(screen.getByText((_, el) => el?.classList.contains('solo-composer__voice-note') ?? false)).toHaveTextContent('這個瀏覽器連不到語音辨識服務')
    expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
  })

  test('a blocked microphone says where to allow it', async () => {
    const recognition = await pressMic()
    act(() => recognition.onerror?.({ error: 'not-allowed' }))
    expect(screen.getByText((_, el) => el?.classList.contains('solo-composer__voice-note') ?? false)).toHaveTextContent('麥克風沒有被允許')
  })

  test('ending with nothing heard says so, and the note clears on the next press', async () => {
    const recognition = await pressMic()
    act(() => recognition.onend?.())
    expect(screen.getByText((_, el) => el?.classList.contains('solo-composer__voice-note') ?? false)).toHaveTextContent('沒有聽到聲音')
    fireEvent.click(screen.getByRole('button', { name: '用說的' }))
    expect(document.querySelector('.solo-composer__voice-note')).toBeNull()
  })

  test('a transcript leaves no note', async () => {
    const recognition = await pressMic()
    act(() => deliverTranscript(recognition, '我覺得要看情況。'))
    act(() => recognition.onend?.())
    expect(document.querySelector('.solo-composer__voice-note')).toBeNull()
  })
})

test('voice button shows recording state, stops on a second press, and disables while waiting', async () => {
  enableSpeechRecognition()
  const page = renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  fireEvent.click(await screen.findByRole('button', { name: '用說的' }))
  const stop = screen.getByRole('button', { name: '停止錄音' })
  expect(stop).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(stop)
  expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
  page.unmount()

  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': savedTurn,
  })
  expect(await screen.findByRole('button', { name: '用說的' })).toBeDisabled()
})

test('the answer composer and the reply composer share the upward arrow', async () => {
  const first = renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })
  const answerSend = await screen.findByRole('button', { name: '送出回答' })
  expect(answerSend.querySelector('path')).toHaveAttribute('d', 'M12 19V5M6 11l6-6 6 6')
  first.unmount()

  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })
  const replySend = await screen.findByRole('button', { name: '送出回答' })
  expect(replySend.querySelector('path')).toHaveAttribute('d', 'M12 19V5M6 11l6-6 6 6')
})

test('the first answer posts send_message with the text and the scenario it answers', async () => {
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
    'POST /solo/attempts/attempt-1/send_message': { ...attempt, state: 'awaiting_tutor', available_actions: [] },
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.change(await screen.findByLabelText('你的回答'), { target: { value: '主動介入和不介入不一樣。' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送出回答' })) })

  expect(calls.filter(call => call.key.startsWith('POST'))).toEqual([
    { key: 'POST /solo/attempts/attempt-1/send_message', body: { text: '主動介入和不介入不一樣。', scenario_text: scenario, send_id: expect.any(String) } },
  ])
})

test('first answer draft survives reload', async () => {
  const page = renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })
  fireEvent.change(await screen.findByLabelText('你的回答'), { target: { value: '這是還沒送出的第一個回答草稿。' } })
  page.unmount()

  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })

  expect(await screen.findByLabelText('你的回答')).toHaveValue('這是還沒送出的第一個回答草稿。')
})

test('controls follow available_actions', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...attempt, available_actions: [] },
  })

  expect(await screen.findByText(/小華，先讀一讀黑板上的情境/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '送出回答' })).toBeNull()
  expect(screen.queryByLabelText('你的回答')).toBeNull()
})

test('no attempt redirects to the activity page', async () => {
  renderPage({ 'GET /solo/activities/a-1': { ...activity, attempt: null } })

  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/learn\/activities\/a-1$/))
})

test('unknown activity shows not found with a way home', async () => {
  renderPage({ 'GET /solo/activities/a-1': () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') } })

  expect(await screen.findByRole('heading', { name: '找不到這個活動' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到首頁' })).toHaveAttribute('href', '/')
})

test('activity that fails to load shows the error instead of loading forever', async () => {
  renderPage({ 'GET /solo/activities/a-1': () => { throw new ApiError(429, 'RATE_LIMITED') } })

  expect(await screen.findByRole('heading', { name: '操作太頻繁，請稍候再試。' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到首頁' })).toHaveAttribute('href', '/')
})

// P9：老師把學生移出課程後，這段對話已被刪除；學生被帶回首頁
test('an attempt that is gone sends the student home', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => { throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND') },
  })

  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/))
  expect(await screen.findByText('這段對話已經不能使用，可能是老師刪除了課程或活動。')).toBeInTheDocument()
})

test('an action on an attempt removed meanwhile sends the student home', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND') },
  })
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '還想再說一句' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/))
  expect(await screen.findByText('這段對話已經不能使用，可能是老師刪除了課程或活動。')).toBeInTheDocument()
})

test('voice stopped because the dialogue is gone sends the student home with the reason', async () => {
  const socket = { readyState: 1, send: jest.fn(), close: jest.fn(), onmessage: null as ((event: MessageEvent) => void) | null }
  jest.mocked(openSoloVoiceSocket).mockReturnValue(socket as unknown as WebSocket)
  const node = () => ({ connect: () => undefined, fftSize: 2048, getFloatTimeDomainData: () => undefined })
  Object.assign(window, { AudioContext: class {
    sampleRate = 48000
    currentTime = 0
    destination = {}
    resume() { return Promise.resolve() }
    close() { return Promise.resolve() }
    createMediaStreamSource() { return node() }
    createAnalyser() { return node() }
    createScriptProcessor() { return node() }
  } })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => undefined }] }) } })
  let gone = false
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => { if (gone) throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND'); return dialogueAttempt },
  })
  const [start] = await screen.findAllByRole('button', { name: '開始語音模式' })
  await act(async () => { fireEvent.click(start) })
  await waitFor(() => expect(socket.onmessage).toBeInstanceOf(Function))
  gone = true
  await act(async () => { socket.onmessage?.({ data: JSON.stringify({ type: 'to_typing', reason: 'unavailable', text: '' }) } as MessageEvent) })
  expect(await screen.findByText('這段對話已經不能使用，可能是老師刪除了課程或活動。')).toBeInTheDocument()
  expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/)
})

test('another not-found on an action stays on the page with an error', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(404, 'COURSE_NOT_FOUND') },
  })
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '還想再說一句' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.getByTestId('where')).toHaveTextContent('/learn/activities/a-1/dialogue')
})

test.each([
  ['LOGIN_REQUIRED', '請先登入。'],
  ['RATE_LIMITED', '操作太頻繁，請稍候再試。'],
])('solo page shows common errors for non-solo codes: %s', async (code, expectedMessage) => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => { throw new ApiError(400, code) },
  })

  expect(await screen.findByText(expectedMessage)).toBeInTheDocument()
})

test.each([
  ['en', 'Scenario 1'],
  ['es', 'Escenario 1'],
] as const)('%s locale renders without Chinese', async (locale, heading) => {
  await applyLocale(locale)
  const englishActivity = { ...activity, title: 'Ethics discussion', course_name: 'Philosophy' }
  const englishAttempt = {
    ...attempt, activity_title: 'Ethics discussion', course_name: 'Philosophy', display_name: 'Ana',
    scenarios: [{ ...firstScenario, text: 'A runaway trolley approaches five people.' }],
  }
  renderPage({
    'GET /solo/activities/a-1': englishActivity,
    'GET /solo/attempts/attempt-1': englishAttempt,
  }, locale)

  expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument()
  expect(readableText(document.body)).not.toMatch(/[\u3400-\u9fff\u3000-\u303f\u30fb\uff00-\uffef]/)
})

const dialogueAttempt = {
  ...attempt,
  state: 'in_dialogue',
  scenarios: [{ ...firstScenario, answer: '主動介入和不介入不一樣。' }],
  messages: [
    { id: 'm-1', scenario_index: 0, role: 'student', text: '主動介入和不介入不一樣。', created_at: 1 },
    { id: 'm-2', scenario_index: 0, role: 'tutor', text: '站在旁邊不行動，也是一種選擇嗎？', created_at: 2 },
  ],
  available_actions: ['send_message'],
}

test('sending shows the A1w waiting state until the reply', async () => {
  let finish: (value: unknown) => void = () => undefined
  const pending = new Promise(resolve => { finish = resolve })
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => pending,
  })

  const input = await screen.findByLabelText('回答蘇格拉底')
  fireEvent.change(input, { target: { value: '我覺得沒有行動也算一種選擇。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  expect(screen.getByLabelText('回答蘇格拉底')).toBeDisabled()
  const timeline = screen.getByRole('region', { name: '對話紀錄' })
  const pendingBubble = within(timeline).getByText('我覺得沒有行動也算一種選擇。').closest('article')
  expect(within(pendingBubble as HTMLElement).queryByText('已保存')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('正在想你說的話…')
  expect(screen.getByPlaceholderText('蘇格拉底回覆後，就可以接著寫')).toBeDisabled()

  await act(async () => {
    finish({
      ...dialogueAttempt,
      messages: [
        ...dialogueAttempt.messages,
        { id: 'm-3', scenario_index: 0, role: 'student', text: '我覺得沒有行動也算一種選擇。', created_at: 3 },
        { id: 'm-4', scenario_index: 0, role: 'tutor', text: '那責任來自哪裡？', created_at: 4 },
      ],
    })
    await pending
  })
  expect(await screen.findByText('那責任來自哪裡？')).toBeInTheDocument()
})

test('the first answer shows the waiting state until the reply', async () => {
  let finish: (value: unknown) => void = () => undefined
  const pending = new Promise(resolve => { finish = resolve })
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
    'POST /solo/attempts/attempt-1/send_message': () => pending,
  })

  fireEvent.change(await screen.findByLabelText('你的回答'), { target: { value: '我不想主動改變事情。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  const timeline = screen.getByRole('region', { name: '對話紀錄' })
  const pendingBubble = within(timeline).getByText('我不想主動改變事情。').closest('article')
  expect(within(pendingBubble as HTMLElement).getByText('我・第一個回答')).toBeInTheDocument()
  expect(within(pendingBubble as HTMLElement).queryByText('已保存')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('正在想你說的話…')

  await act(async () => {
    finish({
      ...dialogueAttempt,
      scenarios: [{ ...firstScenario, answer: '我不想主動改變事情。' }],
      messages: [
        { id: 'm-1', scenario_index: 0, role: 'student', text: '我不想主動改變事情。', created_at: 1 },
        { id: 'm-2', scenario_index: 0, role: 'tutor', text: '不改變也是一種選擇嗎？', created_at: 2 },
      ],
    })
    await pending
  })

  expect(await screen.findByText('不改變也是一種選擇嗎？')).toBeInTheDocument()
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('region', { name: '我的回答' })).toHaveTextContent('我不想主動改變事情。')
})

test('new timeline content scrolls to the latest message', async () => {
  const scrollTo = jest.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
  })

  const input = await screen.findByLabelText('回答蘇格拉底')
  scrollTo.mockClear()
  fireEvent.change(input, { target: { value: '請看這則新訊息。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  // Instant: a smooth scroll can be dropped while the layout is still changing.
  expect(scrollTo).toHaveBeenCalledWith({ top: expect.any(Number), behavior: 'auto' })
})

test('timeline stays on the latest message when its size changes', async () => {
  const scrollTo = jest.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
  const callbacks: Array<() => void> = []
  const original = (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    constructor(callback: () => void) { callbacks.push(callback) }
    observe() {}
    disconnect() {}
  }
  try {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
    })
    await screen.findByLabelText('回答蘇格拉底')
    expect(callbacks.length).toBeGreaterThan(0)
    scrollTo.mockClear()
    // The composer grew (waiting hint), so the timeline got shorter.
    act(() => callbacks.forEach(callback => callback()))
    expect(scrollTo).toHaveBeenCalledWith({ top: expect.any(Number), behavior: 'auto' })
  } finally {
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = original
  }
})

test('composer draft survives reload', async () => {
  const page = renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '這是還沒送出的回答草稿。' } })
  page.unmount()

  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  expect(await screen.findByLabelText('回答蘇格拉底')).toHaveValue('這是還沒送出的回答草稿。')
})

test('composer draft cleared after successful send', async () => {
  const sentView = {
    ...dialogueAttempt,
    messages: [
      ...dialogueAttempt.messages,
      { id: 'm-3', scenario_index: 0, role: 'student', text: '這則回答已送達。', created_at: 3 },
      { id: 'm-4', scenario_index: 0, role: 'tutor', text: '我收到了。', created_at: 4 },
    ],
  }
  const page = renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': sentView,
  })
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '這則回答已送達。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  expect(await screen.findByText('我收到了。')).toBeInTheDocument()
  page.unmount()

  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  expect(await screen.findByLabelText('回答蘇格拉底')).toHaveValue('')
})

test('timeline does not force scroll while the student reads older messages', async () => {
  const scrollTo = jest.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  Object.defineProperties(timeline, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 300 },
    scrollTop: { configurable: true, value: 100, writable: true },
  })
  fireEvent.scroll(timeline)
  scrollTo.mockClear()
  fireEvent.change(screen.getByLabelText('回答蘇格拉底'), { target: { value: '我還在看前面的內容。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  expect(scrollTo).not.toHaveBeenCalled()
})

/** A phone-width screen: the dialogue CSS switches to one column under 768px. */
function onPhone() {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener() {}, removeEventListener() {} }),
  })
}

describe('on a phone', () => {
  afterEach(() => { Reflect.deleteProperty(window, 'matchMedia') })

  test('the whole conversation scrolls to the latest message, not only the timeline', async () => {
    onPhone()
    const scrolled: Element[] = []
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value(this: Element) { scrolled.push(this) },
    })
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
    })

    const input = await screen.findByLabelText('回答蘇格拉底')
    scrolled.length = 0
    fireEvent.change(input, { target: { value: '請看這則新訊息。' } })
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

    // A1m: the board, the messages and the composer share one scrolling page under the header.
    const conversation = document.querySelector('.solo-conversation')
    expect(scrolled.length).toBeGreaterThan(0)
    expect(scrolled.every(element => element === conversation)).toBe(true)
  })

  test('reading older messages stops the conversation from jumping to the latest', async () => {
    onPhone()
    const scrollTo = jest.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
    })

    await screen.findByLabelText('回答蘇格拉底')
    const conversation = document.querySelector('.solo-conversation')!
    Object.defineProperties(conversation, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
      scrollTop: { configurable: true, value: 100, writable: true },
    })
    fireEvent.scroll(conversation)
    scrollTo.mockClear()
    fireEvent.change(screen.getByLabelText('回答蘇格拉底'), { target: { value: '我還在看前面的內容。' } })
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

    expect(scrollTo).not.toHaveBeenCalled()
  })
})

test('the scenario board is open until the first answer, then folds and opens on request', async () => {
  // A0m／A1m: on a phone the board starts open for the first answer, then folds to its title so
  // the conversation has the room; the student can open it again. Desktop ignores the fold.
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })
  const open = await screen.findByRole('button', { name: '收起情境' })
  expect(open).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByText((_, node) => node?.textContent === scenario && node.tagName === 'P'))
    .not.toHaveClass('solo-question__scenario--folded')
})

test('after the first answer the scenario board is folded, and a tap opens it', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })
  const toggle = await screen.findByRole('button', { name: '展開情境' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const text = screen.getByText((_, node) => node?.textContent === scenario && node.tagName === 'P')
  expect(text).toHaveClass('solo-question__scenario--folded')
  expect(toggle).toHaveAttribute('aria-controls', text.id)

  fireEvent.click(toggle)
  expect(screen.getByRole('button', { name: '收起情境' })).toHaveAttribute('aria-expanded', 'true')
  expect(text).not.toHaveClass('solo-question__scenario--folded')
})

test.each([
  ['429', new ApiError(429, 'RATE_LIMITED'), '操作太頻繁，請稍候再試。'],
  ['409', new ApiError(409, 'SOLO_MESSAGE_LIMIT'), '這個情境的訊息已達上限。'],
  ['network error', new ApiError(0, 'Network Error'), '連不上伺服器，請檢查網路連線後再試。'],
])('failed send keeps the text in the composer: %s', async (_case, error, expectedMessage) => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw error },
  })

  const input = await screen.findByLabelText('回答蘇格拉底')
  fireEvent.change(input, { target: { value: '這段話不可以不見。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  expect(await screen.findByRole('alert')).toHaveTextContent(expectedMessage)
  expect(input).toHaveValue('這段話不可以不見。')
})

const savedTurn = {
  ...dialogueAttempt,
  state: 'awaiting_tutor',
  messages: [
    ...dialogueAttempt.messages,
    { id: 'm-3', scenario_index: 0, role: 'student', text: '我覺得沒有行動也算一種選擇。', created_at: 3 },
  ],
  available_actions: [],
}

test('a draft survives refresh during voice exit and waits for the tutor before sending', async () => {
  jest.useFakeTimers()
  sessionStorage.setItem('solo:voice-exit:attempt-1', String(Date.now() + 6000))
  let waiting = false
  const send = jest.fn(() => dialogueAttempt)
  const routes = {
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => waiting ? savedTurn : dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': send,
  }
  const page = renderPage(routes)
  await act(async () => { await Promise.resolve() })
  const edit = screen.getByLabelText('回答蘇格拉底')
  fireEvent.change(edit, { target: { value: '想補充的話' } })
  fireEvent.keyDown(edit, { key: 'Enter' })
  expect(send).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: '送出回答' })).toBeDisabled()
  page.unmount()

  waiting = true
  renderPage(routes)
  await act(async () => { await Promise.resolve() })
  expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('想補充的話')
  await act(async () => { jest.advanceTimersByTime(6500) })
  expect(screen.queryByRole('button', { name: '送出回答' })).toBeNull()
  fireEvent.keyDown(screen.getByLabelText('回答蘇格拉底'), { key: 'Enter' })
  expect(send).not.toHaveBeenCalled()
  waiting = false
  await act(async () => { jest.advanceTimersByTime(3000) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送出回答' })) })
  expect(send).toHaveBeenCalledTimes(1)
})

test('only the message waiting for a reply is marked saved', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': savedTurn,
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getAllByText('已保存')).toHaveLength(1)
  const latest = within(timeline).getByText('我覺得沒有行動也算一種選擇。').closest('article') as HTMLElement
  expect(within(latest).getByText('已保存')).toBeInTheDocument()
})

test('after the reply no message is marked saved', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  await within(timeline).findByText('站在旁邊不行動，也是一種選擇嗎？')
  expect(within(timeline).queryByText('已保存')).toBeNull()
})

test('a send is marked saved once the server has it, before the reply', async () => {
  jest.useFakeTimers()
  let reads = 0
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => { reads += 1; return reads === 1 ? dialogueAttempt : savedTurn },
    'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
  })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  fireEvent.change(screen.getByLabelText('回答蘇格拉底'), { target: { value: '我覺得沒有行動也算一種選擇。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  expect(screen.getByText('訊息正在送出，請稍候。')).toBeInTheDocument()

  // The student's message is committed before the provider is called, so a read shows it.
  await act(async () => { jest.advanceTimersByTime(1000); await Promise.resolve(); await Promise.resolve() })
  expect(reads).toBe(2)
  const timeline = screen.getByRole('region', { name: '對話紀錄' })
  const latest = within(timeline).getByText('我覺得沒有行動也算一種選擇。').closest('article') as HTMLElement
  expect(within(latest).getByText('已保存')).toBeInTheDocument()
  // No note under the box: the locked box and Socrates thinking in the conversation say it is waiting.
  expect(document.querySelector('.solo-composer__hint')).toBeNull()
  expect(screen.getByPlaceholderText('蘇格拉底回覆後，就可以接著寫')).toBeDisabled()
  expect(screen.getByRole('status')).toHaveTextContent('正在想你說的話…')
})

test('leaving the page while a send is open stops the saved check', async () => {
  jest.useFakeTimers()
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
  })
  const { unmount } = render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)
  await act(async () => { await Promise.resolve(); await Promise.resolve() })

  fireEvent.change(screen.getByLabelText('回答蘇格拉底'), { target: { value: '我先離開一下。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  unmount()

  await act(async () => { jest.advanceTimersByTime(1000); await Promise.resolve() })
  expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(1)
})

test('awaiting state polls until it changes', async () => {
  jest.useFakeTimers()
  let reads = 0
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => {
      reads += 1
      return reads === 1
        ? { ...dialogueAttempt, state: 'awaiting_tutor', available_actions: [] }
        : dialogueAttempt
    },
  })

  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(reads).toBe(1)
  await act(async () => { jest.advanceTimersByTime(3000); await Promise.resolve(); await Promise.resolve() })
  expect(reads).toBe(2)
  expect(screen.getByLabelText('回答蘇格拉底')).toBeEnabled()
})

test('a removal noticed while polling for the reply sends the student home', async () => {
  jest.useFakeTimers()
  let reads = 0
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => {
      reads += 1
      if (reads === 1) return { ...dialogueAttempt, state: 'awaiting_tutor', available_actions: [] }
      throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND')
    },
  })

  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(screen.getByTestId('where')).toHaveTextContent('/learn/activities/a-1/dialogue')
  await act(async () => { jest.advanceTimersByTime(3000); await Promise.resolve(); await Promise.resolve() })
  expect(reads).toBe(2)
  expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/)
})

test('tutor unavailable shows the notice and retry inside the conversation (X2)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...savedTurn, state: 'tutor_unavailable', notice: 'tutor_unavailable', available_actions: ['retry'],
    },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  const notice = within(timeline).getByText('蘇格拉底暫時無法回應').closest('[role="status"]') as HTMLElement
  expect(notice).toHaveTextContent('你的訊息已經保存，不會不見。可以等一下再按重試，或先離開，回來時對話會停在這裡。')
  expect(within(notice).getByRole('button', { name: '重試' })).toBeEnabled()
  const latest = within(timeline).getByText('我覺得沒有行動也算一種選擇。').closest('article') as HTMLElement
  expect(within(latest).getByText('已保存')).toBeInTheDocument()
  // The composer is a dashed placeholder until Socrates answers.
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
  expect(screen.getByText('等蘇格拉底回應後，就可以繼續回答')).toBeInTheDocument()
})

test('a reply that never came offers retry in the conversation instead of thinking', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...savedTurn, available_actions: ['retry'] },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByRole('button', { name: '重試' })).toBeEnabled()
  expect(within(timeline).queryByText('正在想你說的話…')).toBeNull()
})

test('a teacher without AI shows its own title in the X2 notice', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...savedTurn, state: 'tutor_unavailable', notice: 'owner_provider_missing', available_actions: ['retry'],
    },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByText('老師尚未設定 AI 連線')).toBeInTheDocument()
  expect(within(timeline).getByRole('button', { name: '重試' })).toBeEnabled()
})

test('retry shows the waiting state', async () => {
  let finish: (value: unknown) => void = () => undefined
  const pending = new Promise(resolve => { finish = resolve })
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...dialogueAttempt, state: 'tutor_unavailable', notice: 'tutor_unavailable', available_actions: ['retry'],
    },
    'POST /solo/attempts/attempt-1/retry': () => pending,
  })

  expect(await screen.findByText('蘇格拉底暫時無法回應')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重試' }))
  // Retrying: the notice gives way to Socrates thinking again.
  expect(screen.queryByText('蘇格拉底暫時無法回應')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('正在想你說的話…')
  await act(async () => { finish(dialogueAttempt); await pending })
})

test('stale action refreshes the view', async () => {
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(409, 'SOLO_ACTION_UNAVAILABLE') },
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '這是剛剛的狀態。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  expect(await screen.findByText('狀態已更新')).toHaveAttribute('role', 'status')
  await waitFor(() => expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(2))
})

// C7: once the activity ends nobody may answer; the page keeps the record and says why.
test('a send refused because the activity ended turns the page read-only', async () => {
  let ended = false
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': () => ended ? { ...activity, status: 'ended' } : activity,
    'GET /solo/attempts/attempt-1': () => ended ? { ...dialogueAttempt, available_actions: [] } : dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { ended = true; throw new ApiError(409, 'ACTIVITY_ENDED') },
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '時間到了還想說。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  expect(await screen.findByText('這個活動已經結束，不能再回答。你寫過的內容都還在，可以回頭看。')).toHaveAttribute('role', 'status')
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
  expect(screen.queryByRole('button', { name: '送出回答' })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  // The record stays, and what the student had typed is still in the draft.
  expect(screen.getByText('站在旁邊不行動，也是一種選擇嗎？')).toBeInTheDocument()
  expect(readSoloDraft(soloDraftKey('attempt-1', 0))).toBe('時間到了還想說。')
  // B2: and it is on the page, to copy.
  const unsent = screen.getByRole('region', { name: '還沒送出的內容' })
  expect(within(unsent).getByText('時間到了還想說。')).toBeInTheDocument()
  expect(within(unsent).getByRole('button', { name: '複製' })).toBeInTheDocument()
  expect(calls.filter(call => call.key === 'GET /solo/activities/a-1')).toHaveLength(2)
  expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(2)
})

test('the teacher moving the end time earlier while the student types: the text stays to copy', async () => {
  // The page still holds the old end time, a day away: only the refused send tells it.
  let ended = false
  const tomorrow = Date.now() / 1000 + 86_400
  renderPage({
    'GET /solo/activities/a-1': () => ended ? { ...activity, status: 'ended', ends_at: Date.now() / 1000 - 5 } : { ...activity, ends_at: tomorrow },
    'GET /solo/attempts/attempt-1': () => ended ? { ...dialogueAttempt, available_actions: [] } : dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(409, 'ACTIVITY_ENDED') },
  })
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '我還在打字。' } })
  ended = true
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  const unsent = await screen.findByRole('region', { name: '還沒送出的內容' })
  expect(within(unsent).getByText('我還在打字。')).toBeInTheDocument()
  expect(within(unsent).getByRole('button', { name: '複製' })).toBeInTheDocument()
  expect(screen.getByText('這個活動已經結束，不能再回答。你寫過的內容都還在，可以回頭看。')).toBeInTheDocument()
})

test('an ended activity shows the record with no composer, not even the paused one', async () => {
  renderPage({
    'GET /solo/activities/a-1': { ...activity, status: 'ended' },
    'GET /solo/attempts/attempt-1': {
      ...savedTurn, state: 'tutor_unavailable', notice: 'tutor_unavailable', available_actions: [],
    },
  })

  expect(await screen.findByText('這個活動已經結束，不能再回答。你寫過的內容都還在，可以回頭看。')).toBeInTheDocument()
  expect(screen.getByText('我覺得沒有行動也算一種選擇。')).toBeInTheDocument()
  expect(screen.queryByText('等蘇格拉底回應後，就可以繼續回答')).toBeNull()
  expect(screen.queryByText('還沒送出的內容')).toBeNull()
  expect(screen.queryByRole('button', { name: '重試' })).toBeNull()
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
})

test('the page reads the attempt again when the end time comes', async () => {
  let ended = false
  const endsAt = Date.now() / 1000 + 0.3
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': () => ended ? { ...activity, status: 'ended', ends_at: endsAt } : { ...activity, ends_at: endsAt },
    'GET /solo/attempts/attempt-1': () => ended ? { ...dialogueAttempt, available_actions: [] } : dialogueAttempt,
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  expect(await screen.findByLabelText('回答蘇格拉底')).toBeInTheDocument()
  ended = true
  expect(await screen.findByText('這個活動已經結束，不能再回答。你寫過的內容都還在，可以回頭看。', undefined, { timeout: 4000 })).toBeInTheDocument()
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
  expect(calls.filter(call => call.key === 'GET /solo/activities/a-1')).toHaveLength(2)
})

/** Opens the dialogue, types `text` and sends it. */
async function sendFrom(routes: Parameters<typeof mockApi>[0], text: string) {
  const calls = renderPageWithCalls(routes)
  fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  return calls
}

test('the activity ending while the reply is awaited is said once the reply is shown', async () => {
  let ended = false
  await sendFrom({
    'GET /solo/activities/a-1': () => ended ? { ...activity, status: 'ended' } : activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => {
      ended = true
      return { ...dialogueAttempt, messages: [...dialogueAttempt.messages,
        { id: 'm-3', scenario_index: 0, role: 'student', text: '我還沒說完。', created_at: 3 },
        { id: 'm-4', scenario_index: 0, role: 'tutor', text: '最後這一則回覆。', created_at: 4 }], available_actions: [] }
    },
  }, '我還沒說完。')

  expect(await screen.findByText('這個活動已經結束，不能再回答。你寫過的內容都還在，可以回頭看。')).toHaveAttribute('role', 'status')
  expect(screen.getByText('最後這一則回覆。')).toBeInTheDocument()
  // It was sent: nothing is left over to copy.
  expect(screen.queryByText('還沒送出的內容')).toBeNull()
})

test('a send refused because the teacher deleted the activity says so and keeps the text', async () => {
  await sendFrom({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') },
  }, '活動還在嗎？')

  expect(await screen.findByRole('heading', { name: '找不到這個活動' })).toBeInTheDocument()
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
  expect(within(screen.getByRole('region', { name: '還沒送出的內容' })).getByText('活動還在嗎？')).toBeInTheDocument()
})

test('a send that never arrived shows only the error and keeps the text', async () => {
  const calls = await sendFrom({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(0, 'Network Error') },
  }, '網路可能剛剛中斷。')

  expect(await screen.findByRole('alert')).toHaveTextContent('連不上伺服器，請檢查網路連線後再試。')
  expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(2)
  await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toBeEnabled())
  expect(screen.queryByText('狀態已更新')).toBeNull()
  expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('網路可能剛剛中斷。')
})

test('a send that did arrive before the connection broke is not called a failure', async () => {
  let sent = false
  await sendFrom({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => sent ? { ...dialogueAttempt, messages: [...dialogueAttempt.messages,
      { id: 'm-3', scenario_index: 0, role: 'student', text: '這句其實送到了。', created_at: 3 },
      { id: 'm-4', scenario_index: 0, role: 'tutor', text: '我收到了。', created_at: 4 }] } : dialogueAttempt,
    'POST /solo/attempts/attempt-1/send_message': () => { sent = true; throw new ApiError(0, 'Network Error') },
  }, '這句其實送到了。')

  expect(await screen.findByText('我收到了。')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  // Not left in the box, where it would be sent a second time.
  await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue(''))
  expect(readSoloDraft(soloDraftKey('attempt-1', 0))).toBe('')
})

const confirmingAttempt = {
  ...dialogueAttempt,
  state: 'confirming',
  candidate_summary: {
    current_position: '不拉下拉桿',
    reason_summary: '主動介入會讓我直接承擔另一個人的死亡。',
    relevant_conditions: ['如果軌道上的人是我認識的人，我可能會改變選擇。'],
    unresolved_issue: '不行動是否也算一種選擇？',
  },
  summary_digest: 'digest-current',
  principle_hint: '義務論',
  available_actions: ['confirm_viewpoint', 'revise_viewpoint'],
}

test('confirming shows summary and both choices', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
  })

  // Design A2: Socrates asks in the conversation; the card under it holds only the summary.
  const card = await screen.findByRole('region', { name: '我試著整理你的想法，這樣說對嗎？' })
  const ask = screen.getByText('我試著整理你的想法，這樣說對嗎？').closest('article')!
  expect(ask).toHaveClass('solo-message--tutor')
  expect(ask).toHaveTextContent('蘇格拉底')
  expect(card).not.toContainElement(ask)
  expect(card).not.toHaveTextContent('我試著整理你的想法')
  expect(card.querySelector('.solo-stance-chip')).toBeNull()
  // fb005: the card lists the 立場 the 「立場不太對」 button refers to, as its first row.
  expect(within(card).getAllByRole('term').map(term => term.textContent)).toEqual(['立場', '理由', '條件'])
  expect(card).toHaveTextContent('主動介入會讓我直接承擔另一個人的死亡。')
  expect(screen.getByText('主動介入會讓我直接承擔另一個人的死亡。')).toBeInTheDocument()
  expect(screen.getByText('如果軌道上的人是我認識的人，我可能會改變選擇。')).toBeInTheDocument()
  expect(screen.queryByText('不行動是否也算一種選擇？')).toBeNull()
  expect(screen.getByText('接近的想法：義務論')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '繼續' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '這段整理不太對？說清楚一點' })).toBeInTheDocument()
})

const blankSummary = { ...confirmingAttempt.candidate_summary, current_position: '', reason_summary: '' }

test('a summary whose reason is still blank says so in grey and can still be answered', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...confirmingAttempt, candidate_summary: blankSummary },
  })
  const card = await screen.findByRole('region', { name: '我試著整理你的想法，這樣說對嗎？' })
  const row = within(card).getByText('理由').closest('div')!
  const blank = within(row).getByText('（還沒說明）')
  expect(blank).toHaveClass('solo-viewpoint__blank')
  // The blank fixture has no 立場 either, so that row says so too.
  expect(within(card).getAllByText('（還沒說明）')).toHaveLength(2)
  expect(screen.getByRole('button', { name: '繼續' })).toBeEnabled()
  expect(screen.getByRole('button', { name: '這段整理不太對？說清楚一點' })).toBeEnabled()
})

test('a capped scenario with nothing written yet shows the same grey words and keeps its one action', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      candidate_summary: blankSummary,
      scenarios: [{ ...firstScenario, status: 'capped' }],
      available_actions: ['confirm_viewpoint'],
    },
  })
  const card = await screen.findByRole('region', { name: /訊息已達上限/ })
  for (const blank of within(card).getAllByText('（還沒說明）')) expect(blank).toHaveClass('solo-viewpoint__blank')
  expect(screen.getByRole('button', { name: '好，我知道了' })).toBeEnabled()
})

test('a written reason is shown as it is, without the grey words', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
  })
  const card = await screen.findByRole('region', { name: '我試著整理你的想法，這樣說對嗎？' })
  expect(within(card).queryByText('（還沒說明）')).toBeNull()
  expect(card.querySelector('.solo-viewpoint__blank')).toBeNull()
})

test('a reason of only blank space counts as not written', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...confirmingAttempt, candidate_summary: { ...blankSummary, reason_summary: '  \n ' } },
  })
  const card = await screen.findByRole('region', { name: '我試著整理你的想法，這樣說對嗎？' })
  const row = within(card).getByText('理由').closest('div')!
  expect(within(row).getByText('（還沒說明）')).toBeInTheDocument()
})

test('a capped scenario says the limit was reached and is not agreed to as "my view"', async () => {
  // The backend keeps the scenario capped and saves no confirmed viewpoint, so the card must not
  // ask the student to say "this is my view"; only the action the backend offers is shown.
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      scenarios: [{ ...firstScenario, status: 'capped' }],
      available_actions: ['confirm_viewpoint'],
    },
  })

  // The note that this scenario stays unconfirmed is part of what Socrates says, outside the card.
  const notice = '訊息已達上限，這是到目前為止的整理。這個情境不會標成「已確認」。'
  const card = await screen.findByRole('region', { name: notice })
  expect(screen.getByText(notice).closest('article')).toHaveClass('solo-message--tutor')
  expect(card).not.toHaveTextContent('已達上限')
  expect(screen.getByText('主動介入會讓我直接承擔另一個人的死亡。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '好，我知道了' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: '繼續' })).toBeNull()
  expect(screen.queryByRole('button', { name: '這段整理不太對？說清楚一點' })).toBeNull()
})

test('a capped scenario still posts confirm_viewpoint with the digest', async () => {
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      scenarios: [{ ...firstScenario, status: 'capped' }],
      available_actions: ['confirm_viewpoint'],
    },
    'POST /solo/attempts/attempt-1/confirm_viewpoint': { ...betweenAttempt, available_actions: [] },
  })

  fireEvent.click(await screen.findByRole('button', { name: '好，我知道了' }))
  await waitFor(() => expect(calls).toContainEqual({
    key: 'POST /solo/attempts/attempt-1/confirm_viewpoint',
    body: { summary_digest: 'digest-current' },
  }))
})

test('a scenario that ended capped is not shown as confirmed in my progress', async () => {
  const capped = { ...firstConfirmed, status: 'capped', confirmed_summary: null }
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...secondScenarioAttempt,
      scenarios: [capped, secondScenarioAttempt.scenarios[1]],
    },
  })

  const progress = await screen.findByRole('region', { name: '我的進度' })
  const rows = within(progress).getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('情境 1')
  expect(rows[0]).toHaveTextContent('尚未釐清')
  expect(rows[0]).not.toHaveTextContent('已確認')
  expect(rows[1]).toHaveTextContent('進行中')
})

test('principle note is shown with the reference disclaimer when present', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      candidate_summary: {
        ...confirmingAttempt.candidate_summary,
        principle_note: '你在意行動本身是否把人當成手段，這接近康德式的義務論。',
      },
    },
  })

  expect(await screen.findByText('你在意行動本身是否把人當成手段，這接近康德式的義務論。')).toBeInTheDocument()
  expect(screen.getByText('這只是參考，不是你的標籤。')).toBeInTheDocument()
})

test('confirming hides the follow-up of the turn that led to it', async () => {
  // Design A2: the student's last message is followed directly by the summary card. The
  // backend decided to confirm; a new question there would ask the student two things at once.
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      messages: [
        ...dialogueAttempt.messages,
        { id: 'm-3', scenario_index: 0, role: 'student', text: '不行動不算選擇。', created_at: 3 },
        { id: 'm-4', scenario_index: 0, role: 'tutor', text: '那麼「選擇」對你來說是什麼？', created_at: 4 },
      ],
    },
  })

  await screen.findByRole('region', { name: '我試著整理你的想法，這樣說對嗎？' })
  expect(screen.getByText('站在旁邊不行動，也是一種選擇嗎？')).toBeInTheDocument()
  expect(screen.getByText('不行動不算選擇。')).toBeInTheDocument()
  expect(screen.queryByText('那麼「選擇」對你來說是什麼？')).toBeNull()
})

test('confirm sends the current digest', async () => {
  const reviewing = { ...confirmingAttempt, state: 'reviewing', available_actions: ['submit_review'] }
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
    'POST /solo/attempts/attempt-1/confirm_viewpoint': reviewing,
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '繼續' }))
  await waitFor(() => expect(calls).toContainEqual({
    key: 'POST /solo/attempts/attempt-1/confirm_viewpoint',
    body: { summary_digest: 'digest-current' },
  }))
})

test('revise returns to the composer', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
    'POST /solo/attempts/attempt-1/revise_viewpoint': dialogueAttempt,
  })

  fireEvent.click(await screen.findByRole('button', { name: '這段整理不太對？說清楚一點' }))
  expect(await screen.findByLabelText('回答蘇格拉底')).toBeEnabled()
})

const revisingAttempt = {
  ...confirmingAttempt,
  state: 'in_dialogue',
  messages: [
    ...dialogueAttempt.messages,
    { id: 'm-3', scenario_index: 0, role: 'student', text: '不行動不算選擇。', created_at: 3 },
    { id: 'm-4', scenario_index: 0, role: 'tutor', text: '那麼「選擇」對你來說是什麼？', created_at: 4 },
  ],
  candidate_summary: null,
  summary_digest: null,
  principle_hint: null,
  revising: true,
  rejected_summary: confirmingAttempt.candidate_summary,
  available_actions: ['send_message'],
}

test('revising shows rejected summary and structured quick options (X1)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': revisingAttempt,
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  const echo = within(timeline).getByText('你覺得這段整理不太對').closest('article') as HTMLElement
  // fb005: the summary they called off shows the same rows as the card (立場 first, conditions as a list),
  // so each 「哪裡不太對」 button points at something on the screen.
  expect(within(echo).getAllByRole('term').map(term => term.textContent)).toEqual(['立場', '理由', '條件'])
  expect(within(echo).getByText('主動介入會讓我直接承擔另一個人的死亡。')).toBeInTheDocument()
  expect(within(echo).getByRole('listitem')).toHaveTextContent('如果軌道上的人是我認識的人，我可能會改變選擇。')
  expect(echo).not.toHaveTextContent('／')
  expect(within(timeline).getByText(/謝謝你說出來，是我沒抓準。是哪一部分不像你？/)).toBeInTheDocument()
  // The follow-up asked when the backend chose to confirm stays out while revising, too.
  expect(within(timeline).queryByText('那麼「選擇」對你來說是什麼？')).toBeNull()
  for (const name of ['立場不太對', '理由不太對', '條件不太對', '我其實改變想法了']) {
    expect(screen.getByRole('button', { name })).toBeInTheDocument()
  }
  // fb002: no explanatory note in the left column while revising.
  expect(screen.queryByText('整理不對很正常')).toBeNull()
})

test('quick option is single-select, cancellable, and sends revise_hint', async () => {
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': revisingAttempt,
    'POST /solo/attempts/attempt-1/send_message': { ...revisingAttempt, revising: false, rejected_summary: null },
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  const reasonHint = await screen.findByRole('button', { name: '理由不太對' })
  // 修改整理時輸入框下面平常沒有小字；選了快速選項才回饋一句
  expect(document.querySelector('.solo-composer__hint')).toBeNull()
  fireEvent.click(reasonHint)
  const input = screen.getByLabelText('說說哪裡不對') as HTMLTextAreaElement
  expect(reasonHint).toHaveAttribute('aria-pressed', 'true')
  expect(document.querySelector('.solo-composer__hint')).toHaveTextContent('已選「理由不太對」')
  expect(input).toHaveValue('')
  await waitFor(() => expect(document.activeElement).toBe(input))

  fireEvent.click(reasonHint)
  expect(reasonHint).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(reasonHint)
  fireEvent.change(input, { target: { value: '我在意的是那個人是不是因為我才死的。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))

  await waitFor(() => expect(calls).toContainEqual({
    key: 'POST /solo/attempts/attempt-1/send_message',
    body: { text: '我在意的是那個人是不是因為我才死的。', revise_hint: 'reason', send_id: expect.any(String) },
  }))
})

test('quick option leaves the cursor at the end of the composer', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': revisingAttempt,
  })

  fireEvent.click(await screen.findByRole('button', { name: '理由不太對' }, { timeout: 5000 }))
  const input = screen.getByLabelText('說說哪裡不對') as HTMLTextAreaElement
  await waitFor(() => expect(document.activeElement).toBe(input))
  expect(input.selectionStart).toBe(input.value.length)
})

test('changed mind is only a hint: no new stance to pick', async () => {
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': revisingAttempt,
    'POST /solo/attempts/attempt-1/send_message': { ...revisingAttempt, revising: false, rejected_summary: null },
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '我其實改變想法了' }))
  expect(screen.queryByRole('group', { name: '改成哪個立場？' })).toBeNull()

  const input = screen.getByLabelText('說說哪裡不對')
  fireEvent.change(input, { target: { value: '我發現不行動也是選擇。' } })
  expect(screen.getByRole('button', { name: '送出回答' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  await waitFor(() => expect(calls).toContainEqual({
    key: 'POST /solo/attempts/attempt-1/send_message',
    body: { text: '我發現不行動也是選擇。', revise_hint: 'changed_mind', send_id: expect.any(String) },
  }))
})

test('a later revision starts with no quick option carried over', async () => {
  const sends: unknown[] = []
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': revisingAttempt,
    'POST /solo/attempts/attempt-1/send_message': (body: unknown) => {
      sends.push(body)
      return sends.length === 1 ? confirmingAttempt : { ...revisingAttempt, revising: false, rejected_summary: null }
    },
    'POST /solo/attempts/attempt-1/revise_viewpoint': revisingAttempt,
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  fireEvent.click(await screen.findByRole('button', { name: '我其實改變想法了' }))
  fireEvent.change(screen.getByLabelText('說說哪裡不對'), { target: { value: '我發現不行動也是選擇。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  fireEvent.click(await screen.findByRole('button', { name: '這段整理不太對？說清楚一點' }))

  const changedMind = await screen.findByRole('button', { name: '我其實改變想法了' })
  expect(changedMind).toHaveAttribute('aria-pressed', 'false')
  fireEvent.change(screen.getByLabelText('說說哪裡不對'), { target: { value: '其實是條件不對。' } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  await waitFor(() => expect(sends).toHaveLength(2))
  expect(calls.filter(call => call.key === 'POST /solo/attempts/attempt-1/send_message').map(call => call.body)).toEqual([
    { text: '我發現不行動也是選擇。', revise_hint: 'changed_mind', send_id: expect.any(String) },
    { text: '其實是條件不對。', send_id: expect.any(String) },
  ])
})

test('quick options only exist while revising, never for the first answer', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })

  await screen.findByLabelText('你的回答')
  expect(screen.queryByRole('group', { name: '哪裡不太對？（可選一項）' })).toBeNull()
  expect(screen.queryByRole('button', { name: '我其實改變想法了' })).toBeNull()
})

test('my answer card shows the first answer once it is stored', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })

  const card = await screen.findByRole('region', { name: '我的回答' })
  expect(card).toHaveTextContent('主動介入和不介入不一樣。')
  expect(card.querySelector('[data-option]')).toBeNull()
})

test('before the first answer there is no answer card and no note explaining the page (fb002)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': attempt,
  })

  await screen.findByRole('heading', { name: '情境 1' })
  expect(screen.queryByRole('region', { name: '我的回答' })).toBeNull()
  for (const note of ['情境由老師設定，蘇格拉底不會改寫它', '這段對話在做什麼', '為什麼要確認']) {
    expect(screen.queryByText(note)).toBeNull()
  }
})

test('revising flag false hides x1 panel', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...revisingAttempt, revising: false, rejected_summary: null },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByText('那麼「選擇」對你來說是什麼？')).toBeInTheDocument()
  expect(within(timeline).queryByText('你覺得這段整理不太對')).toBeNull()
  expect(screen.queryByRole('button', { name: '理由不太對' })).toBeNull()
  expect(screen.getByLabelText('回答蘇格拉底')).toBeInTheDocument()
})

const secondScenario = '同一輛電車駛向五名工人。\n你站在天橋上，身旁有一位陌生人。'
const firstConfirmed = {
  ...firstScenario, status: 'goal_met', answer: '主動介入和不介入不一樣。',
  confirmed_summary: confirmingAttempt.candidate_summary,
}
const betweenAttempt = {
  ...dialogueAttempt,
  state: 'between_scenarios',
  scenarios: [firstConfirmed],
  available_actions: ['next_scenario'],
}
const secondScenarioAttempt = {
  ...betweenAttempt,
  state: 'answering',
  scenario_index: 1,
  scenarios: [firstConfirmed, {
    index: 1, id: 's2', text: secondScenario, answer: null, status: 'in_progress', confirmed_summary: null,
  }],
  available_actions: ['send_message'],
}

test('between scenarios shows confirmed card and next button', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': betweenAttempt,
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByText('情境 1 的觀點已確認')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /下一個情境/ })).toBeEnabled()
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
  expect(screen.queryByLabelText('你的回答')).toBeNull()
})

test('next button absent without next_scenario action', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...betweenAttempt, available_actions: [] },
  })

  await screen.findByText('情境 1 的觀點已確認')
  expect(screen.queryByRole('button', { name: /下一個情境/ })).toBeNull()
})

test('in the next scenario the earlier one keeps its whole confirmed summary (fb004)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': secondScenarioAttempt,
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  const card = within(timeline).getByText('情境 1 的觀點已確認').closest('article')!
  expect(within(card).getByText('主動介入會讓我直接承擔另一個人的死亡。')).toBeInTheDocument()
  expect(within(card).getByText('如果軌道上的人是我認識的人，我可能會改變選擇。')).toBeInTheDocument()
})

test('fb015: the whole dialogue of an earlier scenario opens above its summary card, and folds again', async () => {
  const messages = [
    { id: 'm-1', scenario_index: 0, role: 'student', text: '主動介入和不介入不一樣。', created_at: 1 },
    { id: 'm-2', scenario_index: 0, role: 'tutor', text: '站在旁邊不行動，也是一種選擇嗎？', created_at: 2 },
    { id: 'm-3', scenario_index: 0, role: 'student', text: '是選擇，但責任比較輕。', created_at: 3 },
    // The reply to the confirming turn, left out when the scenario closed.
    { id: 'm-4', scenario_index: 0, role: 'tutor', text: '那責任的輕重從哪裡來？', created_at: 4 },
    { id: 'm-5', scenario_index: 1, role: 'student', text: '這次我不推。', created_at: 5 },
  ]
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...secondScenarioAttempt, state: 'in_dialogue', messages },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  // Folded at first: only the current scenario's dialogue shows.
  expect(within(timeline).queryByText('是選擇，但責任比較輕。')).toBeNull()
  expect(within(timeline).getByText('這次我不推。')).toBeInTheDocument()
  const toggle = within(timeline).getByRole('button', { name: '看情境 1 的對話' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')

  fireEvent.click(toggle)
  const part = within(timeline).getByRole('region', { name: '情境 1 的對話' })
  expect(Array.from(part.querySelectorAll('.solo-message p')).map(p => p.textContent)).toEqual([
    '主動介入和不介入不一樣。', '站在旁邊不行動，也是一種選擇嗎？', '是選擇，但責任比較輕。',
  ])
  expect(within(part).getByText('我・第一個回答')).toBeInTheDocument()
  expect(within(part).getByText(/一輛失控的電車正駛向五名工人。/)).toBeInTheDocument()
  // The whole dialogue sits above the summary it ended with.
  const card = within(timeline).getByText('情境 1 的觀點已確認').closest('article')!
  expect(part.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  fireEvent.click(within(timeline).getByRole('button', { name: '收起情境 1 的對話' }))
  expect(within(timeline).queryByRole('region', { name: '情境 1 的對話' })).toBeNull()
})

test('fb015: an earlier scenario without any message has no dialogue toggle', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...secondScenarioAttempt, messages: [] },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByText('情境 1 的觀點已確認')).toBeInTheDocument()
  expect(within(timeline).queryByRole('button', { name: /情境 1 的對話/ })).toBeNull()
})

test('a capped earlier scenario still shows the summary it ended with (fb004)', async () => {
  const cappedFirst = { ...firstConfirmed, status: 'capped', confirmed_summary: null, capped_summary: confirmingAttempt.candidate_summary }
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...secondScenarioAttempt, scenarios: [cappedFirst, secondScenarioAttempt.scenarios[1]] },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  const card = within(timeline).getByText('情境 1 尚未釐清，這是當時的整理').closest('article')!
  expect(within(card).getByText('主動介入會讓我直接承擔另一個人的死亡。')).toBeInTheDocument()
  expect(within(timeline).queryByText('情境 1 的觀點已確認')).toBeNull()
})

/** Socrates opens a written scenario with one ordinary message right after the previous summary
 *  card (P3, 12/08): the scenario itself is only on the board, never repeated in the chat. */
function openingMessage(timeline: HTMLElement) {
  expect(within(timeline).queryByText((_, node) => node?.tagName === 'P' && node.textContent === secondScenario)).toBeNull()
  const cards = timeline.querySelectorAll(':scope > .solo-confirmed')
  const message = cards[cards.length - 1].nextElementSibling as HTMLElement
  expect(message).toHaveClass('solo-message', 'solo-message--tutor')
  expect(message).toHaveTextContent('蘇格拉底')
  return message
}

const opening = '你剛剛說主動介入不一樣。這次你要親手推一個人。先別想理由，你的直覺是什麼？'
const openedAttempt = {
  ...secondScenarioAttempt,
  scenarios: [firstConfirmed, { ...secondScenarioAttempt.scenarios[1], change: { condition: '你要做的事', before: '拉下拉桿', after: '推一個人' }, lead: opening }],
}

test('a written scenario opens with one ordinary message from Socrates, its opening, without the scenario again', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': openedAttempt,
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  // The previous scenario stays, collapsed to its confirmed viewpoint.
  expect(within(timeline).getByText('情境 1 的觀點已確認')).toBeInTheDocument()
  const message = openingMessage(timeline)
  expect(message.querySelectorAll('p')).toHaveLength(1)
  expect(message.querySelector('p')!.textContent).toBe(opening)
  // Nothing else from Socrates follows before the student answers.
  expect(message.nextElementSibling?.classList.contains('solo-message--tutor') ?? false).toBe(false)
  // The opening already says what changed and asks; nothing fixed is added to it (P6, P8).
  expect(timeline.querySelector('.solo-scenario')).toBeNull()
  expect(within(timeline).queryByText('新的情境')).toBeNull()
  expect(within(timeline).queryByText(/這個情境改了/)).toBeNull()
  expect(within(timeline).queryByText(/先別急著想理由/)).toBeNull()
  expect(screen.queryByRole('button', { name: /下一個情境/ })).toBeNull()
  expect(screen.getByLabelText('你的回答')).toBeEnabled()
})

test('confirming the last scenario goes straight into the written one: no next_scenario, no button', async () => {
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
    'POST /solo/attempts/attempt-1/confirm_viewpoint': openedAttempt,
  })

  fireEvent.click(await screen.findByRole('button', { name: '繼續' }))
  await screen.findByText(opening)
  expect(calls.map(call => call.key)).not.toContain('POST /solo/attempts/attempt-1/next_scenario')
  expect(screen.queryByRole('button', { name: /下一個情境/ })).toBeNull()
  expect(screen.getByRole('heading', { level: 1, name: '情境 2' })).toBeInTheDocument()
  expect(screen.getByLabelText('你的回答')).toBeEnabled()
})

test('after 對 the buttons go and Socrates says he is preparing, until what follows arrives', async () => {
  let finish: (value: unknown) => void = () => undefined
  const pending = new Promise(resolve => { finish = resolve })
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
    'POST /solo/attempts/attempt-1/confirm_viewpoint': () => pending,
  })

  fireEvent.click(await screen.findByRole('button', { name: '繼續' }))
  // Pressed: nothing is left to press on the card (Fizzy 12/08).
  expect(screen.queryByRole('button', { name: '繼續' })).toBeNull()
  expect(screen.queryByRole('button', { name: '這段整理不太對？說清楚一點' })).toBeNull()
  const note = screen.getByText('正在準備接下來的討論…').closest('article')!
  expect(note).toHaveClass('solo-message', 'solo-message--tutor')
  expect(note).toHaveAttribute('role', 'status')
  expect(note).toHaveTextContent('蘇格拉底')
  // Right below the card, where what follows will appear.
  expect(note.previousElementSibling).toHaveClass('solo-viewpoint')

  await act(async () => { finish(openedAttempt); await pending })
  expect(screen.queryByText('正在準備接下來的討論…')).toBeNull()
  expect(screen.getByText(opening)).toBeInTheDocument()
})

test('好，我知道了 on a capped summary shows the same note', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      scenarios: [{ ...firstScenario, status: 'capped' }],
      available_actions: ['confirm_viewpoint'],
    },
    'POST /solo/attempts/attempt-1/confirm_viewpoint': () => new Promise(() => undefined),
  })

  fireEvent.click(await screen.findByRole('button', { name: '好，我知道了' }))
  expect(screen.queryByRole('button', { name: '好，我知道了' })).toBeNull()
  expect(screen.getByText('正在準備接下來的討論…')).toBeInTheDocument()
})

test('when 對 fails, the note goes and the buttons come back', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
    'POST /solo/attempts/attempt-1/confirm_viewpoint': () => { throw new ApiError(429, 'RATE_LIMITED') },
  })

  fireEvent.click(await screen.findByRole('button', { name: '繼續' }))
  expect(await screen.findByRole('button', { name: '繼續' })).toBeEnabled()
  expect(screen.queryByText('正在準備接下來的討論…')).toBeNull()
})

test('不太對 does not wait for anything: no preparing note', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': confirmingAttempt,
    'POST /solo/attempts/attempt-1/revise_viewpoint': () => new Promise(() => undefined),
  })

  fireEvent.click(await screen.findByRole('button', { name: '這段整理不太對？說清楚一點' }))
  expect(screen.queryByText('正在準備接下來的討論…')).toBeNull()
})

test('an older attempt between scenarios still moves on with the button, to the fixed opening (P9)', async () => {
  const calls = mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': betweenAttempt,
    'POST /solo/attempts/attempt-1/next_scenario': secondScenarioAttempt,
  })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <AuthProvider><AppRoutes /></AuthProvider>
  </MemoryRouter>)

  const next = await screen.findByRole('button', { name: /下一個情境/ }, { timeout: 5000 })
  await act(async () => { fireEvent.click(next) })

  expect(calls).toContainEqual({ key: 'POST /solo/attempts/attempt-1/next_scenario', body: undefined })
  const timeline = screen.getByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByText('情境 1 的觀點已確認')).toBeInTheDocument()
  expect(within(timeline).queryByText('站在旁邊不行動，也是一種選擇嗎？')).toBeNull()
  // Nothing says what changed (no change recorded): the scenario itself comes first, then the question.
  const verbatim = within(timeline).getByText((_, node) => node?.tagName === 'P' && node.textContent === secondScenario).closest('article')!
  expect(verbatim).toHaveClass('solo-message--tutor')
  expect(verbatim.nextElementSibling).toHaveClass('solo-message--tutor')
  expect(verbatim.nextElementSibling).toHaveTextContent('先別急著想理由，你的第一個直覺是什麼？')
  expect(screen.getByRole('heading', { level: 1, name: '情境 2' })).toBeInTheDocument()
  expect(screen.getByLabelText('你的回答')).toBeEnabled()
})

test('from the second scenario on, the board starts folded: the opening already says what changed (fb019, P3)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': secondScenarioAttempt,
  })
  const toggle = await screen.findByRole('button', { name: '展開情境' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  const board = document.getElementById(toggle.getAttribute('aria-controls')!)!
  expect(board.textContent).toBe(secondScenario)
  expect(board).toHaveClass('solo-question__scenario--folded')

  fireEvent.click(toggle)
  expect(board).not.toHaveClass('solo-question__scenario--folded')
})

test('without an opening, the fixed one says first what changed, then asks (fb017, P7)', async () => {
  const changed = { ...secondScenarioAttempt.scenarios[1], change: { condition: '人數', before: '五個人', after: '一個人' }, lead: null }
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...secondScenarioAttempt, scenarios: [secondScenarioAttempt.scenarios[0], changed] },
  })
  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  const paragraphs = openingMessage(timeline).querySelectorAll('p')
  expect(paragraphs[0]).toHaveTextContent('這個情境改了：人數（五個人 → 一個人）')
  expect(paragraphs[1]).toHaveTextContent('先別急著想理由，你的第一個直覺是什麼？')
})

test('without an opening or a recorded change, the scenario itself is shown before the fixed question (fb017)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...secondScenarioAttempt, scenarios: [secondScenarioAttempt.scenarios[0], { ...secondScenarioAttempt.scenarios[1], change: null }] },
  })
  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  // Nothing else would tell the student what the new scenario is (the board may be folded).
  const verbatim = within(timeline).getByText((_, node) => node?.tagName === 'P' && node.textContent === secondScenario).closest('article')!
  expect(verbatim).toHaveClass('solo-message--tutor')
  const question = verbatim.nextElementSibling as HTMLElement
  expect(question.querySelectorAll('p')).toHaveLength(1)
  expect(question).toHaveTextContent('先別急著想理由，你的第一個直覺是什麼？')
  expect(within(question).queryByText(/這個情境改了/)).toBeNull()
})

test('an earlier written scenario, opened again, reads as it did: only its opening', async () => {
  const third = '同一輛電車。\n這次那個陌生人是你的家人。'
  const secondDone = { ...openedAttempt.scenarios[1], status: 'goal_met', answer: '推人不行。', confirmed_summary: confirmingAttempt.candidate_summary }
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...openedAttempt,
      scenario_index: 2,
      scenarios: [firstConfirmed, secondDone, { index: 2, id: 's3', text: third, answer: null, status: 'in_progress', confirmed_summary: null, change: null, lead: '你剛剛說推人不行。先別想理由，你的直覺是什麼？' }],
      messages: [{ id: 'm-2', scenario_index: 1, role: 'student', text: '推人不行。', created_at: 1, move: null, revise_hint: null, final_feedback: false, locale: 'zh-Hant' }],
    },
  })
  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  fireEvent.click(within(timeline).getByRole('button', { name: '看情境 2 的對話' }))
  const part = within(timeline).getByRole('region', { name: '情境 2 的對話' })
  expect(within(part).queryByText((_, node) => node?.tagName === 'P' && node.textContent === secondScenario)).toBeNull()
  const first = part.firstElementChild as HTMLElement
  expect(first).toHaveClass('solo-message--tutor')
  expect(first.querySelector('p')!.textContent).toBe(opening)
  expect(part.querySelector('.solo-scenario')).toBeNull()
})

test('progress lists only the scenarios reached', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': secondScenarioAttempt,
  })

  const progress = await screen.findByRole('region', { name: '我的進度' })
  const rows = within(progress).getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(rows[0]).toHaveTextContent('情境 1')
  expect(rows[0]).toHaveTextContent('已確認')
  expect(rows[1]).toHaveTextContent('情境 2')
  expect(rows[1]).toHaveTextContent('進行中')
  expect(progress).not.toHaveTextContent('還沒開始')
})

test('review keeps the conversation and ends it with the confirmed viewpoint', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...confirmingAttempt,
      state: 'reviewing',
      messages: [
        ...dialogueAttempt.messages,
        { id: 'm-3', scenario_index: 0, role: 'student', text: '不行動不算選擇。', created_at: 3 },
        { id: 'm-4', scenario_index: 0, role: 'tutor', text: '那麼「選擇」對你來說是什麼？', created_at: 4 },
      ],
      scenarios: [{
        ...confirmingAttempt.scenarios[0], status: 'goal_met',
        confirmed_summary: confirmingAttempt.candidate_summary,
      }],
      candidate_summary: null,
      summary_digest: null,
      available_actions: ['submit_review'],
    },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).getByText('站在旁邊不行動，也是一種選擇嗎？')).toBeInTheDocument()
  expect(within(timeline).getByText('不行動不算選擇。')).toBeInTheDocument()
  // The follow-up of the confirming turn stays out, as in A2.
  expect(within(timeline).queryByText('那麼「選擇」對你來說是什麼？')).toBeNull()
  expect(within(timeline).getByText('情境 1 的觀點已確認')).toBeInTheDocument()
  expect(within(timeline).getByText('主動介入會讓我直接承擔另一個人的死亡。')).toBeInTheDocument()
  expect(within(timeline).getByText(/小華，每個情境都走完了/)).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '情境都走完了' })).toBeInTheDocument()
})

const reviewAttempt = {
  ...confirmingAttempt,
  state: 'reviewing',
  scenarios: [{
    ...confirmingAttempt.scenarios[0], status: 'goal_met',
    confirmed_summary: confirmingAttempt.candidate_summary,
  }],
  candidate_summary: null,
  summary_digest: null,
  final_summary: null, final_digest: null, final_status: null, final_revised: false, next_scenario_failed: false, writing_next_scenario: false,
  available_actions: ['retry_reflection_prompt', 'submit_review'],
}
const finalSummary = {
  points: [{ text: '你認為主動介入和任其發生不一樣。', sources: [{ message_id: 'm-1', quote: '不行動', start: 0, end: 3 }] }],
  trajectory: [{ position: '不拉下拉桿', shift_reason: '', sources: [] }],
  final_position: '你最後選擇不拉下拉桿。',
  reasoning_style: '你常從誰造成傷害來判斷。',
  open_question: '不行動是否也算一種選擇？',
}
const reflectingAttempt = {
  ...reviewAttempt,
  state: 'reflecting',
  final_summary: finalSummary,
  final_digest: 'final-digest',
  available_actions: ['submit_reflection', 'continue_reflection'],
}

test('the review offers writing the summary or finishing, as the backend allows', async () => {
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': reviewAttempt,
    'POST /solo/attempts/attempt-1/retry_reflection_prompt': reflectingAttempt,
  })

  expect(await screen.findByRole('heading', { name: '情境都走完了' })).toBeInTheDocument()
  expect(screen.queryByLabelText('回答蘇格拉底')).toBeNull()
  expect(screen.getByRole('button', { name: '先結束，不整理' })).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: /整理我的思路/ }))
  expect(await screen.findByRole('heading', { name: '我試著整理你整個思路，這樣說對嗎？' })).toBeInTheDocument()
  expect(calls.some(call => call.key === 'POST /solo/attempts/attempt-1/submit_review')).toBe(false)
})


// 我的練習的私人活動（spec §10 M16）：左上返回直接回「我的練習」，頂欄是題目短標題
test('a private practice dialogue goes back to my dialogues', async () => {
  renderPage({
    'GET /solo/activities/a-1': { ...activity, title: '電車難題', practice: true },
    'GET /solo/attempts/attempt-1': { ...attempt, activity_title: '電車難題', course_name: '我的對話' },
  })
  // The logo and the text link (fb001) both lead there.
  const back = await screen.findAllByRole('link', { name: '回到我的練習' })
  expect(back.map(link => link.getAttribute('href'))).toEqual(['/my-dialogues', '/my-dialogues'])
  expect(screen.queryByRole('link', { name: '回到課程' })).toBeNull()
  expect(screen.getByText('我的練習 ·')).toBeInTheDocument()
  expect(screen.queryByText('我的對話 ·')).not.toBeInTheDocument()
})

// 我的練習 has 查一查 too (on the 系統 AI), but no 老師的資料: a private practice has no teacher.
test('a private practice dialogue has 情境 and 查一查 on the left, without 老師的資料', async () => {
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': { ...activity, title: '電車難題', practice: true },
    'GET /solo/attempts/attempt-1': { ...attempt, activity_title: '電車難題', course_name: '我的對話' },
    'GET /solo/activities/a-1/searches': { limit: 20, used: 0, available: false, items: [] },
  })
  const tabs = await screen.findAllByRole('tab')
  expect(tabs.map(tab => tab.textContent)).toEqual(['情境', '查一查Alt K'])
  fireEvent.click(tabs[1])
  expect(await screen.findByRole('alert')).toHaveTextContent('查一查暫時不能用')
  expect(screen.queryByText(/老師的資料/)).not.toBeInTheDocument()
  expect(calls.some(call => call.key.includes('/materials'))).toBe(false)
})

test('the top bar has a 回到課程 link to the course page (fb001)', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': dialogueAttempt,
  })
  const back = await screen.findByRole('link', { name: '回到課程' })
  expect(back).toHaveAttribute('href', '/learn/courses/c-1')
})

describe('Enter in the answer box (fb003)', () => {
  function sendCalls(calls: Array<{ key: string }>) {
    return calls.filter(call => call.key === 'POST /solo/attempts/attempt-1/send_message')
  }
  async function openBox() {
    const calls = renderPageWithCalls({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
    })
    const box = await screen.findByLabelText('回答蘇格拉底')
    fireEvent.change(box, { target: { value: '我覺得沒有行動也算一種選擇。' } })
    return { calls, box }
  }

  test('Enter sends the message', async () => {
    const { calls, box } = await openBox()
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }) })
    expect(sendCalls(calls)).toEqual([{ key: 'POST /solo/attempts/attempt-1/send_message', body: { text: '我覺得沒有行動也算一種選擇。', send_id: expect.any(String) } }])
  })

  test('Shift+Enter starts a new line instead of sending', async () => {
    const { calls, box } = await openBox()
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter', shiftKey: true }) })
    expect(sendCalls(calls)).toEqual([])
  })

  test('Enter that picks an input method candidate does not send', async () => {
    const { calls, box } = await openBox()
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter', isComposing: true }) })
    await act(async () => { fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 }) })
    expect(sendCalls(calls)).toEqual([])
  })
})

test('a failed summary says so and offers trying again', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...reviewAttempt, notice: 'tutor_unavailable' },
  })

  expect(await screen.findByText('這次沒能整理出你的思路')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /再試一次/ })).toBeEnabled()
})

test('while the summary is written nothing can be pressed', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...reviewAttempt, state: 'awaiting_reflection_prompt', available_actions: [] },
  })

  expect(await screen.findByText('蘇格拉底正在整理你整個思路⋯')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /再試一次|整理我的思路|先結束/ })).toBeNull()
})

const noNextScenario = /這次沒能準備好下一個情境，所以先整理你到目前為止的想法/

test.each([
  ['while the summary is written', { state: 'awaiting_reflection_prompt', available_actions: [] }],
  ['when the summary failed too', { notice: 'tutor_unavailable' }],
  ['beside the summary', { state: 'reflecting', final_summary: finalSummary, final_digest: 'final-digest', available_actions: ['submit_reflection', 'continue_reflection'] }],
])('a next scenario that could not be written is said %s', async (_, changes) => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...reviewAttempt, next_scenario_failed: true, ...changes },
  })
  expect(await screen.findByText(noNextScenario)).toHaveAttribute('role', 'status')
})

test.each([
  ['a review that came as planned', { next_scenario_failed: false }],
  ['a summary already turned down once', { next_scenario_failed: true, final_revised: true }],
])('%s says nothing about the next scenario', async (_, changes) => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...reflectingAttempt, ...changes },
  })
  expect(await screen.findByText('你認為主動介入和任其發生不一樣。')).toBeInTheDocument()
  expect(screen.queryByText(noNextScenario)).toBeNull()
})

test('the final summary is shown and 對 sends its digest', async () => {
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': reflectingAttempt,
    'POST /solo/attempts/attempt-1/submit_reflection': {
      ...reflectingAttempt, state: 'completed', final_digest: null, final_status: 'confirmed', available_actions: [],
    },
  })

  expect(await screen.findByText('你認為主動介入和任其發生不一樣。')).toBeInTheDocument()
  expect(screen.getByText('你說過：「不行動」')).toBeInTheDocument()
  expect(screen.getByText('你最後選擇不拉下拉桿。')).toBeInTheDocument()
  expect(screen.getByText('不行動是否也算一種選擇？', { selector: 'dd' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '對，確認' }))
  await waitFor(() => expect(calls).toContainEqual({
    key: 'POST /solo/attempts/attempt-1/submit_reflection',
    body: { summary_digest: 'final-digest' },
  }))
  expect(await screen.findByText('已確認')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到活動' })).toHaveAttribute('href', '/learn/activities/a-1')
})

test('不太對 asks for one sentence before the summary is written again', async () => {
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': reflectingAttempt,
    'POST /solo/attempts/attempt-1/continue_reflection': {
      ...reflectingAttempt, final_digest: 'final-digest-2', final_revised: true,
    },
  })

  fireEvent.click(await screen.findByRole('button', { name: '不太對' }))
  const send = screen.getByRole('button', { name: '請蘇格拉底重寫' })
  expect(send).toBeDisabled()
  expect(calls.some(call => call.key === 'POST /solo/attempts/attempt-1/continue_reflection')).toBe(false)
  fireEvent.change(screen.getByLabelText('哪裡不對？寫一句就好'), { target: { value: '  我其實有猶豫  ' } })
  fireEvent.click(send)
  await waitFor(() => expect(calls).toContainEqual({
    key: 'POST /solo/attempts/attempt-1/continue_reflection',
    body: { text: '我其實有猶豫', send_id: expect.any(String) },
  }))
  expect(await screen.findByRole('button', { name: '對，確認' })).toBeEnabled()
})

// #282 修改：電腦版統整卡片接在對話後面、整欄一起捲；卡片出現或重寫時停在卡片標題，不拉到最底。
describe('the final review card on desktop', () => {
  let shown: Element[]
  let scrolledTo: Element[]
  let matchMedia: PropertyDescriptor | undefined
  beforeEach(() => {
    matchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    shown = []
    scrolledTo = []
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) { shown.push(this) },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value(this: Element) { scrolledTo.push(this) },
    })
  })
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
    // 還原，不要刪掉：之後的測試還要用 setupTests 的 matchMedia
    if (matchMedia) Object.defineProperty(window, 'matchMedia', matchMedia)
    else Reflect.deleteProperty(window, 'matchMedia')
  })

  test('stops at the card title when the card appears, instead of the bottom', async () => {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': reflectingAttempt,
    })

    const title = await screen.findByRole('heading', { name: '我試著整理你整個思路，這樣說對嗎？' })
    const card = title.closest('section')!
    await waitFor(() => expect(shown).toContain(card))
    expect(shown.every(element => element === card)).toBe(true)
    // 對話紀錄不再自己拉到最新一則，否則會蓋掉「停在標題」
    expect(scrolledTo).toHaveLength(0)
  })

  test('stops at the new card title after 不太對 rewrites it', async () => {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': reflectingAttempt,
      'POST /solo/attempts/attempt-1/continue_reflection': {
        ...reflectingAttempt, final_digest: 'final-digest-2', final_revised: true,
      },
    })

    fireEvent.click(await screen.findByRole('button', { name: '不太對' }))
    fireEvent.change(screen.getByLabelText('哪裡不對？寫一句就好'), { target: { value: '我其實有猶豫' } })
    shown.length = 0
    fireEvent.click(screen.getByRole('button', { name: '請蘇格拉底重寫' }))

    await waitFor(() => expect(shown).toHaveLength(1))
    expect(shown[0]).toBe(screen.getByRole('heading', { name: '我試著整理你整個思路，這樣說對嗎？' }).closest('section'))
  })

  test('a finished review stops at its title too', async () => {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': {
        ...reflectingAttempt, state: 'completed', final_digest: null, final_status: 'confirmed', available_actions: [],
      },
    })

    const card = (await screen.findByRole('heading', { name: '你的思路統整' })).closest('section')!
    await waitFor(() => expect(shown).toContain(card))
    expect(shown.every(element => element === card)).toBe(true)
    expect(scrolledTo).toHaveLength(0)
  })

  test.each([
    ['before the summary is written', { ...reviewAttempt }],
    ['while the summary is being written', { ...reviewAttempt, state: 'awaiting_reflection_prompt', available_actions: [] }],
  ])('%s the dialogue still follows the latest', async (_, attempt) => {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': attempt,
    })

    await screen.findByRole('heading', { name: '情境都走完了' })
    // 還沒有統整卡片：電腦版的捲動容器是對話紀錄本身，照常拉到最新一則
    await waitFor(() => expect(scrolledTo).toContain(document.querySelector('.solo-timeline')))
    expect(shown).toHaveLength(0)
  })

  // The card is longer than a phone's screen: scrolled to the bottom, its buttons covered all but its title.
  test.each([
    ['when the page opens on it', { attempt: reflectingAttempt }],
    ['when it is written after 整理我的思路, with no new message', { attempt: reviewAttempt, written: reflectingAttempt }],
  ])('a phone stops at the final card title too, %s', async (_, { attempt, written }: { attempt: unknown; written?: unknown }) => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener() {}, removeEventListener() {} }),
    })
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': attempt,
      'POST /solo/attempts/attempt-1/retry_reflection_prompt': written,
    })

    if (written) {
      const write = await screen.findByRole('button', { name: /整理我的思路/ })
      scrolledTo.length = 0
      fireEvent.click(write)
    }
    const card = (await screen.findByRole('heading', { name: '我試著整理你整個思路，這樣說對嗎？' })).closest('section')!
    await waitFor(() => expect(shown).toContain(card))
    expect(shown.every(element => element === card)).toBe(true)
    expect(scrolledTo).toHaveLength(0)
  })
})

test('after one 不太對 the student is told the next one ends it', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': { ...reflectingAttempt, final_revised: true },
  })

  fireEvent.click(await screen.findByRole('button', { name: '不太對' }))
  expect(screen.getByText('這次之後就會結束，這份統整會標成「未確認」。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '送出並結束' })).toBeInTheDocument()
})

test('a summary turned down twice is kept and marked 未確認', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...reflectingAttempt, state: 'completed', final_digest: null, final_status: 'unconfirmed', available_actions: [],
    },
  })

  expect(await screen.findByText('未確認')).toBeInTheDocument()
  expect(screen.getByText('你最後選擇不拉下拉桿。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '對，確認' })).toBeNull()
})

test('the sentence on the final summary sits in the review, not in the scenario dialogue', async () => {
  renderPage({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': {
      ...reflectingAttempt,
      final_revised: true,
      messages: [
        ...reflectingAttempt.messages,
        { id: 'm-fb', scenario_index: 0, role: 'student', text: '我其實有猶豫', created_at: 9, move: null, revise_hint: null, final_feedback: true, locale: 'zh-Hant' },
      ],
    },
  })

  const timeline = await screen.findByRole('region', { name: '對話紀錄' })
  expect(within(timeline).queryByText('我其實有猶豫')).toBeNull()
  expect(screen.getByRole('list', { name: '你說哪裡不太對' })).toHaveTextContent('你說：「我其實有猶豫」')
})

test('a private first answer rejected for quota stays in the composer', async () => {
  renderPage({
    'GET /solo/activities/a-1': { ...activity, practice: true },
    'GET /solo/attempts/attempt-1': attempt,
    'POST /solo/attempts/attempt-1/send_message': () => { throw new ApiError(429, 'PRACTICE_DAILY_LIMIT') },
  })
  const text = '我會先考慮有多少人受影響。'
  fireEvent.change(await screen.findByLabelText('你的回答'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('今天的新練習次數用完了')
  expect(screen.getByLabelText('你的回答')).toHaveValue(text)
  expect(screen.queryByText('已保存')).not.toBeInTheDocument()
})

test('an old link to a deleted private practice offers a return to My practice', async () => {
  renderPage({
    'GET /solo/activities/a-1': () => { throw new ApiError(404, 'PRACTICE_ACTIVITY_DELETED') },
  })
  expect(await screen.findByRole('heading', { name: '這筆練習已無法使用。' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到我的練習' })).toHaveAttribute('href', '/my-dialogues')
})

test('a private practice deleted after the activity loaded offers a return to My practice', async () => {
  renderPage({
    'GET /solo/activities/a-1': { ...activity, practice: true },
    'GET /solo/attempts/attempt-1': () => { throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND') },
  })
  expect(await screen.findByRole('heading', { name: '這筆練習已無法使用。' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到我的練習' })).toHaveAttribute('href', '/my-dialogues')
})

// Q9: dictation used to stop at the first pause, and a reply left the cursor outside the box.
describe('dictation keeps listening until the student ends it (#271)', () => {
  async function startDictation() {
    enableSpeechRecognition()
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': { ...savedTurn },
    })
    fireEvent.click(await screen.findByRole('button', { name: '用說的' }))
    return recognitionInstances[0]
  }
  const results = (...sentences: string[]) => sentences.map(transcript => [{ transcript }])

  test('it asks for continuous recognition and tells the student to press again to finish', async () => {
    const recognition = await startDictation()
    expect(recognition.continuous).toBe(true)
    expect(screen.getByText('正在聽…說完請再按一次麥克風結束。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
    expect(screen.queryByText('正在聽…說完請再按一次麥克風結束。')).toBeNull()
  })

  test('a sentence spoken after a pause lands in the box too, and nothing is added twice', async () => {
    const recognition = await startDictation()
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺得要看情況，') }))
    act(() => recognition.onresult?.({ resultIndex: 1, results: results('我覺得要看情況，', '因為後果不一樣。') }))
    expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('我覺得要看情況，因為後果不一樣。')
  })

  test('words show while the student is still speaking, each guess replacing the last one', async () => {
    const recognition = await startDictation()
    expect(recognition.interimResults).toBe(true)
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺') }))
    expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('我覺')
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺得要看') }))
    expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('我覺得要看')
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺得要看情況') }))
    expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('我覺得要看情況')
  })

  test('dictation goes after what was already typed', async () => {
    enableSpeechRecognition()
    renderPage({ 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': dialogueAttempt })
    fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '先打一點。' } })
    fireEvent.click(screen.getByRole('button', { name: '用說的' }))
    act(() => deliverTranscript(recognitionInstances[0], '再說後面。'))
    // 中文接中文不加空白（審查意見 3）
    expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('先打一點。再說後面。')
  })

  describe('typing and moving the cursor while it listens (review of #279)', () => {
    const spoken = (...sentences: Array<[string, boolean]>) =>
      sentences.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
    const box = () => screen.getByLabelText('回答蘇格拉底') as HTMLTextAreaElement
    const fine = () => Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({ matches: query === '(pointer: fine)', media: query, addEventListener() {}, removeEventListener() {} }),
    })
    afterEach(() => { Reflect.deleteProperty(window, 'matchMedia') })

    async function dictateInto(typed: string, cursor: number) {
      fine()
      enableSpeechRecognition()
      renderPage({ 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': dialogueAttempt })
      fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: typed } })
      box().setSelectionRange(cursor, cursor)
      fireEvent.click(screen.getByRole('button', { name: '用說的' }))
      return recognitionInstances[0]
    }
    const stillRecording = () => expect(screen.getByRole('button', { name: '停止錄音' })).toBeInTheDocument()

    test('the words go where the cursor was when the microphone was pressed, and the cursor ends up after them', async () => {
      const recognition = await dictateInto('前面後面', 2)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['中間', false]) }))
      expect(box()).toHaveValue('前面中間後面')
      expect(box().selectionStart).toBe(4)
      expect(box()).toHaveFocus()
    })

    test('typing while dictating keeps listening, and the next sentence goes after what was typed', async () => {
      const recognition = await dictateInto('', 0)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      fireEvent.change(box(), { target: { value: '第一句。我自己打的' } })
      stillRecording()
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['第一句。', true], ['第二句。', false]) }))
      expect(box()).toHaveValue('第一句。我自己打的第二句。')
      stillRecording()
    })

    test('words spoken after the student typed go after what was typed, and the sentence goes on from there', async () => {
      const recognition = await dictateInto('', 0)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺', false]) }))
      fireEvent.change(box(), { target: { value: '我覺！' } })
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      expect(box()).toHaveValue('我覺！得')
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得要看', false]) }))
      expect(box()).toHaveValue('我覺！得要看')
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['我覺得要看。', true], ['然後', false]) }))
      expect(box()).toHaveValue('我覺！得要看。然後')
      stillRecording()
    })

    test('typing inside the words that are shown does not make the rest of the sentence disappear', async () => {
      const recognition = await dictateInto('', 0)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      fireEvent.change(box(), { target: { value: '我覺的' } })
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得要看', false]) }))
      expect(box()).toHaveValue('我覺的要看')
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得要看情況', false]) }))
      expect(box()).toHaveValue('我覺的要看情況')
      stillRecording()
    })

    test('clicking in the middle of a sentence sends what is spoken next to the cursor', async () => {
      const recognition = await dictateInto('', 0)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      box().setSelectionRange(0, 0)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得要看', false]) }))
      expect(box()).toHaveValue('要看我覺得')
      expect(box().selectionStart).toBe(2)
    })

    test('while an input method is composing, the box is left alone and the words are placed afterwards', async () => {
      const recognition = await dictateInto('', 0)
      fireEvent.compositionStart(box())
      fireEvent.input(box(), { target: { value: 'ㄋㄧ' }, isComposing: true })
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      // writing into the box now would cut the composition off
      expect(box()).toHaveValue('ㄋㄧ')
      fireEvent.change(box(), { target: { value: '你' } })
      fireEvent.compositionEnd(box())
      await waitFor(() => expect(box()).toHaveValue('你我覺得'))
      stillRecording()
    })

    test('moving the cursor elsewhere sends the next sentence there', async () => {
      const recognition = await dictateInto('後面', 0)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      expect(box()).toHaveValue('第一句。後面')
      box().setSelectionRange(box().value.length, box().value.length)
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['第一句。', true], ['第二句。', false]) }))
      expect(box()).toHaveValue('第一句。後面第二句。')
    })

    test('a space is kept between alphabetic words but not around Chinese', async () => {
      const recognition = await dictateInto('hello world', 5)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['big', false]) }))
      expect(box()).toHaveValue('hello big world')
    })

    test('on a touch screen, tapping the box while it listens brings the keyboard back and keeps listening', async () => {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }),
      })
      enableSpeechRecognition()
      renderPage({ 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': dialogueAttempt })
      fireEvent.click(await screen.findByRole('button', { name: '用說的' }))
      expect(box()).toHaveAttribute('inputmode', 'none')
      fireEvent.click(box())
      expect(box()).not.toHaveAttribute('inputmode')
      stillRecording()
      act(() => recognitionInstances[0].onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      expect(box()).toHaveValue('我覺得')
    })
  })

  test('a late result after sending does not refill the emptied box', async () => {
    const recognition = await startDictation()
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('這是我的理由。') }))
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
    await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue(''))
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('這是我的理由。再多一點') }))
    expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('')
  })

  describe('the cursor follows the words', () => {
    function pointer(fine: boolean) {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: (query: string) => ({ matches: fine && query === '(pointer: fine)', media: query, addEventListener() {}, removeEventListener() {} }),
      })
    }
    afterEach(() => { Reflect.deleteProperty(window, 'matchMedia') })
    const box = () => screen.getByLabelText('回答蘇格拉底') as HTMLTextAreaElement

    test('with a mouse, pressing the microphone puts the cursor at the end of the box and it stays there as words come', async () => {
      pointer(true)
      const recognition = await startDictation()
      expect(box()).toHaveFocus()
      act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺得要看') }))
      expect(box()).toHaveFocus()
      expect(box().selectionStart).toBe(box().value.length)
      act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺得要看情況') }))
      expect(box().selectionStart).toBe('我覺得要看情況'.length)
    })

    test('ending dictation leaves the cursor in the box', async () => {
      pointer(true)
      await startDictation()
      fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
      expect(box()).toHaveFocus()
    })

    test('on a touch screen the cursor shows too, but the keyboard stays down while dictating', async () => {
      pointer(false)
      const recognition = await startDictation()
      expect(box()).toHaveFocus()
      // inputmode=none keeps the on-screen keyboard from rising over the dictation.
      expect(box()).toHaveAttribute('inputmode', 'none')
      act(() => recognition.onresult?.({ resultIndex: 0, results: results('我覺得要看') }))
      expect(box()).toHaveFocus()
      expect(box().selectionStart).toBe('我覺得要看'.length)
    })

    test('on a touch screen the keyboard works again once dictation ends', async () => {
      pointer(false)
      await startDictation()
      fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
      expect(box()).not.toHaveAttribute('inputmode')
      expect(box()).toHaveFocus()
    })

    test('with a mouse the box never gets inputmode=none', async () => {
      pointer(true)
      await startDictation()
      expect(box()).not.toHaveAttribute('inputmode')
    })
  })

  // Chrome ends a continuous session by itself after roughly 40-60 seconds (and after a stretch of
  // silence, e.g. while the student types). The microphone must not look or act stopped: only the
  // student's own second press ends dictation.
  describe('the browser ends the session by itself', () => {
    let now = 1_000_000
    beforeEach(() => { now = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => now) })
    const pass = (seconds: number) => { now += seconds * 1000 }
    const spoken = (...sentences: Array<[string, boolean]>) =>
      sentences.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
    const box = () => screen.getByLabelText('回答蘇格拉底') as HTMLTextAreaElement

    test('after a minute of dictation it listens again by itself and the button still says recording', async () => {
      const recognition = await startDictation()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      pass(55)
      act(() => recognition.onend?.())
      expect(recognition.starts).toBe(2)
      expect(screen.getByRole('button', { name: '停止錄音' })).toHaveAttribute('aria-pressed', 'true')
      expect(screen.getByText('正在聽…說完請再按一次麥克風結束。')).toBeInTheDocument()
      expect(document.querySelector('.solo-composer__voice-note')).toBeNull()
    })

    test('a new session starts counting sentences from the beginning without overwriting the earlier text', async () => {
      const recognition = await startDictation()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      pass(55)
      act(() => recognition.onend?.())
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第二句', false]) }))
      expect(box()).toHaveValue('第一句。第二句')
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第二句。', true], ['第三句', false]) }))
      expect(box()).toHaveValue('第一句。第二句。第三句')
    })

    test('a stretch of silence (the student is typing) ends the session; it listens again too', async () => {
      const recognition = await startDictation()
      pass(9)
      act(() => recognition.onerror?.({ error: 'no-speech' }))
      expect(screen.getByRole('button', { name: '停止錄音' })).toBeInTheDocument()
      act(() => recognition.onend?.())
      expect(recognition.starts).toBe(2)
      expect(screen.getByRole('button', { name: '停止錄音' })).toHaveAttribute('aria-pressed', 'true')
      expect(document.querySelector('.solo-composer__voice-note')).toBeNull()
    })

    test('pressing the button after a restart really stops it, and it does not start again', async () => {
      const recognition = await startDictation()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      pass(55)
      act(() => recognition.onend?.())
      fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
      expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
      expect(recognition.starts).toBe(2)
    })

    test('a restarted session that dies at once is tried again after a short wait, not given up on', async () => {
      const recognition = await startDictation()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      act(() => recognition.onend?.())
      expect(recognition.starts).toBe(2)
      // the new session dies straight away (the browser had not let go of the microphone yet)
      act(() => recognition.onend?.())
      expect(screen.getByRole('button', { name: '停止錄音' })).toHaveAttribute('aria-pressed', 'true')
      await waitFor(() => expect(recognition.starts).toBe(3))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第二句', false]) }))
      expect(box()).toHaveValue('第一句。第二句')
    })

    test('pressing stop while it waits to try again stops it for good', async () => {
      const recognition = await startDictation()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      act(() => recognition.onend?.())
      act(() => recognition.onend?.())
      fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
      expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
      await new Promise(resolve => setTimeout(resolve, 600))
      expect(recognition.starts).toBe(2)
    })

    test('a session that keeps dying at once is given up on, and it says so instead of going quiet', async () => {
      const recognition = await startDictation()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['第一句。', true]) }))
      for (let i = 0; i < 6; i++) act(() => recognition.onend?.())
      expect(recognition.starts).toBeLessThan(5)
      expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
      expect(document.querySelector('.solo-composer__voice-note')).toHaveTextContent('語音輸入中斷了')
    })

    test('an input method that never reported its end does not hold the spoken words back for good', async () => {
      const recognition = await startDictation()
      fireEvent.compositionStart(box())
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      expect(box()).toHaveValue('')
      // the box lost focus (or the next keystroke said no composition is going on): no end event came
      fireEvent.blur(box())
      await waitFor(() => expect(box()).toHaveValue('我覺得'))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得要看', false]) }))
      expect(box()).toHaveValue('我覺得要看')
    })

    test('a real error such as a blocked microphone still stops it and says why', async () => {
      const recognition = await startDictation()
      pass(30)
      act(() => recognition.onerror?.({ error: 'not-allowed' }))
      act(() => recognition.onend?.())
      expect(recognition.starts).toBe(1)
      expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
      expect(document.querySelector('.solo-composer__voice-note')).toHaveTextContent('麥克風沒有被允許')
    })
  })

  test('sending while it is still listening ends dictation, so later words do not land after the send', async () => {
    const recognition = await startDictation()
    act(() => recognition.onresult?.({ resultIndex: 0, results: results('這是我的理由。') }))
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
    expect(await screen.findByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
  })
})

// An iPhone cannot start dictation again soon after it ended: the new recognizer reports that it
// started and that audio began, then hears nothing for about 45 seconds (measured on iOS 18, 2026-12;
// reloading the page does not help). One that is never ended keeps listening, so there the
// microphone stays open until the student leaves the conversation: a send does not end it and the
// microphone button only pauses it.
describe('on an iPhone the microphone stays open (#283)', () => {
  const asIPhone = () => Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
  })
  afterEach(() => { Reflect.deleteProperty(navigator, 'userAgent') })
  const spoken = (...sentences: Array<[string, boolean]>) =>
    sentences.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal }))
  const box = () => screen.getByLabelText('回答蘇格拉底') as HTMLTextAreaElement
  const settle = async () => { for (let i = 0; i < 12; i++) await act(async () => { await Promise.resolve() }) }

  async function listen(post: () => unknown = () => ({ ...savedTurn }), iPhone = true) {
    if (iPhone) asIPhone()
    enableSpeechRecognition()
    const calls = mockApi({
      'GET /auth/me': signedIn,
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': post,
    })
    const view = render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
      <AuthProvider><AppRoutes /><Where /></AuthProvider>
    </MemoryRouter>)
    await settle()
    fireEvent.click(screen.getByRole('button', { name: '用說的' }))
    return { recognition: recognitionInstances[0], calls, view }
  }

  describe('a send', () => {
    test('a send while the last sentence is still being spoken: its later punctuation does not land in the emptied box', async () => {
      const { recognition } = await listen()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得可以', false]) }))
      fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得可以。', true]) }))
      expect(box()).toHaveValue('')
    })

    test('leaves the recognizer open: the sent words leave the box and the next ones go into the empty box', async () => {
      const { recognition, calls } = await listen()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['這是我的理由。', true]) }))
      expect(box()).toHaveValue('這是我的理由。')
      fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      expect(recognition.stops).toBe(0)
      expect(screen.getByRole('button', { name: '暫停聽寫' })).toHaveAttribute('aria-pressed', 'true')
      // the browser reports everything since it started, the sent sentence included
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['這是我的理由。', true], ['再說下一句。', false]) }))
      expect(box()).toHaveValue('再說下一句。')
      expect(calls.filter(call => call.key.startsWith('POST'))).toEqual([
        { key: 'POST /solo/attempts/attempt-1/send_message', body: { text: '這是我的理由。', send_id: expect.any(String) } },
      ])
    })

    test('a sentence still being spoken at the send is not sent twice: only what comes after it is kept', async () => {
      const { recognition } = await listen()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得', false]) }))
      fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
      await waitFor(() => expect(box()).toHaveValue(''))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['我覺得要看情況', false]) }))
      expect(box()).toHaveValue('要看情況')
    })

    test('words heard while the message is on its way wait, then go into the emptied box', async () => {
      let finish: (value: unknown) => void = () => undefined
      const pending = new Promise(resolve => { finish = resolve })
      const { recognition } = await listen(() => pending)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['這是我的理由。', true]) }))
      fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
      expect(box()).toBeDisabled()
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['這是我的理由。', true], ['接著說的。', false]) }))
      expect(box()).toHaveValue('這是我的理由。')
      await act(async () => { finish({ ...savedTurn }); await pending })
      await waitFor(() => expect(box()).toHaveValue('接著說的。'))
      expect(recognition.stops).toBe(0)
    })

    test('on a computer, sending still ends dictation', async () => {
      const { recognition } = await listen(() => ({ ...savedTurn }), false)
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['這是我的理由。', true]) }))
      fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
      expect(await screen.findByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
      expect(recognition.stops).toBe(1)
    })
  })

  describe('the microphone button pauses and resumes, it does not end the microphone', () => {
    test('pressing it pauses: the microphone stays open, the words heard meanwhile are dropped', async () => {
      const { recognition } = await listen()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['先說這一句。', true]) }))
      fireEvent.click(screen.getByRole('button', { name: '暫停聽寫' }))
      expect(recognition.stops).toBe(0)
      expect(screen.getByRole('button', { name: '繼續聽寫' })).toHaveAttribute('aria-pressed', 'false')
      expect(document.querySelector('.solo-composer__voice-paused')).toHaveTextContent('麥克風仍然開著')
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['先說這一句。', true], ['這句暫停時說的。', true]) }))
      expect(box()).toHaveValue('先說這一句。')
    })

    test('resuming takes only what is said after it: not the words from the pause', async () => {
      const { recognition } = await listen()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['先說這一句。', true]) }))
      fireEvent.click(screen.getByRole('button', { name: '暫停聽寫' }))
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['先說這一句。', true], ['這句暫停時說的。', true]) }))
      fireEvent.click(screen.getByRole('button', { name: '繼續聽寫' }))
      expect(screen.getByRole('button', { name: '暫停聽寫' })).toHaveAttribute('aria-pressed', 'true')
      act(() => recognition.onresult?.({ resultIndex: 2, results: spoken(['先說這一句。', true], ['這句暫停時說的。', true], ['繼續後說的。', false]) }))
      expect(box()).toHaveValue('先說這一句。繼續後說的。')
    })

    test('a sentence still being spoken at the resume is not taken in, only its continuation', async () => {
      const { recognition } = await listen()
      fireEvent.click(screen.getByRole('button', { name: '暫停聽寫' }))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['暫停時說到一半', false]) }))
      fireEvent.click(screen.getByRole('button', { name: '繼續聽寫' }))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['暫停時說到一半又接著說', false]) }))
      expect(box()).toHaveValue('又接著說')
    })

    test('the punctuation a sentence still being spoken at the resume gets later does not land in the box', async () => {
      const { recognition } = await listen()
      fireEvent.click(screen.getByRole('button', { name: '暫停聽寫' }))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['暫停時說到一半', false]) }))
      fireEvent.click(screen.getByRole('button', { name: '繼續聽寫' }))
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['暫停時說到一半。', true]) }))
      expect(box()).toHaveValue('')
      act(() => recognition.onresult?.({ resultIndex: 1, results: spoken(['暫停時說到一半。', true], ['新的一句', false]) }))
      expect(box()).toHaveValue('新的一句')
    })

    test('the microphone is only closed by leaving the conversation', async () => {
      const { recognition, view } = await listen()
      fireEvent.click(screen.getByRole('button', { name: '暫停聽寫' }))
      fireEvent.click(screen.getByRole('button', { name: '繼續聽寫' }))
      expect(recognition.stops).toBe(0)
      view.unmount()
      expect(recognition.stops).toBe(1)
    })

    test('on a computer the second press still ends dictation', async () => {
      const { recognition } = await listen(() => ({ ...savedTurn }), false)
      fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
      expect(recognition.stops).toBe(1)
      expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
    })
  })

  // After a normal end the iPhone does not give the microphone back for about 45 seconds (logs
  // 2026-12-14: a press 1-2 s after a stop heard nothing, and 40 s later the browser reported
  // audio-capture; a press 47 s after the stop worked at once). So the button waits instead.
  describe('after the system ended it, the microphone cannot be pressed again at once', () => {
    const note = () => document.querySelector('.solo-composer__voice-cooling')
    beforeEach(() => { jest.useFakeTimers() })

    test('the button is off and says how long it takes', async () => {
      const { recognition } = await listen()
      act(() => recognition.onresult?.({ resultIndex: 0, results: spoken(['說了一句。', true]) }))
      act(() => recognition.onend?.())
      expect(screen.getByRole('button', { name: '用說的' })).toBeDisabled()
      expect(note()).toHaveTextContent('50 秒')
      act(() => { jest.advanceTimersByTime(20_000) })
      expect(note()).toHaveTextContent('30 秒')
    })

    test('the button works again after the wait, and then it listens', async () => {
      const { recognition } = await listen()
      act(() => recognition.onend?.())
      act(() => { jest.advanceTimersByTime(49_000) })
      expect(screen.getByRole('button', { name: '用說的' })).toBeDisabled()
      act(() => { jest.advanceTimersByTime(1_000) })
      expect(screen.getByRole('button', { name: '用說的' })).toBeEnabled()
      expect(note()).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '用說的' }))
      expect(recognitionInstances).toHaveLength(2)
      expect(recognitionInstances[1].starts).toBe(1)
      expect(recognition.starts).toBe(1)
    })

    test('leaving the conversation starts the wait for the next one too', async () => {
      const first = await listen()
      first.view.unmount()
      await listen()
      expect(recognitionInstances).toHaveLength(1)
      expect(screen.getByRole('button', { name: '用說的' })).toBeDisabled()
      expect(note()).toHaveTextContent('50 秒')
    })

    test('a session that ended with an error gives the microphone back at once', async () => {
      const { recognition } = await listen()
      act(() => recognition.onerror?.({ error: 'audio-capture' }))
      act(() => recognition.onend?.())
      expect(screen.getByRole('button', { name: '用說的' })).toBeEnabled()
      expect(note()).toBeNull()
    })

    // Locking the phone or switching to another app takes the microphone away: the recognizer goes
    // on looking alive (the button says listening) but hears nothing, and for a good while after
    // coming back (logs 2026-12-15: starts 9 and 13 s after the unlock were silent).
    describe('when the page is hidden (screen lock, another app)', () => {
      const visibility = (state: 'hidden' | 'visible') => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
        document.dispatchEvent(new Event('visibilitychange'))
      }
      afterEach(() => { Reflect.deleteProperty(document, 'visibilityState') })

      test('the listening ends at once instead of staying on while it hears nothing', async () => {
        const { recognition } = await listen()
        act(() => visibility('hidden'))
        expect(recognition.stops).toBe(1)
        expect(screen.getByRole('button', { name: '用說的' })).toHaveAttribute('aria-pressed', 'false')
      })

      test('coming back, the student is told, and has to wait before pressing the microphone', async () => {
        const { recognition } = await listen()
        act(() => visibility('hidden'))
        act(() => { jest.advanceTimersByTime(10_000) })
        act(() => visibility('visible'))
        expect(screen.getByRole('button', { name: '用說的' })).toBeDisabled()
        expect(note()).toHaveTextContent('50 秒')
        expect(document.querySelector('.solo-composer__voice-note')).toHaveTextContent('離開畫面')
        act(() => { jest.advanceTimersByTime(50_000) })
        expect(screen.getByRole('button', { name: '用說的' })).toBeEnabled()
        fireEvent.click(screen.getByRole('button', { name: '用說的' }))
        expect(recognitionInstances).toHaveLength(2)
        expect(recognition.stops).toBe(1)
      })

      test('a paused microphone is open all the same, so it ends too', async () => {
        const { recognition } = await listen()
        fireEvent.click(screen.getByRole('button', { name: '暫停聽寫' }))
        act(() => visibility('hidden'))
        expect(recognition.stops).toBe(1)
      })

      test('when nothing was listening there is no wait to start', async () => {
        const { recognition } = await listen()
        act(() => recognition.onerror?.({ error: 'audio-capture' }))
        act(() => recognition.onend?.())
        act(() => visibility('hidden'))
        act(() => visibility('visible'))
        expect(screen.getByRole('button', { name: '用說的' })).toBeEnabled()
        expect(note()).toBeNull()
      })

      test('on a computer nothing happens', async () => {
        const { recognition } = await listen(() => ({ ...savedTurn }), false)
        act(() => visibility('hidden'))
        act(() => visibility('visible'))
        expect(recognition.stops).toBe(0)
        expect(screen.getByRole('button', { name: '停止錄音' })).toBeInTheDocument()
        expect(note()).toBeNull()
      })
    })

    test('on a computer there is no wait', async () => {
      const { recognition } = await listen(() => ({ ...savedTurn }), false)
      fireEvent.click(screen.getByRole('button', { name: '停止錄音' }))
      expect(recognition.stops).toBe(1)
      expect(screen.getByRole('button', { name: '用說的' })).toBeEnabled()
      expect(note()).toBeNull()
    })
  })
})

describe('after the tutor replies the cursor goes back to the box (#271)', () => {
  const replied = {
    ...dialogueAttempt,
    messages: [
      ...dialogueAttempt.messages,
      { id: 'm-3', scenario_index: 0, role: 'student', text: '我覺得沒有行動也算一種選擇。', created_at: 3 },
      { id: 'm-4', scenario_index: 0, role: 'tutor', text: '那責任來自哪裡？', created_at: 4 },
    ],
  }
  async function sendAndReply() {
    let finish: (value: unknown) => void = () => undefined
    const pending = new Promise(resolve => { finish = resolve })
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': () => pending,
    })
    fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '我覺得沒有行動也算一種選擇。' } })
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
    expect(screen.getByLabelText('回答蘇格拉底')).toBeDisabled()
    await act(async () => { finish(replied); await pending })
    await screen.findByText('那責任來自哪裡？')
    return screen.getByLabelText('回答蘇格拉底')
  }
  function pointer(fine: boolean) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({ matches: fine && query === '(pointer: fine)', media: query, addEventListener() {}, removeEventListener() {} }),
    })
  }
  afterEach(() => { Reflect.deleteProperty(window, 'matchMedia') })

  test('with a mouse, the box has the cursor again and the student can type at once', async () => {
    pointer(true)
    const input = await sendAndReply()
    expect(input).toBeEnabled()
    expect(input).toHaveFocus()
  })

  test('on a touch screen the keyboard is not brought up by itself', async () => {
    pointer(false)
    const input = await sendAndReply()
    expect(input).toBeEnabled()
    expect(input).not.toHaveFocus()
  })

  test('a reply does not pull the cursor away from another field the student moved to', async () => {
    pointer(true)
    const other = document.createElement('input')
    document.body.appendChild(other)
    try {
      let finish: (value: unknown) => void = () => undefined
      const pending = new Promise(resolve => { finish = resolve })
      renderPage({
        'GET /solo/activities/a-1': activity,
        'GET /solo/attempts/attempt-1': dialogueAttempt,
        'POST /solo/attempts/attempt-1/send_message': () => pending,
      })
      fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '我想一想。' } })
      fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
      other.focus()
      await act(async () => { finish(replied); await pending })
      await screen.findByText('那責任來自哪裡？')
      expect(other).toHaveFocus()
    } finally {
      other.remove()
    }
  })

  test('opening the page does not focus the box by itself', async () => {
    pointer(true)
    renderPage({ 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': dialogueAttempt })
    expect(await screen.findByLabelText('回答蘇格拉底')).not.toHaveFocus()
  })
})

test('with voice mode on, the Socrates sphere card sits in the left column next to the typing composer', async () => {
  mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': attempt })
  render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
    <PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <AuthProvider><AppRoutes /><Where /></AuthProvider>
    </PublicConfigProvider>
  </MemoryRouter>)
  await screen.findByRole('textbox', { name: '你的回答' })
  const start = within(document.querySelector<HTMLElement>('.solo-question')!).getByRole('button', { name: '開始語音模式' })
  expect(start.closest('.solo-question')).not.toBeNull()
  expect(screen.queryByRole('button', { name: '語音模式' })).toBeNull()
  expect(screen.getByRole('textbox', { name: '你的回答' })).toBeInTheDocument()
})

// Fizzy 12/08：電腦版情境確認卡比照 #282，接在對話後面、整欄一起捲；卡片出現時停在蘇格拉底的提問，
// 不拉到最底；語音模式的狀態列在卡片下方。
describe('the scenario viewpoint card on desktop', () => {
  let shown: Element[]
  let scrolledTo: Element[]
  beforeEach(() => {
    shown = []
    scrolledTo = []
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value(this: Element) { shown.push(this) },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
      configurable: true,
      value(this: Element) { scrolledTo.push(this) },
    })
  })
  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
    Reflect.deleteProperty(window, 'AudioContext')
    Reflect.deleteProperty(navigator, 'mediaDevices')
  })

  test('stops at Socrates asking about the card when it appears, instead of the bottom', async () => {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': confirmingAttempt,
    })

    const ask = (await screen.findByText('我試著整理你的想法，這樣說對嗎？')).closest('article')!
    await waitFor(() => expect(shown).toContain(ask))
    expect(shown.every(element => element === ask)).toBe(true)
    expect(scrolledTo).toHaveLength(0)
  })

  function requestMicrophone() {
    ;(window as unknown as { AudioContext: unknown }).AudioContext = class {
      resume() { return Promise.resolve() }
      close() { return Promise.resolve() }
    }
    // The microphone is still being asked for: voice is on (connecting) and nothing else is needed.
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise(() => undefined) },
    })
  }

  test('輸入框語音在送出中停用，收到回覆後可直接開始全螢幕', async () => {
    requestMicrophone()
    let finish!: (view: typeof dialogueAttempt) => void
    const pending = new Promise<typeof dialogueAttempt>(resolve => { finish = resolve })
    mockApi({
      'GET /auth/me': signedIn,
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': attempt,
      'POST /solo/attempts/attempt-1/send_message': () => pending,
    })
    render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
      <PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
        <AuthProvider><AppRoutes /></AuthProvider>
      </PublicConfigProvider>
    </MemoryRouter>)
    const input = await screen.findByRole('textbox', { name: '你的回答' })
    const composer = within(input.closest<HTMLElement>('.solo-composer')!)
    const start = () => composer.getByRole('button', { name: '開始語音模式' })
    expect(start()).toBeEnabled()
    fireEvent.change(input, { target: { value: '不拉' } })
    fireEvent.click(composer.getByRole('button', { name: '送出回答' }))
    expect(start()).toBeDisabled()
    await act(async () => { finish(dialogueAttempt); await pending })
    expect(start()).toBeEnabled()
    fireEvent.click(start())
    expect(screen.getByRole('dialog', { name: '語音模式' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('button', { name: '切換回文字模式' })).toBeInTheDocument()
  })

  test('in voice mode the status bar comes after the card, not between the dialogue and the card', async () => {
    requestMicrophone()
    mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': confirmingAttempt })
    render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
      <PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
        <AuthProvider><AppRoutes /><Where /></AuthProvider>
      </PublicConfigProvider>
    </MemoryRouter>)

    const [start] = await screen.findAllByRole('button', { name: '開始語音模式' })
    expect(start.closest('.solo-question')).not.toBeNull()
    expect(document.querySelector('.solo-composer__voice-mode')).toBeNull()
    await act(async () => { fireEvent.click(start) })
    const bar = screen.getByRole('button', { name: '切換回文字模式' }).closest('.solo-composer')!
    const card = screen.getByRole('region', { name: '我試著整理你的想法，這樣說對嗎？' })
    const ask = screen.getByText('我試著整理你的想法，這樣說對嗎？').closest('article')!
    expect(ask.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(card.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('the attempt id carried over from the activity page', () => {
  const created = attempt
  const studentMessage = (text: string) => ({ id: 'm-1', scenario_index: 0, role: 'student', text, created_at: 1 })
  // 舊版把 POST 的回應整份放進 history state；重新整理、上一頁會原封不動帶回來
  const staleEntry = { pathname: '/learn/activities/a-1/dialogue', state: { attemptId: 'attempt-1', initialAttempt: created } }

  test('reload/back with the creation response still in history state shows what the server has now', async () => {
    mockApi({
      'GET /auth/me': signedIn,
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': { ...created, messages: [studentMessage('我會拉下拉桿。')] },
    })
    render(<MemoryRouter initialEntries={[staleEntry]}>
      <AuthProvider><AppRoutes /><Where /></AuthProvider>
    </MemoryRouter>)
    expect(await screen.findByText('我會拉下拉桿。')).toBeInTheDocument()
  })

  test('a reply still pending on the server is polled even with the creation response in history state', async () => {
    jest.useFakeTimers()
    let reads = 0
    mockApi({
      'GET /auth/me': signedIn,
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': () => {
        reads += 1
        return reads === 1 ? savedTurn : { ...savedTurn, state: 'answering', available_actions: ['send_message'] }
      },
    })
    render(<MemoryRouter initialEntries={[staleEntry]}>
      <AuthProvider><AppRoutes /><Where /></AuthProvider>
    </MemoryRouter>)

    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(reads).toBe(1)
    expect(screen.getByText('我覺得沒有行動也算一種選擇。')).toBeInTheDocument()
    await act(async () => { jest.advanceTimersByTime(3000); await Promise.resolve(); await Promise.resolve() })
    expect(reads).toBe(2)
  })

  test('the attempt is read together with the activity, not after it', async () => {
    let releaseActivity: () => void = () => {}
    const calls = mockApi({
      'GET /auth/me': signedIn,
      'GET /solo/activities/a-1': () => new Promise(resolve => { releaseActivity = () => resolve(activity) }),
      'GET /solo/attempts/attempt-1': attempt,
    })
    render(<MemoryRouter initialEntries={[{ pathname: '/learn/activities/a-1/dialogue', state: { attemptId: 'attempt-1' } }]}>
      <AuthProvider><AppRoutes /><Where /></AuthProvider>
    </MemoryRouter>)

    await waitFor(() => expect(calls.map(call => call.key)).toContain('GET /solo/attempts/attempt-1'))
    await act(async () => { releaseActivity() })
    expect(await screen.findByText(/小華，先讀一讀黑板上的情境/)).toBeInTheDocument()
    expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(1)
  })

  test('an attempt id in history that is gone does not send the student home before the activity answers', async () => {
    let releaseActivity: () => void = () => {}
    mockApi({
      'GET /auth/me': signedIn,
      'GET /solo/activities/a-1': () => new Promise(resolve => { releaseActivity = () => resolve(activity) }),
      'GET /solo/attempts/attempt-old': () => { throw new ApiError(404, 'SOLO_ATTEMPT_NOT_FOUND') },
      'GET /solo/attempts/attempt-1': attempt,
    })
    render(<MemoryRouter initialEntries={[{ pathname: '/learn/activities/a-1/dialogue', state: { attemptId: 'attempt-old' } }]}>
      <AuthProvider><AppRoutes /><Where /></AuthProvider>
    </MemoryRouter>)

    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(screen.getByTestId('where')).toHaveTextContent('/learn/activities/a-1/dialogue')
    await act(async () => { releaseActivity() })
    expect(await screen.findByText(/小華，先讀一讀黑板上的情境/)).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent('/learn/activities/a-1/dialogue')
  })
})

// On a phone 老師的資料／查一查 sit in the answer box; where there is no answer box (確認想法, 回顧,
// 最後反思) they stand on their own below the conversation, never gone. Not inside it: the card's
// buttons stick to the bottom of that scrolling area, and 不太對 was covered by a second row there.
describe('on a phone the 老師的資料／查一查 buttons are there in every stage', () => {
  afterEach(() => { Reflect.deleteProperty(window, 'matchMedia') })

  test.each([
    ['answering', () => dialogueAttempt, true],
    ['確認想法', () => confirmingAttempt, false],
    ['回顧', () => reviewAttempt, false],
    ['最後反思', () => reflectingAttempt, false],
  ])('%s', async (_, view, inComposer) => {
    onPhone()
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': view(),
      'GET /activities/a-1/materials': { items: [] },
      'GET /solo/activities/a-1/searches': { limit: 20, used: 0, available: true, items: [] },
    })
    const docks = await screen.findAllByRole('group', { name: '老師的資料與查一查' })
    expect(docks).toHaveLength(1)
    expect(within(docks[0]).getByRole('button', { name: /老師的資料/ })).toBeInTheDocument()
    expect(within(docks[0]).getByRole('button', { name: '查一查' })).toBeInTheDocument()
    const slot = docks[0].parentElement!
    expect(slot).toHaveClass('solo-dock-slot')
    expect(slot.parentElement!.classList.contains('solo-composer')).toBe(inComposer)
    if (!inComposer) {
      expect(slot.closest('.solo-conversation')).toBeNull()
      expect(slot.closest('.solo-dialogue__columns')).not.toBeNull()
    }
  })

  test('opening it in 確認想法 brings up the sheet', async () => {
    onPhone()
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': confirmingAttempt,
      'GET /activities/a-1/materials': { items: [] },
      'GET /solo/activities/a-1/searches': { limit: 20, used: 0, available: true, items: [] },
    })
    const dock = await screen.findByRole('group', { name: '老師的資料與查一查' })
    fireEvent.click(within(dock).getByRole('button', { name: /老師的資料/ }))
    expect(await screen.findByRole('dialog', { name: '老師的資料與查一查' })).toBeInTheDocument()
  })
})

test('cut off right after sending, for a while: once back, the message that arrived leaves the box and is no failure', async () => {
  let online = true
  let stored = false
  const down = () => new ApiError(0, 'Network Error')
  const calls = await sendFrom({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => {
      if (!online) throw down()
      return stored ? { ...dialogueAttempt, messages: [...dialogueAttempt.messages,
        { id: 'm-3', scenario_index: 0, role: 'student', text: '斷線前其實送到了。', created_at: 3 },
        { id: 'm-4', scenario_index: 0, role: 'tutor', text: '我收到了。', created_at: 4 }] } : dialogueAttempt
    },
    'POST /solo/attempts/attempt-1/send_message': () => { stored = true; online = false; throw down() },
  }, '斷線前其實送到了。')
  expect(await screen.findByRole('alert')).toHaveTextContent('連不上伺服器，請檢查網路連線後再試。')
  expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue('斷線前其實送到了。')

  online = true
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(await screen.findByText('我收到了。')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue(''))
  expect(calls.filter(call => call.key.startsWith('POST'))).toHaveLength(1)
})

describe('cut off, and the read after it is never answered', () => {
  const SAID = '這句沒有回音。'
  const REPLY = '我收到了。'
  const arrivedView = { ...dialogueAttempt, messages: [...dialogueAttempt.messages,
    { id: 'm-3', scenario_index: 0, role: 'student', text: SAID, created_at: 3 },
    { id: 'm-4', scenario_index: 0, role: 'tutor', text: REPLY, created_at: 4 }] }
  const box = () => screen.getByLabelText('回答蘇格拉底')
  const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
  const send = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: '送出回答' })) })

  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })

  /** Sends SAID and loses the answer. From then on every read waits in `reads` until answered:
   * first the one right after, then the saved check a second into the send, then one every 3 s. */
  async function cut(second: () => unknown = () => { throw new ApiError(0, 'Network Error') }) {
    const reads: ((view: unknown) => void)[] = []
    let sends = 0
    const calls = renderPageWithCalls({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': () => sends === 0 ? dialogueAttempt : new Promise(resolve => { reads.push(resolve) }),
      'POST /solo/attempts/attempt-1/send_message': () => { sends += 1; if (sends === 1) throw new ApiError(0, 'Network Error'); return second() },
    })
    await pass(0)
    fireEvent.change(box(), { target: { value: SAID } })
    await send()
    expect(reads).toHaveLength(1)
    return { reads, posts: () => calls.filter(call => call.key.startsWith('POST')) }
  }

  test('after ten seconds the box can be used again, with the text and the error', async () => {
    const { reads } = await cut()
    await pass(9_900)
    expect(box()).toBeDisabled()
    await pass(200)
    expect(box()).toBeEnabled()
    expect(box()).toHaveValue(SAID)
    expect(screen.getByRole('alert')).toHaveTextContent('連不上伺服器，請檢查網路連線後再試。')
    // The request is ended too: unanswered ones would use up the browser's connections.
    const aborted = jest.mocked(api).mock.calls.filter(call => call[3]?.aborted)
    expect(aborted).toHaveLength(1)
    // Its answer comes after all: dropped, the reads that follow tell.
    await act(async () => { reads[0]({ ...dialogueAttempt, messages: [] }) })
    expect(screen.getByText('站在旁邊不行動，也是一種選擇嗎？')).toBeInTheDocument()
    expect(box()).toHaveValue(SAID)
  })

  test('a later read that is answered picks it up, though the one before it was not: stored once, no failure', async () => {
    const { reads, posts } = await cut()
    await pass(10_000)
    await pass(6_000)
    expect(reads).toHaveLength(4)
    await act(async () => { reads[3](arrivedView) })
    expect(screen.getByText(REPLY)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(box()).toHaveValue('')
    expect(posts()).toHaveLength(1)
    // The older read answers last, from before the message: the newer view stays, and nothing asks on.
    await act(async () => { reads[2](dialogueAttempt) })
    await pass(9_000)
    expect(screen.getByText(REPLY)).toBeInTheDocument()
    expect(reads).toHaveLength(4)
  })

  test('sent again meanwhile, an old read cannot take the page back', async () => {
    let reply: (view: unknown) => void = () => undefined
    const { reads, posts } = await cut(() => new Promise(resolve => { reply = resolve }))
    await pass(10_000)
    await pass(3_000)
    expect(reads).toHaveLength(3)
    await send()
    // Neither the read every 3 s nor the first send's saved check.
    const old = { ...dialogueAttempt, state: 'awaiting_tutor', messages: ['a', 'b', 'c'].map(id => ({ id, scenario_index: 0, role: 'student', text: '舊的畫面', created_at: 1 })), available_actions: [] }
    await act(async () => { reads[2](old); reads[1](old) })
    expect(screen.queryByText('舊的畫面')).toBeNull()
    expect(screen.getByText('站在旁邊不行動，也是一種選擇嗎？')).toBeInTheDocument()
    await act(async () => { reply(arrivedView) })
    expect(screen.getByText(REPLY)).toBeInTheDocument()
    expect(box()).toHaveValue('')
    // The same sentence under the same id: the server keeps it once.
    const ids = posts().map(call => (call.body as { send_id: string }).send_id)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
  })

  test('the reply itself may take longer than that', async () => {
    renderPage({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => undefined),
    })
    await pass(0)
    fireEvent.change(box(), { target: { value: SAID } })
    await send()
    await pass(60_000)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('正在想你說的話…')).toBeInTheDocument()
  })
})

test('a message that never arrived stays after the connection is back, and goes again under the same id', async () => {
  let online = false
  const ids: unknown[] = []
  let next = 0
  jest.spyOn(crypto, 'randomUUID').mockImplementation(() => `id-${++next}` as ReturnType<typeof crypto.randomUUID>)
  await sendFrom({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => { if (!online && ids.length) throw new ApiError(0, 'Network Error'); return dialogueAttempt },
    'POST /solo/attempts/attempt-1/send_message': (body: { send_id?: string }) => { ids.push(body.send_id); throw new ApiError(0, 'Network Error') },
  }, '這句真的沒送到。')
  await screen.findByRole('alert')
  online = true
  await act(async () => { window.dispatchEvent(new Event('online')) })
  expect(screen.getByRole('alert')).toBeInTheDocument()
  const box = screen.getByLabelText('回答蘇格拉底')
  expect(box).toHaveValue('這句真的沒送到。')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '送出回答' })) })
  await waitFor(() => expect(ids).toEqual(['id-1', 'id-1']))
  jest.mocked(crypto.randomUUID).mockRestore()
})

test('opened over plain http, where crypto.randomUUID does not exist, a message is still sent', async () => {
  const before = globalThis.crypto
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) } })
  try {
    const calls = await sendFrom({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': dialogueAttempt,
      'POST /solo/attempts/attempt-1/send_message': { ...dialogueAttempt, messages: [...dialogueAttempt.messages,
        { id: 'm-3', scenario_index: 0, role: 'student', text: '區網也要能送。', created_at: 3 }] },
    }, '區網也要能送。')
    expect(calls.find(call => call.key.startsWith('POST'))?.body).toEqual({ text: '區網也要能送。', send_id: '07'.repeat(16) })
    await waitFor(() => expect(screen.getByLabelText('回答蘇格拉底')).toHaveValue(''))
    expect(screen.getByText('區網也要能送。', { selector: 'p' })).toBeInTheDocument()
  } finally {
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: before })
  }
})

describe('cut off while sending, from every box the student writes in', () => {
  const down = () => new ApiError(0, 'Network Error')
  const SAID = '其實我更在意誰該負責。'
  const student = (extra: Record<string, unknown> = {}) => ({ id: 'm-new', scenario_index: 0, role: 'student', text: SAID, created_at: 9, ...extra })
  const tutor = (extra: Record<string, unknown> = {}) => ({ id: 'm-reply', scenario_index: 0, role: 'tutor', text: '我收到了。', created_at: 10, ...extra })
  const talking = { ...reflectingAttempt, state: 'talking_after_summary', final_digest: null, final_status: 'confirmed', available_actions: ['talk_after_summary'],
    messages: [...reflectingAttempt.messages, { id: 'm-a', scenario_index: 0, role: 'student', text: '再聊一下', created_at: 5, after_summary: true }] }

  /** Sends from the box labelled `label` and loses the connection with the answer; `back` brings it
   * back, with the attempt as the server has it by then. */
  async function cutOff(action: string, before: object, stored: object | null, label: string, send: string, open?: () => Promise<void>) {
    let cut = false
    let online = true
    const calls = renderPageWithCalls({
      'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': () => { if (!online) throw down(); return cut && stored ? stored : before },
      [`POST /solo/attempts/attempt-1/${action}`]: () => { cut = true; online = false; throw down() },
    })
    await open?.()
    fireEvent.change(await screen.findByLabelText(label), { target: { value: SAID } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: send })) })
    expect(await screen.findByRole('alert')).toHaveTextContent('連不上伺服器，請檢查網路連線後再試。')
    expect(screen.getByLabelText(label)).toHaveValue(SAID)
    online = true
    await act(async () => { window.dispatchEvent(new Event('online')) })
    return calls.filter(call => call.key.startsWith('POST'))
  }
  const openRevise = async () => { fireEvent.click(await screen.findByRole('button', { name: '不太對' })) }
  const revised = { ...reflectingAttempt, final_digest: 'final-digest-2', final_revised: true,
    messages: [...reflectingAttempt.messages, student({ final_feedback: true })] }

  test('最後統整的修正: arrived, so the form closes and the student chooses again on the new summary', async () => {
    const posts = await cutOff('continue_reflection', reflectingAttempt, revised, '哪裡不對？寫一句就好', '請蘇格拉底重寫', openRevise)
    await waitFor(() => expect(screen.queryByLabelText('哪裡不對？寫一句就好')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('button', { name: '對，確認' })).toBeEnabled()
    expect(screen.getByText(`你說：「${SAID}」`)).toBeInTheDocument()
    // Turned down again, the form starts empty: the sentence cannot go a second time.
    await openRevise()
    expect(screen.getByLabelText('哪裡不對？寫一句就好')).toHaveValue('')
    expect(posts).toHaveLength(1)
  })

  test('最後統整的修正: a keyboard user is left on the card, not nowhere', async () => {
    await cutOff('continue_reflection', reflectingAttempt, revised, '哪裡不對？寫一句就好', '請蘇格拉底重寫', async () => {
      await openRevise()
      screen.getByLabelText('哪裡不對？寫一句就好').focus()
    })
    await waitFor(() => expect(screen.queryByLabelText('哪裡不對？寫一句就好')).toBeNull())
    expect(document.getElementById('solo-card')).toHaveFocus()
  })

  test('最後統整的修正: never arrived, so the form stays open with the sentence', async () => {
    await cutOff('continue_reflection', reflectingAttempt, null, '哪裡不對？寫一句就好', '請蘇格拉底重寫', openRevise)
    expect(screen.getByLabelText('哪裡不對？寫一句就好')).toHaveValue(SAID)
    expect(screen.getByRole('button', { name: '請蘇格拉底重寫' })).toBeEnabled()
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  test('再聊: arrived, so the box is empty', async () => {
    await cutOff('talk_after_summary', talking,
      { ...talking, messages: [...talking.messages, student({ after_summary: true }), tutor({ after_summary: true })] }, '你還想聊什麼？', '送出')
    await waitFor(() => expect(screen.getByLabelText('你還想聊什麼？')).toHaveValue(''))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('不太對後重說: arrived, so the box is empty and the quick option does not carry over', async () => {
    await cutOff('send_message', revisingAttempt,
      { ...revisingAttempt, messages: [...revisingAttempt.messages, student(), tutor()] }, '說說哪裡不對', '送出回答', async () => {
        fireEvent.click(await screen.findByRole('button', { name: '理由不太對' }))
      })
    await waitFor(() => expect(screen.getByLabelText('說說哪裡不對')).toHaveValue(''))
    expect(screen.getByRole('button', { name: '理由不太對' })).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('switching language in the middle of a dialogue', () => {
  function openDialogue(answer: { activity?: () => Promise<void>; routes?: Record<string, unknown> } = {}) {
    const server = languageServer()
    const name = () => server.say('哲學導論', 'Introduction to Philosophy')
    const title = () => server.say('第三週倫理討論', 'Week 3 ethics')
    let read = 0
    const calls = mockApi({
      ...server.routes,
      'GET /solo/activities/a-1': async () => {
        read += 1
        if (read > 1) await answer.activity?.()
        return { ...activity, course_name: name(), title: title() }
      },
      'GET /solo/attempts/attempt-1': () => ({ ...dialogueAttempt, course_name: name(), activity_title: title() }),
      ...answer.routes,
    })
    render(<MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
      <AuthProvider><LanguageSwitcher /><AppRoutes /></AuthProvider>
    </MemoryRouter>)
    return calls
  }
  const attemptReads = (calls: { key: string }[]) => calls.filter(call => call.key === 'GET /solo/attempts/attempt-1').length

  test('only the names change: the draft, the open side panel, the scroll and the dialogue stay', async () => {
    const scrollTo = jest.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
    let answer: () => void = () => undefined
    const asked = new Promise<void>(resolve => { answer = resolve })
    const calls = openDialogue({ activity: () => asked })

    const composer = await screen.findByLabelText('回答蘇格拉底')
    fireEvent.change(composer, { target: { value: '我覺得打到一半' } })
    fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
    const panel = document.getElementById('solo-side-panel-search')!
    const box = within(panel).getByRole('searchbox')
    fireEvent.change(box, { target: { value: '電車' } })
    const timeline = screen.getByRole('region', { name: '對話紀錄' })
    Object.defineProperties(timeline, {
      scrollHeight: { configurable: true, value: 1000 },
      clientHeight: { configurable: true, value: 300 },
      scrollTop: { configurable: true, value: 100, writable: true },
    })
    fireEvent.scroll(timeline)
    scrollTo.mockClear()
    const said = dialogueAttempt.messages.map(message => within(timeline).getByText(message.text))
    const reads = attemptReads(calls)

    const unchanged = () => {
      expect(composer).toBeInTheDocument()
      expect(composer).toHaveValue('我覺得打到一半')
      expect(panel).toBeInTheDocument()
      expect(box).toBeInTheDocument()
      expect(box).toHaveValue('電車')
      expect(timeline).toBeInTheDocument()
      expect(timeline.scrollTop).toBe(100)
      expect(scrollTo).not.toHaveBeenCalled()
      said.forEach(message => expect(message).toBeInTheDocument())
      expect(document.getElementById('solo-scenario-text')!.textContent).toBe(scenario)
    }

    await switchLanguage('en')
    // Being read again: the page as it was, with the names it had.
    unchanged()
    expect(screen.getByText('第三週倫理討論', { exact: false })).toBeInTheDocument()

    await act(async () => { answer() })
    expect(await screen.findByText('Week 3 ethics', { exact: false })).toHaveTextContent('Introduction to Philosophy · Week 3 ethics')
    unchanged()
    // An answer to a read of the dialogue could be older than what is on screen: it is not asked for.
    expect(attemptReads(calls)).toBe(reads)
  })

  test('a reply under way still arrives, once', async () => {
    let reply: (view: unknown) => void = () => undefined
    openDialogue({ routes: { 'POST /solo/attempts/attempt-1/send_message': () => new Promise(resolve => { reply = resolve }) } })
    fireEvent.change(await screen.findByLabelText('回答蘇格拉底'), { target: { value: '這是我的回答。' } })
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
    await switchLanguage('en')
    expect(await screen.findByText('Week 3 ethics', { exact: false })).toBeInTheDocument()
    // The box keeps the text until the answer is in; the conversation shows it once.
    const timeline = document.querySelector<HTMLElement>('.solo-timeline')!
    expect(within(timeline).getByText('這是我的回答。')).toBeInTheDocument()
    await act(async () => { reply({ ...dialogueAttempt, messages: [
      ...dialogueAttempt.messages,
      { id: 'm-3', scenario_index: 0, role: 'student', text: '這是我的回答。', created_at: 3 },
      { id: 'm-4', scenario_index: 0, role: 'tutor', text: '我收到了。', created_at: 4 },
    ] }) })
    expect(await screen.findByText('我收到了。')).toBeInTheDocument()
    expect(within(timeline).getAllByText('這是我的回答。')).toHaveLength(1)
  })
})

// The viewpoint is confirmed and the next scenario is still being written: what a reload, a second
// tab, or coming back to the dialogue reads.
const writingAttempt = {
  ...reviewAttempt, writing_next_scenario: true, available_actions: [],
}

test('while the next scenario is written the page waits for it instead of showing the review', async () => {
  jest.useFakeTimers()
  let read: unknown = writingAttempt
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': () => read,
  })

  expect(await screen.findByText('正在準備接下來的討論…')).toBeInTheDocument()
  expect(screen.getByText('情境 1 的觀點已確認')).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '情境都走完了' })).toBeNull()
  expect(screen.queryByText(/每個情境都走完了/)).toBeNull()
  expect(screen.queryByRole('button', { name: /整理我的思路|直接完成/ })).toBeNull()

  read = secondScenarioAttempt
  await act(async () => { jest.advanceTimersByTime(3000) })

  // Scenario 2 is there by itself, with its answer box.
  expect(await screen.findByLabelText('你的回答')).toBeInTheDocument()
  expect(screen.queryByText('正在準備接下來的討論…')).toBeNull()
  expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
  const reads = calls.filter(call => call.key === 'GET /solo/attempts/attempt-1').length
  await act(async () => { jest.advanceTimersByTime(9000) })
  expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(reads)
})

test('a review whose next scenario is not being written is the review, and is not polled', async () => {
  jest.useFakeTimers()
  const calls = renderPageWithCalls({
    'GET /solo/activities/a-1': activity,
    'GET /solo/attempts/attempt-1': reviewAttempt,
  })

  expect(await screen.findByRole('heading', { name: '情境都走完了' })).toBeInTheDocument()
  await act(async () => { jest.advanceTimersByTime(9000) })
  expect(calls.filter(call => call.key === 'GET /solo/attempts/attempt-1')).toHaveLength(1)
})

// 送出第一句前情境跟著介面語言，之後固定；我的練習一直跟著
describe('the scenario and the interface language', () => {
  const spanish = { ...attempt, scenarios: [{ ...attempt.scenarios[0], text: 'Un tranvía sin frenos.', original_text: scenario, translation_origin: 'bank' }] }
  function Page({ locale }: { locale: string }) {
    return <MemoryRouter initialEntries={['/learn/activities/a-1/dialogue']}>
      <AuthProvider><AccountLocaleContext.Provider value={locale}><AppRoutes /></AccountLocaleContext.Provider></AuthProvider>
    </MemoryRouter>
  }
  const reads = (calls: { key: string }[]) => calls.filter(call => call.key === 'GET /solo/attempts/attempt-1').length

  test('before the first message a switch reads it again, and the message says which words it answers', async () => {
    let now: unknown = attempt
    const calls = mockApi({
      'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': () => now,
      'POST /solo/attempts/attempt-1/send_message': { ...spanish, state: 'awaiting_tutor', available_actions: [] },
    })
    const { rerender } = render(<Page locale="zh-Hant" />)
    await screen.findByLabelText('你的回答')
    now = spanish
    rerender(<Page locale="es" />)
    expect(await screen.findByText('Un tranvía sin frenos.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('你的回答'), { target: { value: '不拉。' } })
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
    await waitFor(() => expect(calls.find(call => call.key.startsWith('POST'))?.body).toMatchObject({ text: '不拉。', scenario_text: 'Un tranvía sin frenos.' }))
  })

  test('a read that comes back while the first message is being sent changes nothing on screen', async () => {
    let answer: (value: unknown) => void = () => {}
    let late = false
    const calls = mockApi({
      'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity,
      'GET /solo/attempts/attempt-1': () => late ? new Promise(resolve => { answer = resolve }) : attempt,
      'POST /solo/attempts/attempt-1/send_message': () => new Promise(() => {}),
    })
    const { rerender } = render(<Page locale="zh-Hant" />)
    await screen.findByLabelText('你的回答')
    late = true
    rerender(<Page locale="es" />)
    await waitFor(() => expect(reads(calls)).toBe(2))
    fireEvent.change(screen.getByLabelText('你的回答'), { target: { value: '不拉。' } })
    fireEvent.click(screen.getByRole('button', { name: '送出回答' }))
    await waitFor(() => expect(calls.find(call => call.key.startsWith('POST'))?.body).toMatchObject({ scenario_text: scenario }))
    await act(async () => { answer(spanish) })
    expect(screen.queryByText('Un tranvía sin frenos.')).not.toBeInTheDocument()
  })

  test('started without a translation, it is there once written, until the first message', async () => {
    jest.useFakeTimers()
    let now: unknown = { ...attempt, scenarios: [{ ...attempt.scenarios[0], translation_origin: 'untranslated' }] }
    const calls = mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': () => now })
    render(<Page locale="es" />)
    await screen.findByLabelText('你的回答')
    now = spanish
    await act(async () => { jest.advanceTimersByTime(10_000) })
    expect(await screen.findByText('Un tranvía sin frenos.')).toBeInTheDocument()
    const before = reads(calls)
    await act(async () => { jest.advanceTimersByTime(60_000) })
    expect(reads(calls)).toBe(before)
  })

  test('the title in the header changes together with the scenario', async () => {
    jest.useFakeTimers()
    let written = false
    const untranslated = { ...attempt, scenarios: [{ ...attempt.scenarios[0], translation_origin: 'untranslated' }] }
    const calls = mockApi({
      'GET /auth/me': signedIn, 'GET /solo/attempts/attempt-1': () => written ? spanish : untranslated,
      'GET /solo/activities/a-1': () => written ? { ...activity, title: 'El tranvía' } : activity,
    })
    render(<Page locale="es" />)
    await screen.findByLabelText('你的回答')
    const titles = () => calls.filter(call => call.key === 'GET /solo/activities/a-1').length
    const before = titles()
    await act(async () => { jest.advanceTimersByTime(10_000) })
    // Nothing written yet: only the attempt is asked for.
    expect(titles()).toBe(before)
    written = true
    await act(async () => { jest.advanceTimersByTime(10_000) })
    expect(await screen.findByText('Un tranvía sin frenos.')).toBeInTheDocument()
    expect((await screen.findAllByText('El tranvía')).length).toBeGreaterThan(0)
    expect(screen.queryByText(activity.title)).not.toBeInTheDocument()
    expect(titles()).toBe(before + 1)
  })

  test('once something was said a switch does not read it again', async () => {
    const talking = { ...attempt, state: 'in_dialogue', messages: [
      { id: 'm-1', scenario_index: 0, role: 'student', text: '不拉。', created_at: 1 },
      { id: 'm-2', scenario_index: 0, role: 'tutor', text: '為什麼？', created_at: 2 }] }
    const calls = mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': activity, 'GET /solo/attempts/attempt-1': talking })
    const { rerender } = render(<Page locale="zh-Hant" />)
    await screen.findByText('為什麼？')
    const before = reads(calls)
    rerender(<Page locale="es" />)
    await act(async () => {})
    expect(reads(calls)).toBe(before)
  })

  test('in 我的練習 a switch reads it again, and the messages stay as written', async () => {
    const said = { state: 'in_dialogue', messages: [
      { id: 'm-1', scenario_index: 0, role: 'student', text: '不拉。', created_at: 1 },
      { id: 'm-2', scenario_index: 0, role: 'tutor', text: '為什麼？', created_at: 2 }] }
    let now: unknown = { ...attempt, ...said }
    const calls = mockApi({ 'GET /auth/me': signedIn, 'GET /solo/activities/a-1': { ...activity, practice: true }, 'GET /solo/attempts/attempt-1': () => now })
    const { rerender } = render(<Page locale="zh-Hant" />)
    await screen.findByText('為什麼？')
    const before = reads(calls)
    now = { ...spanish, ...said }
    rerender(<Page locale="es" />)
    expect(await screen.findByText('Un tranvía sin frenos.')).toBeInTheDocument()
    expect(screen.getByText('不拉。')).toBeInTheDocument()
    expect(screen.getByText('為什麼？')).toBeInTheDocument()
    expect(reads(calls)).toBe(before + 1)
  })
})
