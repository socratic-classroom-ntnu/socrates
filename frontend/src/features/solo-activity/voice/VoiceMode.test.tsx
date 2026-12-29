import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { openSoloVoiceSocket } from '../../../contract/classroomClient'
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

function renderVoice(view: SoloAttemptView, voiceOn = true, onView = jest.fn(), slot: HTMLElement | null = null, practice = false) {
  render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: voiceOn }}>
    <VoiceMode view={view} onView={onView} slot={slot} practice={practice} composer={() => <textarea aria-label="打字回答" />} />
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
  window.localStorage.clear()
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
      <VoiceMode view={view} onView={onView} slot={slot} composer={() => <textarea aria-label="打字回答" />} />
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

  it('手機的「老師的資料／查一查」：打字時在輸入框裡，語音開著時在狀態列裡', async () => {
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} dock={<div data-testid="dock" />}
        composer={() => <section aria-label="打字回答"><div data-testid="dock" /></section>} />
    </PublicConfigProvider>)
    expect(screen.getAllByTestId('dock')).toHaveLength(1)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(screen.getAllByTestId('dock')).toHaveLength(1)
    expect(screen.getByTestId('dock').closest('.solo-composer--voice')).not.toBeNull()
  })

  it('手機的確認想法：狀態列排在頁面給的位置，不留在對話捲動區裡蓋住卡片的按鈕', async () => {
    const barSlot = document.body.appendChild(document.createElement('div'))
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={base} onView={jest.fn()} barSlot={barSlot} />
    </PublicConfigProvider>)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(barSlot).toContainElement(screen.getByRole('button', { name: '切換回文字模式' }))
    expect(document.querySelectorAll('.solo-composer--voice')).toHaveLength(1)
    barSlot.remove()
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
  it('待命的卡、開著的卡與全螢幕都是同一顆 Hoberman 球：卡上用深底配色，全螢幕可用淺底配色', async () => {
    window.localStorage.setItem('solo:voice-theme', 'light')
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
  it.each([null, 'dark', 'light', 'invalid'])('儲存值 %s 只有 light 用淺色', async value => {
    if (value !== null) window.localStorage.setItem('solo:voice-theme', value)
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全螢幕' })) })
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', String(value !== 'light'))
  })

  it('讀不到儲存值也預設深色，仍可切回淺色並記住選擇', async () => {
    const read = jest.spyOn(window.localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    try {
      renderVoice(base)
    } finally {
      read.mockRestore()
    }
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全螢幕' })) })
    expect(screen.getByRole('dialog')).toHaveClass('solo-voice--dark')
    fireEvent.click(screen.getByRole('switch'))
    expect(screen.getByRole('dialog')).not.toHaveClass('solo-voice--dark')
    expect(window.localStorage.getItem('solo:voice-theme')).toBe('light')
  })

  it('卡片上的「全螢幕」是圖示按鈕，滑過會說「全螢幕」', () => {
    renderVoice(base)
    const enter = screen.getByRole('button', { name: '全螢幕' })
    expect(enter).toHaveTextContent('')
    expect(enter).toHaveAttribute('title', '全螢幕')
    expect(enter.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('全螢幕右上角有深淺色開關：已選淺色，切到深色後背景與球都換深色，下次全螢幕還記得', async () => {
    window.localStorage.setItem('solo:voice-theme', 'light')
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
      <VoiceMode view={base} onView={onView} onSaid={onSaid} composer={() => <textarea aria-label="打字回答" />} />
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

  it('上一句分析完時下一句已經在講：view 換掉存好的，還沒存的話留著、字幕接著長', async () => {
    const { socket, onView, last } = await startWithSaid()
    act(() => {
      socket.receive({ type: 'student', text: '我不拉' })
      socket.receive({ type: 'caption', text: '為什麼不拉？' })
      socket.receive({ type: 'turn_complete' })
      socket.receive({ type: 'student', text: '因為是我害的' })
      socket.receive({ type: 'caption', text: '你說的害是什麼？' })
    })
    const unstored = [{ role: 'student', text: '因為是我害的' }, { role: 'tutor', text: '你說的害是什麼？' }]
    act(() => { socket.receive({ type: 'view', view: { ...base, state: 'in_dialogue' }, unstored }) })
    expect(onView).toHaveBeenCalled()
    expect(last()).toEqual(unstored)
    act(() => { socket.receive({ type: 'caption', text: '你說的害是什麼？跟開關有關嗎？' }) })
    expect(last()).toEqual([unstored[0], { role: 'tutor', text: '你說的害是什麼？跟開關有關嗎？' }])
    act(() => { socket.receive({ type: 'view', view: { ...base, state: 'in_dialogue' } }) })
    expect(last()).toEqual([])
  })

  it('插話打斷的不是最新那一行時，照後端給的清單換，不改到別句', async () => {
    const { socket, last } = await startWithSaid()
    act(() => {
      socket.receive({ type: 'student', text: '我不拉' })
      socket.receive({ type: 'caption', text: '為什麼不拉？是因為主動嗎？' })
      socket.receive({ type: 'turn_complete' })
      socket.receive({ type: 'student', text: '等一下' })
      socket.receive({ type: 'caption', text: '好，你說。' })
    })
    const unstored = [
      { role: 'student', text: '我不拉' }, { role: 'tutor', text: '為什麼不拉⋯' },
      { role: 'student', text: '等一下' }, { role: 'tutor', text: '好，你說。' },
    ]
    act(() => { socket.receive({ type: 'cut', text: '為什麼不拉⋯', unstored }) })
    expect(last()).toEqual(unstored)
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

  it('連講兩句就切換：一次存一輪，讀到哪句才收哪句，還沒存的不消失', async () => {
    const { last, show } = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const socket = FakeSocket.last!
    act(() => { socket.onopen?.() })
    act(() => {
      socket.receive({ type: 'student', text: '對' })
      socket.receive({ type: 'caption', text: '為什麼？' })
      socket.receive({ type: 'turn_complete' })
      socket.receive({ type: 'student', text: '對' })
      socket.receive({ type: 'caption', text: '能多說一點嗎？' })
    })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    const second = [{ role: 'student', text: '對' }, { role: 'tutor', text: '能多說一點嗎？' }]
    act(() => { show({ ...base, messages: stored('對', '為什麼？') } as SoloAttemptView) })
    expect(last()).toEqual(second)
    // 同一份再讀到一次：已經收過的訊息不會再收掉一句一樣的話。
    act(() => { show({ ...base, state: 'awaiting_tutor', available_actions: [], messages: stored('對', '為什麼？') } as SoloAttemptView) })
    expect(last()).toEqual(second)
    act(() => { show({ ...base, state: 'awaiting_tutor', available_actions: [], messages: stored('對', '為什麼？', '對') } as SoloAttemptView) })
    expect(last()).toEqual([second[1]])
    act(() => { show({ ...base, messages: stored('對', '為什麼？', '對', '能多說一點嗎？') } as SoloAttemptView) })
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

  /** 連講三句就切回打字：第一句存好、還在分析，滿 22 秒後仍欠著回覆。 */
  async function leftWithThree() {
    const page = leavingVoice()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    const ws = FakeSocket.last!
    act(() => { ws.onopen?.() })
    act(() => {
      for (const n of ['一', '二', '三']) {
        ws.receive({ type: 'student', text: `學生${n}` })
        ws.receive({ type: 'caption', text: `回覆${n}？` })
        ws.receive({ type: 'turn_complete' })
      }
    })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    act(() => { page.show(waitingWith('學生一')) })
    await act(async () => { jest.advanceTimersByTime(22100) })
    return { ...page, texts: () => page.last()!.map(line => line.text) }
  }
  const waitingWith = (...texts: string[]) => ({ ...base, state: 'awaiting_tutor', available_actions: [], messages: stored(...texts) }) as SoloAttemptView
  const unsaved = ['回覆一？', '學生二', '回覆二？', '學生三', '回覆三？']

  describe('滿 22 秒，後端還在分析', () => {
    beforeEach(() => { jest.useFakeTimers() })
    afterEach(() => { jest.useRealTimers() })

    it('還沒存的話留著，存好一句才收一句', async () => {
      const { texts, show } = await leftWithThree()
      expect(texts()).toEqual(unsaved)
      act(() => { show(waitingWith('學生一', '回覆一？', '學生二')) })
      expect(texts()).toEqual(['回覆二？', '學生三', '回覆三？'])
      act(() => { show(waitingWith('學生一', '回覆一？', '學生二', '回覆二？', '學生三')) })
      expect(texts()).toEqual(['回覆三？'])
      act(() => { show({ ...base, messages: stored('學生一', '回覆一？', '學生二', '回覆二？', '學生三', '回覆三？') } as SoloAttemptView) })
      expect(texts()).toEqual([])
    })

    it.each([
      ['導師失敗', { state: 'tutor_unavailable', available_actions: ['retry'] }],
      ['活動結束', { state: 'in_dialogue', available_actions: [] }],
    ])('%s，不再欠回覆：沒有新訊息也收掉，不會一直留著', async (_, now) => {
      const { texts, show } = await leftWithThree()
      expect(texts()).toEqual(unsaved)
      act(() => { show({ ...base, ...now, messages: stored('學生一') } as SoloAttemptView) })
      expect(texts()).toEqual([])
    })

    it('一直停在等回覆：最後一次存好後 150 秒才收掉', async () => {
      const { texts, show } = await leftWithThree()
      act(() => { jest.advanceTimersByTime(100000) })
      act(() => { show(waitingWith('學生一', '回覆一？', '學生二')) })
      act(() => { jest.advanceTimersByTime(149000) })
      expect(texts()).toEqual(['回覆二？', '學生三', '回覆三？'])
      act(() => { jest.advanceTimersByTime(1000) })
      expect(texts()).toEqual([])
    })
  })

  it('22 秒內導師就失敗、沒有新訊息：到期時收掉', async () => {
    jest.useFakeTimers()
    try {
      const { last, show } = leavingVoice()
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
      const ws = FakeSocket.last!
      act(() => { ws.onopen?.() })
      act(() => { ws.receive({ type: 'student', text: '我不拉' }) })
      fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
      act(() => { show({ ...base, state: 'tutor_unavailable', available_actions: ['retry'] } as SoloAttemptView) })
      expect(last()).toEqual([{ role: 'student', text: '我不拉' }])
      await act(async () => { jest.advanceTimersByTime(22100) })
      expect(last()).toEqual([])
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

describe('全螢幕退出後，待命卡只出現在左欄', () => {
  let slot: HTMLDivElement
  beforeEach(() => {
    slot = document.createElement('div')
    document.body.append(slot)
  })
  afterEach(() => {
    slot.remove()
    jest.useRealTimers()
  })

  async function startFull() {
    renderVoice(base, true, jest.fn(), slot)
    await act(async () => { fireEvent.click(within(slot).getByRole('button', { name: '全螢幕' })) })
  }

  function backToTyping() {
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('textbox')).toBeInTheDocument()
    expect(slot).toContainElement(screen.getByRole('button', { name: '開始語音模式' }))
  }

  it('沒有 AudioContext', async () => {
    Reflect.deleteProperty(window, 'AudioContext')
    await startFull()
    expect(screen.getByRole('status')).toHaveTextContent('不支援語音模式')
    backToTyping()
  })

  it('拒絕麥克風', async () => {
    jest.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
    await startFull()
    expect(screen.getByRole('status')).toHaveTextContent('麥克風權限被拒')
    backToTyping()
  })

  it('無法建立連線時也釋放麥克風', async () => {
    const stop = jest.fn()
    jest.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce({ getTracks: () => [{ stop }] } as unknown as MediaStream)
    jest.mocked(openSoloVoiceSocket).mockImplementationOnce(() => { throw new Error('offline') })
    await startFull()
    expect(stop).toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('語音服務出錯了')
    backToTyping()
  })

  it.each([1000, 1006])('連線以 %i 關閉，沒有結束訊息', async code => {
    await startFull()
    act(() => { FakeSocket.last!.onclose?.({ code } as CloseEvent) })
    backToTyping()
  })

  it('收到切回打字與正常關閉，要讓剩餘音訊播完', async () => {
    jest.useFakeTimers()
    await startFull()
    const socket = FakeSocket.last!
    act(() => {
      socket.onmessage?.({ data: new Int16Array(2400).buffer } as MessageEvent)
      socket.receive({ type: 'to_typing', reason: 'idle', text: '暫停' })
      socket.onclose?.({ code: 1000 } as CloseEvent)
      jest.advanceTimersByTime(50)
    })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(slot).toBeEmptyDOMElement()
    act(() => { jest.advanceTimersByTime(60) })
    backToTyping()
  })

  it('縮小再手動切換文字模式', async () => {
    await startFull()
    fireEvent.click(screen.getByRole('button', { name: '縮小' }))
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    backToTyping()
  })
})

describe('語音停止的原因用讀者的語言', () => {
  const REASONS = ['done', 'capped', 'ended', 'quota', 'disabled', 'idle', 'error', 'unavailable', 'practice_quota']
  const START = { 'zh-Hant': '全螢幕', 'zh-Hans': '全屏', en: 'Full screen', es: 'Pantalla completa' } as const

  async function stopped(locale: keyof typeof START, reason: string) {
    applyLocale(locale)
    renderVoice(base)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: START[locale] })) })
    act(() => { FakeSocket.last!.receive({ type: 'to_typing', reason, text: '後端的中文' }) })
    return screen.getByRole('status').textContent!
  }
  afterEach(() => { applyLocale('zh-Hant') })

  it.each((Object.keys(START) as (keyof typeof START)[]).flatMap(locale => REASONS.map(reason => [locale, reason] as const)))(
    '%s：%s', async (locale, reason) => {
      const said = await stopped(locale, reason)
      expect(said).not.toContain('後端的中文')
      expect(said).not.toContain('voice.')
      expect(/[\u3400-\u9fff]/.test(said)).toBe(locale.startsWith('zh'))
    })

  it('不認得的原因才用後端的文字', async () => {
    expect(await stopped('en', 'something_new')).toContain('後端的中文')
  })
})

describe('同頁能否再開啟語音', () => {
  async function firstStart(practice = false) {
    renderVoice(base, true, jest.fn(), null, practice)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全螢幕' })) })
    return FakeSocket.last!
  }

  it.each(['disabled', 'quota', 'unavailable'])('第一次啟動即被拒絕：%s 保留原因、收起卡片', async reason => {
    const socket = await firstStart()
    act(() => {
      socket.receive({ type: 'to_typing', reason, text: '請改用文字' })
      socket.onclose?.({ code: 4403 } as CloseEvent)
    })
    expect(screen.getByRole('status')).toHaveTextContent({ disabled: '語音模式已關閉', quota: '今天的語音時間用完了', unavailable: '這段對話已無法使用' }[reason]!)
    expect(screen.queryByRole('button', { name: '開始語音模式' })).toBeNull()
    expect(document.querySelector('.solo-voice')).toBeNull()
    expect(screen.getByRole('textbox')).toBeEnabled()
  })

  it('自己的練習不能用時，說的是練習', async () => {
    const socket = await firstStart(true)
    act(() => {
      socket.receive({ type: 'to_typing', reason: 'unavailable', text: '請改用文字' })
      socket.onclose?.({ code: 4403 } as CloseEvent)
    })
    expect(screen.getByRole('status')).toHaveTextContent('這筆練習已無法使用')
  })

  it('只收到拒絕碼 4403 也收起入口', async () => {
    const socket = await firstStart()
    act(() => { socket.onclose?.({ code: 4403 } as CloseEvent) })
    expect(screen.getByRole('status')).toHaveTextContent('語音模式目前無法使用')
    expect(document.querySelector('.solo-voice')).toBeNull()
  })

  // A bare 4409 is SOLO_ACTION_UNAVAILABLE: only this moment of the attempt cannot take voice
  // (Fizzy 12/16, Q1 = B), so the entry stays for the next spoken step.
  it('只收到 4409（這一刻不能開語音）時說明原因，入口留著可以再按', async () => {
    const socket = await firstStart()
    act(() => { socket.onclose?.({ code: 4409 } as CloseEvent) })
    expect(screen.getByRole('status')).toHaveTextContent('語音模式目前無法使用')
    expect(document.querySelector('.solo-voice--idle')).not.toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(FakeSocket.last).not.toBe(socket)
  })

  it.each(['idle', 'error'])('%s 仍可重新開始', async reason => {
    const socket = await firstStart()
    act(() => { socket.receive({ type: 'to_typing', reason, text: '稍後再試' }) })
    expect(screen.getByRole('status')).toHaveTextContent(reason === 'idle' ? '一段時間沒有聽到你說話' : '語音服務暫時無法使用')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '開始語音模式' })) })
    expect(FakeSocket.last).not.toBe(socket)
  })

  it.each(['quota', 'idle'])('結束 %s 又收到連線錯誤時，播完後顯示錯誤，入口依結束原因', async reason => {
    jest.useFakeTimers()
    try {
      const socket = await firstStart()
      act(() => {
        socket.onmessage?.({ data: new Int16Array(2400).buffer } as MessageEvent)
        socket.receive({ type: 'to_typing', reason, text: '結束' })
        socket.onclose?.({ code: 4409 } as CloseEvent)
      })
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      act(() => { jest.advanceTimersByTime(110) })
      expect(screen.getByRole('status')).toHaveTextContent('語音模式目前無法使用')
      expect(Boolean(document.querySelector('.solo-voice--idle'))).toBe(reason === 'idle')
    } finally {
      jest.useRealTimers()
    }
  })
})

describe('傳給輸入框的語音入口', () => {
  function composer(view = base) {
    render(<PublicConfigProvider initial={{ group_mode: true, voice_mode: true }}>
      <VoiceMode view={view} onView={jest.fn()} composer={entry => entry
        ? <button disabled={!entry.startable} onClick={entry.startFull}>輸入框入口</button>
        : <textarea aria-label="只打字" />} />
    </PublicConfigProvider>)
  }

  // The backend decides whether voice is offered for this attempt (voice_available), not the public switch.
  it('關閉時只打字', () => {
    composer({ ...base, voice_available: false })
    expect(screen.getByRole('textbox', { name: '只打字' })).toBeInTheDocument()
  })

  it('後端沒有說話動作時傳入停用的入口', () => {
    composer({ ...base, available_actions: [] })
    expect(screen.getByRole('button', { name: '輸入框入口' })).toBeDisabled()
  })

  it('按下直接進全螢幕，額度用盡後只打字', async () => {
    composer()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '輸入框入口' })) })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByText('輸入框入口')).toBeNull()
    act(() => { FakeSocket.last!.receive({ type: 'to_typing', reason: 'quota', text: '額度用完' }) })
    expect(screen.getByRole('textbox', { name: '只打字' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('今天的語音時間用完了')
  })
})

describe('手機浮動語音卡', () => {
  const originalWidth = window.innerWidth
  const originalHeight = window.innerHeight
  const originalViewport = window.visualViewport
  const viewport = Object.assign(new EventTarget(), { width: 375, height: 812, offsetTop: 0, offsetLeft: 0 })
  let slot: HTMLDivElement
  let topbar: HTMLElement
  let barTop: number
  const capture = jest.fn()

  function card() { return within(slot).getByRole('region', { name: '語音模式' }) }
  const expand = () => within(card()).getByRole('button', { name: '全螢幕' })
  function point(target: HTMLElement, type: string, x: number, y: number) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y })
    fireEvent(target, Object.assign(event, { pointerId: 7, isPrimary: true }))
  }
  function drag(x: number, y: number, target = card()) {
    const rect = card().getBoundingClientRect()
    point(target, 'pointerdown', rect.left + 10, rect.top + 10)
    point(target, 'pointermove', x + 10, y + 10)
    point(target, 'pointerup', x + 10, y + 10)
  }
  async function start() {
    await act(async () => { fireEvent.click(within(slot).getByRole('button', { name: '開始語音模式' })) })
  }
  beforeEach(() => {
    slot = document.body.appendChild(document.createElement('div'))
    slot.className = 'solo-voice-slot'
    topbar = document.body.appendChild(document.createElement('header'))
    topbar.className = 'solo-dialogue__topbar'
    barTop = 700
    viewport.height = 812
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    Object.assign(window, { innerWidth: 375, innerHeight: 812 })
    capture.mockClear()
    const measure = HTMLElement.prototype.getBoundingClientRect
    jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === topbar) return { bottom: 56 } as DOMRect
      if (this.matches('.solo-composer--voice')) return { top: barTop } as DOMRect
      if (this.matches('.solo-voice')) {
        this.setPointerCapture = capture
        const left = parseFloat(this.style.left || '251')
        const top = parseFloat(this.style.top || '138')
        return { left, top, width: 112, height: 120, bottom: top + 120, right: left + 112 } as DOMRect
      }
      return measure.call(this)
    })
    renderVoice(base, true, jest.fn(), slot)
  })
  afterEach(() => {
    slot.remove()
    topbar.remove()
    Object.assign(window, { innerWidth: originalWidth, innerHeight: originalHeight })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: originalViewport })
    jest.restoreAllMocks()
  })

  it('超過門檻才捕捉指標，移動跟手，放開貼近側', async () => {
    await start()
    const target = expand()
    point(target, 'pointerdown', 275, 150)
    point(target, 'pointermove', 278, 153)
    expect(capture).not.toHaveBeenCalled()
    expect(card().getBoundingClientRect().left).toBe(251)
    point(target, 'pointermove', 120, 250)
    expect(capture).toHaveBeenCalledWith(7)
    expect(card()).toHaveStyle({ left: '96px', top: '238px' })
    point(target, 'pointerup', 120, 250)
    expect(card()).toHaveStyle({ left: '12px', top: '238px' })
    fireEvent.click(target, { detail: 1 })
    expect(screen.queryByRole('dialog')).toBeNull()
    drag(170, 340)
    expect(card()).toHaveStyle({ left: '251px', top: '340px' })
  })

  it('不蓋住頁首或語音列，視窗縮小時以可見範圍為限', async () => {
    await start()
    drag(-80, -300)
    expect(card()).toHaveStyle({ left: '12px', top: '56px' })
    drag(500, 999)
    expect(card()).toHaveStyle({ left: '251px', top: '580px' })
    viewport.height = 420
    viewport.dispatchEvent(new Event('resize'))
    expect(card()).toHaveStyle({ top: '300px' })
    drag(30, 999)
    expect(card()).toHaveStyle({ top: '300px' })
  })

  it('小視窗首次顯示與無 visualViewport 的縮放都限制位置', async () => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: null })
    barTop = 230
    await start()
    expect(card()).toHaveStyle({ top: '110px' })
    window.innerHeight = 210
    fireEvent(window, new Event('resize'))
    expect(card()).toHaveStyle({ top: '90px' })
  })

  it('輕點放大再縮小保留位置，結束後重新開始才回右上', async () => {
    await start()
    drag(45, 300, expand())
    const target = expand()
    point(target, 'pointerdown', 100, 315)
    point(target, 'pointerup', 101, 314)
    fireEvent.click(target)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '縮小' }))
    expect(card()).toHaveStyle({ left: '12px', top: '300px' })
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    await start()
    expect(card().getBoundingClientRect()).toMatchObject({ left: 251, top: 138 })
  })

  it('拖動沒有產生 click 時，不會攔下鍵盤啟用按鈕', async () => {
    await start()
    drag(40, 220)
    fireEvent.click(expand(), { detail: 0 })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('左右安全區與縮放後的可見範圍一起計算', async () => {
    await start()
    card().style.setProperty('--voice-safe-left', '15px')
    card().style.setProperty('--voice-safe-right', '20px')
    card().style.setProperty('--voice-safe-top', '12px')
    card().style.setProperty('--voice-safe-bottom', '18px')
    Object.assign(viewport, { offsetLeft: 30, offsetTop: 90, width: 300, height: 440 })
    try {
      viewport.dispatchEvent(new Event('scroll'))
      expect(card()).toHaveStyle({ left: '186px' })
      drag(-50, -80)
      expect(card()).toHaveStyle({ left: '57px', top: '102px' })
      drag(340, 870)
      expect(card()).toHaveStyle({ left: '186px', top: '392px' })
    } finally {
      Object.assign(viewport, { offsetLeft: 0, offsetTop: 0, width: 375, height: 812 })
    }
  })

  it('取消拖動後不繼續跟手，下一次輕點可放大', async () => {
    await start()
    const target = expand()
    point(target, 'pointerdown', 340, 150)
    point(target, 'pointermove', 110, 250)
    point(target, 'pointercancel', 110, 250)
    const stopped = card().getBoundingClientRect()
    point(target, 'pointermove', 300, 400)
    expect(card().getBoundingClientRect()).toEqual(stopped)
    fireEvent.click(target)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('桌面不能拖動，從桌面回到手機使用預設位置', async () => {
    await start()
    drag(40, 250)
    expect(card()).toHaveStyle({ left: '12px' })
    window.innerWidth = 1280
    fireEvent(window, new Event('resize'))
    capture.mockClear()
    drag(45, 440)
    expect(capture).not.toHaveBeenCalled()
    expect(card().style.left).toBe('')
    expect(card().style.top).toBe('')
    window.innerWidth = 375
    fireEvent(window, new Event('resize'))
    expect(card().getBoundingClientRect()).toMatchObject({ left: 251, top: 138 })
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

describe('語音連線中的麥克風失效', () => {
  const originalPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions')

  function permissions(query?: () => Promise<unknown>) {
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: query && { query } })
  }

  function microphone() {
    const track = Object.assign(new EventTarget(), { readyState: 'live', stop: jest.fn() })
    // Even if a device reports an end during cleanup, deliberate stops are not failures.
    track.stop.mockImplementation(() => track.dispatchEvent(new Event('ended')))
    const media = { getTracks: () => [track] } as unknown as MediaStream
    jest.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValueOnce(media)
    return track
  }

  function permissionStatus() {
    const status = Object.assign(new EventTarget(), { state: 'granted' })
    permissions(async () => status)
    return status
  }

  function deny(status: EventTarget & { state: string }) {
    status.state = 'denied'
    status.dispatchEvent(new Event('change'))
  }

  async function start(open = true) {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '全螢幕' })) })
    const socket = FakeSocket.last!
    if (open) act(() => { socket.onopen?.() })
    return socket
  }

  function expectTyping() {
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('region', { name: '語音模式' })).toBeNull()
    expect(screen.getByRole('textbox', { name: '打字回答' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '開始語音模式' })).toBeEnabled()
  }

  afterEach(() => {
    if (originalPermissions) Object.defineProperty(navigator, 'permissions', originalPermissions)
    else Reflect.deleteProperty(navigator, 'permissions')
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it.each(['missing', 'unsupported', 'granted'])('權限查詢 %s：短暫靜音不退出，音軌結束才提示裝置失效', async mode => {
    if (mode === 'granted') permissionStatus()
    else permissions(mode === 'missing' ? undefined : async () => { throw new TypeError('unsupported') })
    const track = microphone()
    const closeAudio = jest.spyOn(FakeAudioContext.prototype, 'close')
    renderVoice(base)
    const socket = await start()
    const closeSocket = jest.spyOn(socket, 'close')
    act(() => { track.dispatchEvent(new Event('mute')) })
    expect(screen.getByRole('dialog')).toHaveTextContent('正在聽你說')
    act(() => { track.dispatchEvent(new Event('ended')) })
    expectTyping()
    expect(screen.getByRole('status')).toHaveTextContent('找不到可用的麥克風')
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(closeSocket).toHaveBeenCalledTimes(1)
    expect(closeAudio).toHaveBeenCalledTimes(1)
    expect(processor.onaudioprocess).toBeNull()
  })

  it.each([true, false])('權限被撤銷時立即退出，恢復後能重開（已連線 %s）', async open => {
    const status = permissionStatus()
    const track = microphone()
    renderVoice(base)
    const old = await start(open)
    const close = jest.spyOn(old, 'close')
    act(() => {
      deny(status)
      track.dispatchEvent(new Event('ended'))
    })
    expectTyping()
    expect(screen.getByRole('status')).toHaveTextContent('麥克風權限被拒')
    expect(close).toHaveBeenCalledTimes(1)
    expect(track.stop).toHaveBeenCalledTimes(1)
    permissionStatus()
    microphone()
    const current = await start()
    act(() => {
      track.dispatchEvent(new Event('ended'))
      deny(status)
    })
    expect(current).not.toBe(old)
    expect(current.readyState).toBe(1)
    expect(screen.getByRole('dialog')).toHaveTextContent('正在聽你說')
    expect(screen.queryByText(/麥克風權限被拒/)).toBeNull()
  })

  it('等待授權時收到拒絕，稍後抵達的音軌會釋放且不開連線', async () => {
    const status = permissionStatus()
    let grant!: (media: MediaStream) => void
    const pending = new Promise<MediaStream>(resolve => { grant = resolve })
    jest.mocked(navigator.mediaDevices.getUserMedia).mockReturnValueOnce(pending)
    const closeAudio = jest.spyOn(FakeAudioContext.prototype, 'close')
    renderVoice(base)
    await start(false)
    act(() => { deny(status) })
    expectTyping()
    expect(screen.getByRole('status')).toHaveTextContent('麥克風權限被拒')
    const stop = jest.fn()
    await act(async () => { grant({ getTracks: () => [{ stop }] } as unknown as MediaStream) })
    expect(stop).toHaveBeenCalledTimes(1)
    expect(closeAudio).toHaveBeenCalledTimes(1)
    expect(FakeSocket.last).toBeNull()
  })

  it('音軌先結束，權限狀態尚未更新時重新確認原因', async () => {
    permissionStatus()
    const track = microphone()
    renderVoice(base)
    const socket = await start()
    const close = jest.spyOn(socket, 'close')
    permissions(async () => ({ state: 'denied' }))
    await act(async () => { track.dispatchEvent(new Event('ended')) })
    expectTyping()
    expect(screen.getByRole('status')).toHaveTextContent('麥克風權限被拒')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('收音時軌道已經停止，即使沒有 ended 事件也會退出', async () => {
    const track = microphone()
    renderVoice(base)
    const socket = await start()
    track.readyState = 'ended'
    act(() => { processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(4800) } }) })
    expectTyping()
    expect(socket.sent).toHaveLength(0)
    expect(screen.getByRole('status')).toHaveTextContent('找不到可用的麥克風')
  })

  it('取得音軌時已經結束，不開連線', async () => {
    const track = microphone()
    track.readyState = 'ended'
    renderVoice(base)
    await start(false)
    expectTyping()
    expect(FakeSocket.last).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('找不到可用的麥克風')
  })

  it('手動切回文字先移除兩個監聽器，不顯示錯誤', async () => {
    const status = permissionStatus()
    const track = microphone()
    const removeTrack = jest.spyOn(track, 'removeEventListener')
    const removePermission = jest.spyOn(status, 'removeEventListener')
    renderVoice(base)
    await start()
    fireEvent.click(screen.getByRole('button', { name: '縮小' }))
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    act(() => { deny(status) })
    expectTyping()
    expect(screen.queryByRole('status')).toBeNull()
    expect(removeTrack).toHaveBeenCalledWith('ended', expect.any(Function))
    expect(removePermission).toHaveBeenCalledWith('change', expect.any(Function))
  })

  it('後端切回文字時釋放音軌，播放期間的權限變化不打斷最後一句', async () => {
    jest.useFakeTimers()
    const status = permissionStatus()
    const track = microphone()
    renderVoice(base)
    const socket = await start()
    act(() => {
      socket.onmessage?.({ data: new Int16Array(2400).buffer } as MessageEvent)
      socket.receive({ type: 'to_typing', reason: 'idle', text: '已暫停語音' })
      deny(status)
      jest.advanceTimersByTime(50)
    })
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog')).toHaveTextContent('蘇格拉底說話中')
    act(() => { jest.advanceTimersByTime(100) })
    expectTyping()
    expect(screen.getByRole('status')).toHaveTextContent('一段時間沒有聽到你說話')
    expect(track.stop).toHaveBeenCalledTimes(1)
  })

  it('舊連線的權限查詢晚到，不註冊監聽器也不關掉新連線', async () => {
    let resolve!: (status: EventTarget) => void
    const pending = new Promise<EventTarget>(done => { resolve = done })
    permissions(() => pending)
    microphone()
    renderVoice(base)
    await start()
    fireEvent.click(screen.getByRole('button', { name: '切換回文字模式' }))
    permissionStatus()
    microphone()
    const current = await start()
    const old = Object.assign(new EventTarget(), { state: 'denied' })
    const add = jest.spyOn(old, 'addEventListener')
    await act(async () => { resolve(old) })
    expect(add).not.toHaveBeenCalled()
    expect(current.readyState).toBe(1)
    expect(screen.getByRole('dialog')).toHaveTextContent('正在聽你說')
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
