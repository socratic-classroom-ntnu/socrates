import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { applyLocale } from '../../../i18n'
import { PublicConfigProvider } from '../../../shared/publicConfig'
import type { SoloAttemptView } from '../soloView'
import { micAllowed } from './useSoloVoice'
import { toPcm16 } from './voiceAudio'
import { VoiceMode } from './VoiceMode'

class FakeSocket {
  static last: FakeSocket | null = null
  readyState = 1
  sent: Array<ArrayBuffer | string> = []
  binaryType = 'arraybuffer'
  onopen: (() => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  constructor() { FakeSocket.last = this }
  send(data: ArrayBuffer | string) { this.sent.push(data) }
  close() { this.readyState = 3 }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent) }
}

jest.mock('../../../contract/classroomClient', () => ({
  openSoloVoiceSocket: jest.fn(() => new FakeSocket()),
  getPublicConfig: jest.fn(),
}))

let processor: { onaudioprocess: ((frame: unknown) => void) | null }
let sources: Array<{ stop: jest.Mock }> = []

class FakeAudioContext {
  static last: FakeAudioContext | null = null
  sampleRate = 48000
  currentTime = 0
  constructor() { FakeAudioContext.last = this }
  destination = {}
  resume() { return Promise.resolve() }
  close() { return Promise.resolve() }
  createMediaStreamSource() { return { connect: () => undefined } }
  createAnalyser() { return { fftSize: 2048, connect: () => undefined, getFloatTimeDomainData: (out: Float32Array) => out.fill(0) } }
  createScriptProcessor() {
    processor = { onaudioprocess: null, connect: () => undefined } as never
    return processor
  }
  createBuffer(_: number, length: number) { return { duration: length / 24000, getChannelData: () => new Float32Array(length) } }
  createBufferSource() {
    const source = { connect: () => undefined, start: () => undefined, stop: jest.fn(), onended: null }
    sources.push(source)
    return source
  }
}

const base = {
  id: 'attempt-1', activity_id: 'a-1', activity_title: '倫理討論', course_id: 'c-1', course_name: '哲學導論',
  display_name: '小華', state: 'in_dialogue', scenario_index: 0,
  scenarios: [{ index: 0, id: 's1', text: '電車', answer: '不拉', status: 'in_progress', confirmed_summary: null }],
  messages: [], candidate_summary: null, summary_digest: null, principle_hint: null,
  revising: false, rejected_summary: null, notice: null, available_actions: ['send_message'], voice_available: true,
} as unknown as SoloAttemptView

function renderVoice(view: SoloAttemptView, voiceOn = true, onView = jest.fn(), slot: HTMLElement | null = null) {
  render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: voiceOn }}>
    <VoiceMode view={view} onView={onView} slot={slot} composer={<textarea aria-label="打字回答" />} />
  </PublicConfigProvider>)
  return onView
}

function grantMic() {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: jest.fn(async () => ({ getTracks: () => [{ stop: () => undefined }] })) },
  })
}

beforeEach(async () => {
  await applyLocale('zh-Hant')
  ;(window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext
  sessionStorage.clear()
  FakeSocket.last = null
  grantMic()
})

describe('語音模式的入口', () => {
  it('attempt 沒有可用語音連線時看不到入口', () => {
    renderVoice({ ...base, voice_available: false })
    expect(screen.queryByRole('button', { name: '開始語音模式' })).toBeNull()
  })

  it('依 attempt 的語音可用狀態顯示入口，不看全站 public config', () => {
    renderVoice(base, false)
    expect(screen.getByRole('button', { name: '開始語音模式' })).toBeTruthy()
  })

  it('開著，而且後端給了可以說話的動作，才出現入口', () => {
    renderVoice(base)
    expect(screen.getByRole('button', { name: '開始語音模式' })).toBeInTheDocument()
  })

  it('後端沒給可以說話的動作時，入口留著但按不下去，不從 state 推導', () => {
    renderVoice({ ...base, available_actions: [] })
    expect(screen.getByRole('button', { name: '開始語音模式' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '全螢幕' })).toBeDisabled()
    expect(micAllowed({ ...base, available_actions: ['confirm_viewpoint', 'revise_viewpoint'] })).toBe(true)
    expect(micAllowed({ ...base, available_actions: ['submit_reflection', 'continue_reflection'] })).toBe(true)
    expect(micAllowed({ ...base, available_actions: ['next_scenario'] })).toBe(false)
  })
})

describe('左欄常駐的蘇格拉底卡（Figma V01、V06）', () => {
  it('開著而且可以說話時，左欄一直有球體卡，沒有另外的「語音模式」小按鈕', () => {
    const slot = document.body.appendChild(document.createElement('div'))
    renderVoice(base, true, jest.fn(), slot)
    const start = screen.getByRole('button', { name: '開始語音模式' })
    expect(slot).toContainElement(start)
    expect(slot).toHaveTextContent('蘇格拉底')
    expect(screen.queryByRole('button', { name: '語音模式' })).toBeNull()
    expect(screen.getByRole('textbox', { name: '打字回答' })).toBeInTheDocument()
    slot.remove()
  })

  it('文字送出後等蘇格拉底回覆時，球體卡不離開左欄，只是不能點；回覆回來就能點', () => {
    const slot = document.body.appendChild(document.createElement('div'))
    const onView = jest.fn()
    const ui = (view: SoloAttemptView) => <PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={view} onView={onView} slot={slot} composer={<textarea aria-label="打字回答" />} />
    </PublicConfigProvider>
    const { rerender } = render(ui({ ...base, state: 'awaiting_tutor', available_actions: [] } as unknown as SoloAttemptView))
    const start = screen.getByRole('button', { name: '開始語音模式' })
    expect(slot).toContainElement(start)
    expect(start).toBeDisabled()
    fireEvent.click(start)
    expect(FakeSocket.last).toBeNull()
    rerender(ui(base))
    expect(screen.getByRole('button', { name: '開始語音模式' })).toBeEnabled()
    slot.remove()
  })

  it('點球體開始語音；切換回文字模式後球體卡留著，可以再點一次', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(FakeSocket.last).not.toBeNull()
    expect(screen.getByRole('region', { name: '語音模式' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
    expect(screen.getByRole('button', { name: '開始語音模式' })).toBeInTheDocument()
  })

  it('還沒開始時點「全螢幕」，直接開始並進入全螢幕', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /全螢幕/ })) })
    expect(FakeSocket.last).not.toBeNull()
    expect(screen.getByRole('dialog', { name: '語音模式' })).toBeInTheDocument()
  })

  it('全螢幕只有「縮小」，沒有切回打字的按鈕（Figma V07–V09）', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /全螢幕/ })) })
    const dialog = screen.getByRole('dialog', { name: '語音模式' })
    expect(within(dialog).getByRole('button', { name: '縮小' })).toBeInTheDocument()
    expect(dialog.textContent).not.toContain('切回打字')
    expect(dialog.textContent).not.toContain('切換回文字模式')
  })

  it('全螢幕右上角的「縮小」是圖示按鈕，沒有「蘇格拉底」標題，按下回到卡片（Figma V07–V09）', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /全螢幕/ })) })
    const dialog = screen.getByRole('dialog', { name: '語音模式' })
    const shrink = within(dialog).getByRole('button', { name: '縮小' })
    expect(shrink).toHaveTextContent('')
    expect(shrink).toHaveAttribute('title', '縮小')
    expect(shrink.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(dialog.textContent).not.toContain('蘇格拉底')
    fireEvent.click(shrink)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '語音模式' })).toHaveTextContent('蘇格拉底')
  })
})

describe('蘇格拉底球（Hoberman，Figma 三狀態提案）', () => {
  it('待命的卡、開著的卡與全螢幕都是同一顆 Hoberman 球：卡上用深底配色，全螢幕用淺底配色', async () => {
    const strokes: string[] = []
    const ctx = new Proxy({}, {
      get: (_, key) => (key === 'strokeStyle' || key === 'fillStyle' || key === 'globalAlpha' || key === 'lineWidth' ? '' : () => undefined),
      set: (_, key, value) => { if (key === 'strokeStyle') strokes.push(value); return true },
    })
    const getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    try {
      renderVoice(base)
      const idle = document.querySelector('canvas.solo-voice__sphere')
      expect(idle).toHaveAttribute('data-sphere-state', 'Listening')
      expect(strokes).toContain('#508C81')
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: /全螢幕/ })) })
      const dialog = screen.getByRole('dialog', { name: '語音模式' })
      expect(dialog.querySelector('canvas.solo-voice__sphere')).toBeInTheDocument()
      expect(dialog.querySelector('svg.solo-voice__sphere')).toBeNull()
      strokes.length = 0
      // The next animation frame paints the light ground's colours; a busy runner may take a while.
      await waitFor(() => expect(strokes).toContain('#2E6B5E'))
    } finally {
      getContext.mockRestore()
    }
  })
})

describe('全螢幕的圖示與深淺色', () => {
  beforeEach(() => window.localStorage.clear())

  it('卡片上的「全螢幕」是圖示按鈕，滑過會說「全螢幕」', () => {
    renderVoice(base)
    const enter = screen.getByRole('button', { name: '全螢幕' })
    expect(enter).toHaveTextContent('')
    expect(enter).toHaveAttribute('title', '全螢幕')
    expect(enter.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('全螢幕右上角有深淺色開關：預設淺色，切到深色後背景與球都換深色，下次全螢幕還記得', async () => {
    const strokes: string[] = []
    const ctx = new Proxy({}, {
      get: (_, key) => (key === 'strokeStyle' || key === 'fillStyle' || key === 'globalAlpha' || key === 'lineWidth' ? '' : () => undefined),
      set: (_, key, value) => { if (key === 'strokeStyle') strokes.push(value); return true },
    })
    const getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as never)
    try {
      renderVoice(base)
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全螢幕' })) })
      const dialog = screen.getByRole('dialog', { name: '語音模式' })
      const theme = within(dialog).getByRole('switch', { name: '深色背景' })
      expect(theme).toHaveAttribute('aria-checked', 'false')
      expect(dialog).not.toHaveClass('solo-voice--dark')
      fireEvent.click(theme)
      expect(theme).toHaveAttribute('aria-checked', 'true')
      expect(dialog).toHaveClass('solo-voice--dark')
      strokes.length = 0
      await waitFor(() => expect(strokes).toContain('#508C81'))
      expect(strokes).not.toContain('#2E6B5E')
      fireEvent.click(within(dialog).getByRole('button', { name: '縮小' }))
      fireEvent.click(screen.getByRole('button', { name: '全螢幕' }))
      expect(within(screen.getByRole('dialog', { name: '語音模式' })).getByRole('switch', { name: '深色背景' })).toHaveAttribute('aria-checked', 'true')
      expect(window.localStorage.getItem('solo:voice-theme')).toBe('dark')
    } finally {
      getContext.mockRestore()
    }
  })

  it('開關的軌道裡有太陽和月亮', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全螢幕' })) })
    const theme = screen.getByRole('switch', { name: '深色背景' })
    expect(theme.querySelector('.solo-voice__theme-sun svg')).toBeInTheDocument()
    expect(theme.querySelector('.solo-voice__theme-moon svg')).toBeInTheDocument()
  })
})

describe('語音模式開著時的輸入框', () => {
  it('打字框、麥克風與送出都收起來，改成顯示狀態與「切換回文字模式」', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(screen.queryByRole('textbox', { name: '打字回答' })).toBeNull()
    expect(screen.getByText('回答蘇格拉底')).toBeInTheDocument()
    act(() => { FakeSocket.last!.onopen?.() })
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
    act(() => { FakeSocket.last!.receive({ type: 'student', text: '我不拉' }) })
    expect(screen.getByText('蘇格拉底正在思考⋯')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(screen.getByRole('textbox', { name: '打字回答' })).toBeInTheDocument()
  })

  it('沒開語音時輸入框照舊，不顯示語音狀態', () => {
    renderVoice(base)
    expect(screen.getByRole('textbox', { name: '打字回答' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '切換回文字模式' })).toBeNull()
  })
})

describe('學生講完就切到思考中（像 demo 一樣看麥克風，不等語音模型開口）', () => {
  const loud = { inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.1) } }
  const quiet = { inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.001) } }
  let now = 0
  beforeEach(() => { now = 1000; jest.spyOn(performance, 'now').mockImplementation(() => now) })
  afterEach(() => jest.restoreAllMocks())
  async function listening() {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    act(() => { FakeSocket.last!.onopen?.() })
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
  }
  function mic(frame: typeof loud, ms: number) {
    act(() => { now += ms; processor.onaudioprocess?.(frame) })
  }
  const sphere = () => document.querySelector('canvas.solo-voice__sphere')

  it('說了話、安靜超過 0.65 秒：球和輸入框都說「思考中」', async () => {
    await listening()
    mic(loud, 100)
    mic(loud, 100)
    mic(quiet, 100)
    mic(quiet, 400)
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
    mic(quiet, 400)
    expect(screen.getByText('蘇格拉底正在思考⋯')).toBeInTheDocument()
    expect(sphere()).toHaveAttribute('data-sphere-state', 'Thinking')
  })

  it('只是停頓一下又接著說，不會切到思考中', async () => {
    await listening()
    mic(loud, 100)
    mic(quiet, 400)
    mic(loud, 100)
    mic(quiet, 400)
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
  })

  it('沒說話（只有安靜）不會切到思考中', async () => {
    await listening()
    for (let i = 0; i < 10; i += 1) mic(quiet, 300)
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
  })

  it('思考中又開口（語音模型還沒回），回到聆聽；等太久沒回也回到聆聽', async () => {
    await listening()
    mic(loud, 100)
    mic(quiet, 100)
    mic(quiet, 700)
    expect(screen.getByText('蘇格拉底正在思考⋯')).toBeInTheDocument()
    mic(loud, 100)
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
    mic(quiet, 100)
    mic(quiet, 700)
    expect(screen.getByText('蘇格拉底正在思考⋯')).toBeInTheDocument()
    mic(quiet, 8100)
    expect(screen.getByText('正在聆聽，請開始說話⋯')).toBeInTheDocument()
  })

  it('後端確認學生講完後，思考中就不會被麥克風的聲音打斷', async () => {
    await listening()
    act(() => { FakeSocket.last!.receive({ type: 'student', text: '我不拉' }) })
    mic(loud, 100)
    mic(quiet, 9000)
    expect(screen.getByText('蘇格拉底正在思考⋯')).toBeInTheDocument()
  })
})

describe('聊天室先顯示說過的話（不等 tutor 分析）', () => {
  type Said = { role: 'student' | 'tutor'; text: string }[]
  async function startWithSaid() {
    const onView = jest.fn()
    const onSaid = jest.fn<void, [Said]>()
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={onView} onSaid={onSaid} composer={<textarea aria-label="打字回答" />} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    const last = () => onSaid.mock.calls.at(-1)?.[0]
    return { socket, onView, onSaid, last }
  }

  it('學生講完就有學生的話；蘇格拉底的話跟字幕一起逐句長出來；view 到了就換成存好的訊息', async () => {
    const { socket, onView, onSaid, last } = await startWithSaid()
    act(() => { socket.receive({ type: 'student', text: '我不拉' }) })
    expect(last()).toEqual([{ role: 'student', text: '我不拉' }])
    act(() => { socket.receive({ type: 'caption', text: '為什麼不拉？' }) })
    act(() => { socket.receive({ type: 'caption', text: '為什麼不拉？是因為主動嗎？' }) })
    expect(last()).toEqual([{ role: 'student', text: '我不拉' }, { role: 'tutor', text: '為什麼不拉？是因為主動嗎？' }])
    act(() => { socket.receive({ type: 'turn_complete' }) })
    expect(last()).toHaveLength(2)
    onSaid.mockClear()
    act(() => { socket.receive({ type: 'view', view: { ...base, state: 'in_dialogue' } }) })
    // The stored messages and the cleared list arrive in the same update, so nothing shows twice.
    expect(onView).toHaveBeenCalled()
    expect(onSaid).toHaveBeenCalledWith([])
    expect(onView.mock.invocationCallOrder[0]).toBeLessThan(onSaid.mock.invocationCallOrder[0])
  })

  it('讀摘要時：讀出來的話先出現，學生回答接在後面，下一句是新的一則', async () => {
    const { socket, last } = await startWithSaid()
    act(() => { socket.receive({ type: 'caption', text: '我整理一下你目前的想法。' }) })
    act(() => { socket.receive({ type: 'turn_complete' }) })
    act(() => { socket.receive({ type: 'student', text: '對' }) })
    act(() => { socket.receive({ type: 'caption', text: '好，那我們看下一題。' }) })
    expect(last()).toEqual([
      { role: 'tutor', text: '我整理一下你目前的想法。' },
      { role: 'student', text: '對' },
      { role: 'tutor', text: '好，那我們看下一題。' },
    ])
  })

  // 後端會把進行中的這一輪跑完再存（整句），所以切換時畫面上的話不能先消失。
  function leavingVoice() {
    const onSaid = jest.fn<void, [Said]>()
    const onLeft = jest.fn()
    const page = (view: SoloAttemptView) => <PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={view} onView={jest.fn()} onSaid={onSaid} onLeft={onLeft} composer={<textarea aria-label="打字回答" />} />
    </PublicConfigProvider>
    const { rerender } = render(page(base))
    const last = () => onSaid.mock.calls.at(-1)?.[0]
    return { onSaid, onLeft, last, show: (view: SoloAttemptView) => rerender(page(view)) }
  }
  const stored = (...texts: string[]) => texts.map((text, index) => ({ id: `m${index}`, role: index % 2 ? 'tutor' : 'student', text })) as unknown as SoloAttemptView['messages']

  it('切換回文字模式時，還沒存好的話留在畫面上，並請頁面重讀一次', async () => {
    const { onLeft, last } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.receive({ type: 'student', text: '我不拉' }) })
    act(() => { socket.receive({ type: 'caption', text: '為什麼不拉？' }) })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(last()).toEqual([{ role: 'student', text: '我不拉' }, { role: 'tutor', text: '為什麼不拉？' }])
    expect(onLeft).toHaveBeenCalledTimes(1)
  })

  it('重讀到存好的訊息後，留著的話才收掉，不會出現兩次', async () => {
    const { last, show } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.receive({ type: 'student', text: '我不拉' }) })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    // 還是原來那份（沒有新訊息）：留著。
    act(() => { show({ ...base }) })
    expect(last()).toEqual([{ role: 'student', text: '我不拉' }])
    act(() => { show({ ...base, state: 'awaiting_tutor', available_actions: [], messages: stored('我不拉') } as SoloAttemptView) })
    expect(last()).toEqual([])
  })

  it('學生那句先存好時，蘇格拉底已經說的半句留到整句存好才換掉', async () => {
    const { last, show } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.receive({ type: 'student', text: '我不拉' }) })
    act(() => { socket.receive({ type: 'caption', text: '為什麼不拉？' }) })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    // 後端還在把這一輪跑完：學生那句換成存好的，蘇格拉底的半句留著。
    act(() => { show({ ...base, state: 'awaiting_tutor', available_actions: [], messages: stored('我不拉') } as SoloAttemptView) })
    expect(last()).toEqual([{ role: 'tutor', text: '為什麼不拉？' }])
    // 整句存好了：留著的半句收掉，不會出現兩次。
    act(() => { show({ ...base, messages: stored('我不拉', '為什麼不拉？是因為後果嗎？') } as SoloAttemptView) })
    expect(last()).toEqual([])
  })

  it('沒有話在進行時切換回文字模式，也請頁面重讀，畫面不變', async () => {
    const { onSaid, onLeft } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    act(() => { FakeSocket.last!.onopen?.() })
    onSaid.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(onSaid).not.toHaveBeenCalled()
    expect(onLeft).toHaveBeenCalledTimes(1)
  })

  it('學生剛說完、蘇格拉底還沒開口就切換：後端這時才存那句，所以隔一下再讀，讀到為止', async () => {
    jest.useFakeTimers()
    try {
      const { onLeft, show } = leavingVoice()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
      act(() => { FakeSocket.last!.onopen?.() })
      fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
      expect(onLeft).toHaveBeenCalledTimes(1)
      // 第一次讀到的還是原來那份：再讀。
      act(() => { jest.advanceTimersByTime(1000) })
      expect(onLeft).toHaveBeenCalledTimes(2)
      // 這次讀到學生那句已存、在等回覆：之後交給頁面自己的等待，不再多讀。
      act(() => { show({ ...base, state: 'awaiting_tutor', available_actions: [], messages: stored('我不拉') } as SoloAttemptView) })
      act(() => { jest.advanceTimersByTime(10000) })
      expect(onLeft).toHaveBeenCalledTimes(2)
    } finally {
      jest.useRealTimers()
    }
  })

  it('連線遭拒沒有待收的發言，可以立即重新開啟', async () => {
    leavingVoice()
    const entry = () => screen.getByRole('button', { name: '開始語音模式' })
    await act(async () => { fireEvent.click(entry()) })
    const ws = FakeSocket.last!
    act(() => { ws.onclose?.({ code: 4409 } as CloseEvent) })
    expect(entry()).toBeEnabled()
    expect(sessionStorage.length).toBe(0)
  })

  it('收尾確認後立即放行，舊連線晚到的內容不再寫入', async () => {
    const { onLeft, last } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const ws = FakeSocket.last!
    act(() => { ws.onopen?.() })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(ws.sent).toEqual(['leave_voice'])
    const entry = screen.getByRole('button', { name: '開始語音模式' })
    expect(entry).toBeDisabled()
    fireEvent.click(entry)
    expect(FakeSocket.last).toBe(ws)
    act(() => { ws.receive({ type: 'student', text: '晚到的舊字幕' }) })
    expect(last()).toBeUndefined()
    await act(async () => { ws.receive({ type: 'voice_left' }) })
    expect(ws.readyState).toBe(3)
    expect(onLeft).toHaveBeenCalledTimes(2)
    expect(entry).toBeEnabled()
  })

  it('在整理卡切回文字，清掉暫時字幕與口頭回答，改由卡片確認', async () => {
    const { show, last } = leavingVoice()
    show({ ...base, state: 'confirming', available_actions: ['confirm_viewpoint'] } as SoloAttemptView)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const ws = FakeSocket.last!
    act(() => {
      ws.onopen?.()
      ws.receive({ type: 'caption', text: '你的想法是' })
      ws.receive({ type: 'student', text: '對' })
    })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(last()).toEqual([])
    expect(ws.readyState).toBe(3)
  })

  it('連線失去收尾通知，超過五秒仍會重讀，到期停止', async () => {
    jest.useFakeTimers()
    try {
      const { onLeft } = leavingVoice()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
      act(() => { FakeSocket.last!.onopen?.() })
      fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
      act(() => { jest.advanceTimersByTime(8000) })
      expect(onLeft).toHaveBeenCalledTimes(5)
      await act(async () => { jest.advanceTimersByTime(16000) })
      expect(screen.getByRole('button', { name: '開始語音模式' })).toBeEnabled()
      const calls = onLeft.mock.calls.length
      act(() => { jest.advanceTimersByTime(60000) })
      expect(onLeft).toHaveBeenCalledTimes(calls)
    } finally {
      jest.useRealTimers()
    }
  })

  it('連線自己斷掉時一樣：話留著，請頁面重讀', async () => {
    const { onLeft, last } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.receive({ type: 'student', text: '我不拉' }) })
    act(() => { socket.onclose?.({ code: 1006 } as CloseEvent) })
    expect(last()).toEqual([{ role: 'student', text: '我不拉' }])
    expect(onLeft).toHaveBeenCalledTimes(1)
  })
})

describe('語音模式的連線', () => {
  it('麥克風被拒時說明原因，可以繼續打字', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: jest.fn(async () => { throw new DOMException('no', 'NotAllowedError') }) },
    })
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(screen.getByRole('status')).toHaveTextContent('麥克風權限被拒')
  })

  it('瀏覽器不支援時說明原因', async () => {
    delete (window as unknown as { AudioContext?: unknown }).AudioContext
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(screen.getByRole('status')).toHaveTextContent('這個瀏覽器不支援語音模式')
  })

  it('全螢幕在球體下方顯示蘇格拉底正在說的話，後端的 view 更新到頁面', async () => {
    const onView = renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    fireEvent.click(screen.getByRole('button', { name: /全螢幕/ }))
    act(() => { socket.receive({ type: 'caption', text: '我整理一下你目前的想法。' }) })
    expect(screen.getByText('我整理一下你目前的想法。')).toBeInTheDocument()
    act(() => { socket.receive({ type: 'view', view: { ...base, state: 'confirming' } }) })
    expect(onView).toHaveBeenCalledWith(expect.objectContaining({ state: 'confirming' }))
  })

  it('學生一開口（後端回 interrupted），蘇格拉底正在播的聲音立刻停掉', async () => {
    sources = []
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.onmessage?.({ data: new Int16Array(2400).fill(1000).buffer } as MessageEvent) })
    expect(sources).toHaveLength(1)
    expect(sources[0].stop).not.toHaveBeenCalled()
    act(() => { socket.receive({ type: 'interrupted' }) })
    expect(sources[0].stop).toHaveBeenCalled()
  })

  it('蘇格拉底卡放進頁面給的左欄位置，全螢幕時蓋住整頁', async () => {
    const slot = document.createElement('div')
    document.body.appendChild(slot)
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} slot={slot} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    act(() => { FakeSocket.last!.onopen?.() })
    const card = screen.getByRole('region', { name: '語音模式' })
    expect(slot).toContainElement(card)
    expect(card).toHaveTextContent('蘇格拉底')
    expect(card.querySelector('canvas.solo-voice__sphere')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /全螢幕/ }))
    expect(slot).not.toContainElement(screen.getByRole('dialog', { name: '語音模式' }))
    slot.remove()
  })

  it('後端要切回打字時關掉語音並顯示原因', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    act(() => { FakeSocket.last!.receive({ type: 'to_typing', reason: 'quota', text: '今天的語音時間用完了，可以繼續打字' }) })
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('今天的語音時間用完了')
  })

  it('只送麥克風的聲音；後端沒給可以說話的動作時不收音', async () => {
    const { rerender } = render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const frame = { inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.1) } }
    act(() => { processor.onaudioprocess?.(frame) })
    expect(FakeSocket.last!.sent).toHaveLength(1)
    expect((FakeSocket.last!.sent[0] as ArrayBuffer).byteLength).toBe(1600 * 2)
    rerender(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={{ ...base, available_actions: [] }} onView={jest.fn()} />
    </PublicConfigProvider>)
    act(() => { processor.onaudioprocess?.(frame) })
    expect(FakeSocket.last!.sent).toHaveLength(1)
  })
})

describe('聲音格式', () => {
  it('48 kHz 的麥克風轉成 16 kHz PCM16', () => {
    const pcm = new Int16Array(toPcm16(new Float32Array(480).fill(0.5), 48000))
    expect(pcm).toHaveLength(160)
    // Int16 truncates: 0.5 × 32767 = 16383.5 → 16383.
    expect(pcm[0]).toBe(16383)
  })
})

describe('語音模式的狀態轉換（useSoloVoice）', () => {
  const status = () => screen.getByRole('region', { name: '語音模式' }).querySelector('.solo-voice__status')!.textContent
  const audio = (socket: FakeSocket, samples = 2400) => {
    act(() => { socket.onmessage?.({ data: new Int16Array(samples).fill(1000).buffer } as MessageEvent) })
  }

  async function opened() {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    return FakeSocket.last!
  }

  it('連線中 → 聆聽 → 學生說完在想 → 蘇格拉底說話 → 播完回到聆聽', async () => {
    jest.useFakeTimers()
    try {
      const socket = await opened()
      expect(status()).toBe('連線中…')
      act(() => { socket.onopen?.() })
      expect(status()).toBe('正在聽你說…')
      act(() => { socket.receive({ type: 'student', text: '我不拉' }) })
      expect(status()).toBe('正在想你說的話…')
      expect(screen.getByText('你說：我不拉')).toBeInTheDocument()
      audio(socket)
      expect(status()).toBe('蘇格拉底說話中')
      act(() => { socket.receive({ type: 'turn_complete' }) })
      // Still speaking until the queued audio (0.1 s) has played out.
      act(() => { jest.advanceTimersByTime(50) })
      expect(status()).toBe('蘇格拉底說話中')
      act(() => { jest.advanceTimersByTime(100) })
      expect(status()).toBe('正在聽你說…')
    } finally {
      jest.useRealTimers()
    }
  })

  it('被打斷時立刻回到聆聽，不等播完', async () => {
    const socket = await opened()
    act(() => { socket.onopen?.() })
    audio(socket, 240000)
    expect(status()).toBe('蘇格拉底說話中')
    act(() => { socket.receive({ type: 'interrupted' }) })
    expect(status()).toBe('正在聽你說…')
  })

  it.each([
    [4403, '語音模式目前無法使用'],
    [4409, '語音模式目前無法使用'],
    [1011, '語音服務出錯了'],
  ])('連線以 %i 關閉時結束語音並說明原因', async (code, text) => {
    const socket = await opened()
    act(() => { socket.onopen?.() })
    act(() => { socket.onclose?.({ code } as CloseEvent) })
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent(text)
  })

  it('正常關閉（1000）不顯示錯誤', async () => {
    const socket = await opened()
    act(() => { socket.onopen?.() })
    act(() => { socket.onclose?.({ code: 1000 } as CloseEvent) })
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('切回打字會關掉連線與麥克風', async () => {
    const socket = await opened()
    act(() => { socket.onopen?.() })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(socket.readyState).toBe(3)
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
  })
})

describe('語音結束時先講完（useSoloVoice，Fizzy 12/08）', () => {
  const final = { ...base, state: 'reflecting', available_actions: ['submit_reflection', 'continue_reflection'] } as unknown as SoloAttemptView
  const frame = { inputBuffer: { getChannelData: () => new Float32Array(4800).fill(0.1) } }

  async function speaking(onView = jest.fn()) {
    const track = { stop: jest.fn() }
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: jest.fn(async () => ({ getTracks: () => [track] })) },
    })
    renderVoice(base, true, onView)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    // 0.1 s of Socrates still to play.
    act(() => { socket.onmessage?.({ data: new Int16Array(2400).fill(1000).buffer } as MessageEvent) })
    return { socket, onView, track }
  }

  it('進入最後整理時，正在播的話播完才把畫面交給整理卡；這段時間不收音', async () => {
    jest.useFakeTimers()
    try {
      const { socket, onView, track } = await speaking()
      act(() => { socket.receive({ type: 'view', view: final }) })
      // The microphone itself is off at once, not only its sending (Codex round 7).
      expect(track.stop).toHaveBeenCalled()
      act(() => { socket.receive({ type: 'to_typing', reason: 'done', text: '這次的討論完成了，最後的整理在畫面上。' }) })
      act(() => { socket.onclose?.({ code: 1000 } as CloseEvent) })
      expect(onView).not.toHaveBeenCalled()
      expect(screen.getByRole('region', { name: '語音模式' })).toBeInTheDocument()
      const sent = socket.sent.length
      act(() => { processor.onaudioprocess?.(frame) })
      expect(socket.sent).toHaveLength(sent)
      act(() => { jest.advanceTimersByTime(150) })
      expect(onView).toHaveBeenCalledWith(final)
      expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent('最後的整理在畫面上')
    } finally {
      jest.useRealTimers()
    }
  })

  it('到訊息上限時，念完整理才關語音，留下說明', async () => {
    jest.useFakeTimers()
    try {
      const { socket, track } = await speaking()
      act(() => { socket.receive({ type: 'to_typing', reason: 'capped', text: '這個情境的訊息已經到上限' }) })
      expect(track.stop).toHaveBeenCalled()
      expect(screen.getByRole('region', { name: '語音模式' })).toBeInTheDocument()
      act(() => { jest.advanceTimersByTime(150) })
      expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
      expect(screen.getByRole('status')).toHaveTextContent('這個情境的訊息已經到上限')
    } finally {
      jest.useRealTimers()
    }
  })

  it('沒有聲音還在播時，整理卡馬上接手', async () => {
    const onView = jest.fn()
    renderVoice(base, true, onView)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    act(() => { FakeSocket.last!.onopen?.() })
    act(() => { FakeSocket.last!.receive({ type: 'view', view: final }) })
    expect(onView).toHaveBeenCalledWith(final)
  })

  it('播完前按「切換回文字模式」：立刻停，留著的畫面馬上交出去', async () => {
    const { socket, onView } = await speaking()
    act(() => { socket.receive({ type: 'view', view: final }) })
    expect(onView).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(onView).toHaveBeenCalledWith(final)
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
  })

  it('對話中的畫面照常馬上更新，不等聲音播完', async () => {
    const { socket, onView } = await speaking()
    act(() => { socket.receive({ type: 'view', view: base }) })
    expect(onView).toHaveBeenCalledWith(base)
  })
})

describe('新情境的開場（useSoloVoice）', () => {
  it('念開場的字幕不進聊天：畫面上已經有那則開場，不會出現第二則', async () => {
    const onSaid = jest.fn()
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} onSaid={onSaid} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.receive({ type: 'caption', text: '那如果今天是你的朋友呢？', opening: true }) })
    expect(onSaid).not.toHaveBeenCalled()
    // Full screen still shows what is being said.
    fireEvent.click(screen.getByRole('button', { name: '全螢幕' }))
    expect(screen.getByText('那如果今天是你的朋友呢？')).toBeInTheDocument()
    // The next ordinary reply goes to the chat as before.
    act(() => { socket.receive({ type: 'caption', text: '為什麼？' }) })
    expect(onSaid).toHaveBeenLastCalledWith([{ role: 'tutor', text: '為什麼？' }])
  })
})

describe('語音模式的取消與重啟（useSoloVoice）', () => {
  function pendingMic() {
    const tracks: Array<{ stop: jest.Mock }> = []
    const waiting: Array<(stream: unknown) => void> = []
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: jest.fn(() => new Promise(resolve => { waiting.push(resolve) })),
      },
    })
    const grant = (index: number) => {
      const track = { stop: jest.fn() }
      tracks[index] = track
      waiting[index]({ getTracks: () => [track] })
    }
    return { grant, tracks }
  }

  it('等麥克風授權時按切回打字：晚到的授權不開連線，麥克風立刻關掉', async () => {
    const mic = pendingMic()
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    await act(async () => { mic.grant(0) })
    expect(FakeSocket.last).toBeNull()
    expect(mic.tracks[0].stop).toHaveBeenCalled()
  })

  it('等授權時離開頁面也一樣', async () => {
    const mic = pendingMic()
    const view = render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    view.unmount()
    await act(async () => { mic.grant(0) })
    expect(FakeSocket.last).toBeNull()
    expect(mic.tracks[0].stop).toHaveBeenCalled()
  })

  it('重新開啟後，舊的那次晚到不會開第二條連線，也干擾不到新的', async () => {
    const mic = pendingMic()
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    await act(async () => { mic.grant(1) })
    const current = FakeSocket.last!
    act(() => { current.onopen?.() })
    await act(async () => { mic.grant(0) })
    expect(FakeSocket.last).toBe(current)
    expect(mic.tracks[0].stop).toHaveBeenCalled()
    expect(mic.tracks[1].stop).not.toHaveBeenCalled()
    expect(screen.getByRole('region', { name: '語音模式' })).toHaveTextContent('正在聽你說…')
  })

  it('舊連線關掉後晚到的訊息不會改到新連線的畫面', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const old = FakeSocket.last!
    act(() => { old.onopen?.() })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const current = FakeSocket.last!
    act(() => { current.onopen?.() })
    act(() => { old.receive({ type: 'student', text: '舊的那句' }) })
    expect(screen.queryByText('你說：舊的那句')).toBeNull()
    expect(screen.getByRole('region', { name: '語音模式' })).toHaveTextContent('正在聽你說…')
  })
})

describe('學生插話：瀏覽器自己偵測，只回報播了幾毫秒（Fizzy 12/11）', () => {
  // 100 ms of 48 kHz microphone: 0.1 is a student talking over Socrates (well above the barge-in
  // threshold), 0.02 is talking at an ordinary level (above 開口 34, below barge-in 62).
  const frame = (value: number) => ({ inputBuffer: { getChannelData: () => new Float32Array(4800).fill(value) } })
  const mic = (value: number, times = 1) => { for (let i = 0; i < times; i += 1) act(() => { processor.onaudioprocess?.(frame(value)) }) }
  const status = () => screen.getByRole('region', { name: '語音模式' }).querySelector('.solo-voice__status')!.textContent
  const reports = (socket: FakeSocket) => socket.sent.filter((m): m is string => typeof m === 'string').map(m => JSON.parse(m))
  const audioSent = (socket: FakeSocket) => socket.sent.filter(m => typeof m !== 'string').length

  async function playing(seconds = 2) {
    sources = []
    const onSaid = jest.fn()
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} onSaid={onSaid} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => { socket.receive({ type: 'caption', text: '你說不能主動害人，那主動指的是什麼？' }) })
    act(() => { socket.onmessage?.({ data: new Int16Array(24000 * seconds).fill(1000).buffer } as MessageEvent) })
    return { socket, onSaid, context: FakeAudioContext.last! }
  }

  it('聲音在播時學生開口：立刻停播、回報播了幾毫秒、狀態變成聆聽，開口前 300 ms 的聲音補送', async () => {
    const { socket, context } = await playing()
    context.currentTime = 0.8
    mic(0.1)
    expect(sources[0].stop).not.toHaveBeenCalled()  // one loud frame is not yet talking
    mic(0.1)
    expect(sources[0].stop).toHaveBeenCalled()
    expect(reports(socket)).toEqual([{ type: 'heard', reply: 0, ms: 800 }])
    expect(status()).toBe('正在聽你說…')
    // While Socrates was playing nothing went to the backend; the frames since the student began
    // go now, so their first words are not lost.
    expect(audioSent(socket)).toBe(2)
    mic(0.1)
    expect(audioSent(socket)).toBe(3)
  })

  it('音量沒到插話門檻（喇叭回授、背景聲）：不打斷，麥克風的聲音也不送給後端', async () => {
    const { socket, context } = await playing()
    context.currentTime = 0.5
    mic(0.02, 10)
    expect(sources[0].stop).not.toHaveBeenCalled()
    expect(reports(socket)).toEqual([])
    expect(audioSent(socket)).toBe(0)
    expect(status()).toBe('蘇格拉底說話中')
  })

  it('收到伺服器的打斷時一樣停止並回報', async () => {
    const { socket, context } = await playing()
    context.currentTime = 0.5
    act(() => { socket.receive({ type: 'interrupted' }) })
    expect(sources[0].stop).toHaveBeenCalled()
    expect(reports(socket)).toEqual([{ type: 'heard', reply: 0, ms: 500 }])
    // The browser already stopped it: a later stop from the server reports nothing more.
    act(() => { socket.receive({ type: 'interrupted' }) })
    expect(reports(socket)).toHaveLength(1)
  })

  it('回報的是哪一則：前一則講完（turn_complete）之後的聲音算下一則，毫秒從這一則開始算', async () => {
    const { socket, context } = await playing(1)
    act(() => { socket.receive({ type: 'turn_complete' }) })
    context.currentTime = 1.5  // the first reply (1 s) played out
    act(() => { socket.onmessage?.({ data: new Int16Array(48000).fill(1000).buffer } as MessageEvent) })
    context.currentTime = 2.1
    mic(0.1, 2)
    expect(reports(socket)).toEqual([{ type: 'heard', reply: 1, ms: 600 }])
  })

  it('聊天室最後一則蘇格拉底的話換成截斷後的，不多出一則；字幕也換掉', async () => {
    const { socket, onSaid } = await playing()
    mic(0.1, 2)
    act(() => { socket.receive({ type: 'cut', text: '你說不能主動害\u22ef' }) })
    expect(onSaid).toHaveBeenLastCalledWith([{ role: 'tutor', text: '你說不能主動害\u22ef' }])
    fireEvent.click(screen.getByRole('button', { name: /全螢幕/ }))
    expect(screen.getByText('你說不能主動害\u22ef')).toBeInTheDocument()
    expect(screen.queryByText('你說不能主動害人，那主動指的是什麼？')).toBeNull()
  })

  it('沒有聲音在播時，大聲說話只是平常的開口，不回報', async () => {
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    mic(0.1, 3)
    expect(reports(socket)).toEqual([])
    expect(audioSent(socket)).toBe(3)
  })
})
