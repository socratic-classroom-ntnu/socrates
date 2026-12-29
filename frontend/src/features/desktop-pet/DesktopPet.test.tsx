import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { DesktopPet } from './DesktopPet'
import { AFFECTION_MAX, rollAffection } from './petAffection'
import { setPetEnabled } from './petPreference'

const ME = 'account-1'

function mockMedia(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: desktop && query.includes('pointer: fine'),
      media: query, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
    }),
  })
}

let play: jest.Mock
let pause: jest.Mock

beforeEach(() => {
  play = jest.fn(() => Promise.resolve())
  pause = jest.fn()
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: play })
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: pause })
  mockMedia(true)
})

const mascot = () => screen.queryByRole('button', { name: /^桌寵/ })
const clickMascot = () => fireEvent.click(mascot() as HTMLElement)
const video = (container: HTMLElement) => container.querySelector('video') as HTMLVideoElement
/** 跳舞那支被 play() 了幾次（其他動作影片也會 play，不算在內）。 */
const dancePlays = () => play.mock.contexts.filter(clip => (clip as HTMLElement).dataset.clip === 'dance').length
/** 現在看得到的是哪一支動作影片。 */
const showing = () => document.querySelector<HTMLVideoElement>('video[data-clip]:not(.offstage)')?.dataset.clip
const clipFor = (name: string) => document.querySelector(`video[data-clip="${name}"]`) as HTMLVideoElement
const affection = () => screen.getByRole('meter', { name: '好感度' }).getAttribute('aria-valuenow')

describe('showing the pet', () => {
  test('shows nothing until the user turns the pet on', () => {
    render(<DesktopPet accountId={ME} />)
    expect(mascot()).not.toBeInTheDocument()
    act(() => setPetEnabled(ME, true))
    expect(mascot()).toBeInTheDocument()
    act(() => setPetEnabled(ME, false))
    expect(mascot()).not.toBeInTheDocument()
  })

  test('stays hidden on a phone or touch device even when turned on', () => {
    mockMedia(false)
    setPetEnabled(ME, true)
    render(<DesktopPet accountId={ME} />)
    expect(mascot()).not.toBeInTheDocument()
  })

  test('stands still on the first frame and shows no table until clicked', () => {
    setPetEnabled(ME, true)
    const { container } = render(<DesktopPet accountId={ME} />)
    expect(video(container).muted).toBe(true)
    expect(video(container).loop).toBe(false)
    expect(dancePlays()).toBe(0)
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})

describe('the pet and its table', () => {
  beforeEach(() => {
    setPetEnabled(ME, true)
    jest.spyOn(Math, 'random').mockReturnValue(0.9) // 不加好感度，單看動作
  })

  test('clicking the pet only opens and closes the table — it does not dance', () => {
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getAllByText('Mr.Ji').length).toBeGreaterThan(0)
    expect(affection()).toBe('1')
    expect(dancePlays()).toBe(0)
    clickMascot()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  test('the table can be closed with its close button', () => {
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '關閉' }))
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  test('the dance button plays the clip from the start with sound', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    video(container).currentTime = 6
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    expect(video(container).muted).toBe(false)
    expect(video(container).currentTime).toBe(0)
    expect(dancePlays()).toBe(1)
  })

  test('goes back to standing quietly when the dance ends', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    fireEvent.ended(video(container))
    expect(video(container).muted).toBe(true)
    expect(pause).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '跳舞' })).toBeInTheDocument()
  })

  test('while dancing the same button stops it and interact is unavailable', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    expect(screen.getByRole('button', { name: '互動' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(video(container).muted).toBe(true)
    expect(screen.getByRole('button', { name: '互動' })).toBeEnabled()
  })

  test('falls back to a silent dance when the browser refuses sound', async () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    clickMascot()
    play.mockRejectedValueOnce(new Error('NotAllowedError')).mockResolvedValue(undefined)
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    await act(async () => { await Promise.resolve() })
    expect(video(container).muted).toBe(true)
    expect(dancePlays()).toBe(2)
  })

  test('interact answers with one of the replies and does not dance', () => {
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(screen.getByText(/今天過得好嗎|你怎麼想呢|再多說一點|一起慢慢想吧|你的想法很有意思|加油，你可以的/)).toBeInTheDocument()
    expect(dancePlays()).toBe(0)
  })

  test('the reply is picked at random', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(screen.getByText('加油，你可以的！')).toBeInTheDocument()
  })
})

describe('affection', () => {
  beforeEach(() => setPetEnabled(ME, true))

  test('a lucky action raises affection by one and tells the user', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(affection()).toBe('2')
    expect(screen.getByText('好感度 +1')).toBeInTheDocument()
  })

  test('an unlucky action leaves it unchanged', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(affection()).toBe('1')
    expect(screen.queryByText('好感度 +1')).not.toBeInTheDocument()
  })

  test('never goes above 10 and is remembered', () => {
    for (let i = 0; i < 20; i++) rollAffection(ME, () => 0)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    expect(affection()).toBe(String(AFFECTION_MAX))
    expect(screen.getByText('好感度已滿')).toBeInTheDocument()
    expect(localStorage.getItem('socrates.desktopPet.affection:account-1')).toBe('10')
  })
})

describe('dragging', () => {
  // jsdom 沒有 PointerEvent，補一個會帶座標與 pointerId 的最小版本，fireEvent.pointer* 才傳得進去
  beforeAll(() => {
    if ('PointerEvent' in window) return
    class FakePointerEvent extends MouseEvent {
      pointerId: number
      constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 0
      }
    }
    Object.defineProperty(window, 'PointerEvent', { configurable: true, value: FakePointerEvent })
  })

  // 以下除了「預設位置」那題，都從一個已知的位置開始拖
  beforeEach(() => {
    setPetEnabled(ME, true)
    localStorage.setItem('socrates.desktopPet.position', JSON.stringify({ right: 104, bottom: 0 }))
  })
  const stage = (container: HTMLElement) => container.firstElementChild as HTMLElement

  function drag(from: [number, number], to: [number, number]) {
    const el = mascot() as HTMLElement
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: to[0], clientY: to[1] })
    fireEvent.pointerUp(el, { pointerId: 1, clientX: to[0], clientY: to[1] })
    fireEvent.click(el)
  }

  test('starts at the lower left beside the sidebar, not on the page content on the right', () => {
    localStorage.removeItem('socrates.desktopPet.position')
    const { container } = render(<DesktopPet accountId={ME} />)
    expect(stage(container).style.right).toBe(`${window.innerWidth - 128 - 56}px`)
    expect(stage(container).style.bottom).toBe('112px')
  })

  test('only the figure takes clicks: the transparent video frame lets them through to the page', () => {
    render(<DesktopPet accountId={ME} />)
    const hit = (mascot() as HTMLElement).querySelector('span[aria-hidden="true"]') as HTMLElement
    expect(hit).toBeInTheDocument()
    expect(mascot()).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(hit) // 點在人物上仍然打開角色表
    expect(mascot()).toHaveAttribute('aria-expanded', 'true')
  })

  test('shrinking the window and growing it back returns the pet to where the user left it', () => {
    localStorage.setItem('socrates.desktopPet.position', JSON.stringify({ right: 500, bottom: 300 }))
    const { container } = render(<DesktopPet accountId={ME} />)
    const resize = (width: number, height: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
      act(() => { window.dispatchEvent(new Event('resize')) })
    }
    const before = { width: window.innerWidth, height: window.innerHeight }
    resize(400, 300)
    expect(stage(container).style.right).toBe('272px')
    expect(stage(container).style.bottom).toBe('150px')
    resize(before.width, before.height)
    expect(stage(container).style.right).toBe('500px')
    expect(stage(container).style.bottom).toBe('300px')
  })

  test('dragging moves the pet by the distance dragged and remembers it', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    drag([700, 700], [600, 640]) // 往左 100、往上 60
    expect(stage(container).style.right).toBe('204px')
    expect(stage(container).style.bottom).toBe('60px')
    expect(JSON.parse(localStorage.getItem('socrates.desktopPet.position') ?? '{}')).toEqual({ right: 204, bottom: 60 })
  })

  test('letting go after a drag does not open the table, a plain click still does', () => {
    render(<DesktopPet accountId={ME} />)
    drag([700, 700], [600, 640])
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    clickMascot()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  test('a tiny wobble while clicking is not a drag', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    drag([700, 700], [702, 701])
    expect(stage(container).style.right).toBe('104px')
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  test('cannot be dragged out of the window', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    drag([700, 700], [5000, 5000])
    expect(stage(container).style.right).toBe('0px')
    expect(stage(container).style.bottom).toBe('0px')
  })

  test('opens the position it was left at next time', () => {
    localStorage.setItem('socrates.desktopPet.position', JSON.stringify({ right: 300, bottom: 40 }))
    const { container } = render(<DesktopPet accountId={ME} />)
    expect(stage(container).style.right).toBe('300px')
    expect(stage(container).style.bottom).toBe('40px')
  })

  test('arrow keys nudge it for people without a mouse', () => {
    const { container } = render(<DesktopPet accountId={ME} />)
    fireEvent.keyDown(mascot() as HTMLElement, { key: 'ArrowLeft' })
    fireEvent.keyDown(mascot() as HTMLElement, { key: 'ArrowUp' })
    expect(stage(container).style.right).toBe('120px')
    expect(stage(container).style.bottom).toBe('16px')
  })
})

describe('the game button', () => {
  beforeEach(() => setPetEnabled(ME, true))

  const names = { 0: '貪吃蛇', 0.5: '跑酷', 0.99: '吃豆人' } as const

  test.each(Object.entries(names))('a random number %s picks %s and opens its window', (value, name) => {
    jest.spyOn(Math, 'random').mockReturnValue(Number(value))
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '遊戲' }))
    expect(screen.getByRole('dialog', { name })).toBeInTheDocument()
  })

  test('the window sits outside the pet box, whose pointer-events: none would make its buttons unclickable', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const { container } = render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '遊戲' }))
    const dialog = screen.getByRole('dialog')
    expect(container.querySelector('.pet')?.contains(dialog)).toBe(false)
    expect(container.contains(dialog)).toBe(true)
    fireEvent.click(within(dialog).getByRole('button', { name: '關閉' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('closing the window leaves the pet and its table where they were', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '遊戲' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  test('playing again draws a fresh game, even when it is the same one', () => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(0)
    const frames: Array<(now: number) => void> = []
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length })
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
    let clock = 0
    jest.spyOn(performance, 'now').mockImplementation(() => clock)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '遊戲' }))
    fireEvent.keyDown(window, { key: 'ArrowUp' }) // 貪吃蛇一路往上撞牆
    for (let i = 0; i < 200 && !screen.queryByText('遊戲結束'); i++) {
      clock += 16
      const pending = frames.splice(0)
      act(() => pending.forEach(frame => frame(clock)))
    }
    expect(screen.getByText('遊戲結束')).toBeInTheDocument()
    random.mockReturnValue(0.99)
    fireEvent.click(screen.getByRole('button', { name: '再來一場（隨機）' }))
    expect(screen.getByRole('dialog', { name: '吃豆人' })).toBeInTheDocument()
    expect(screen.queryByText('遊戲結束')).not.toBeInTheDocument()
  })

  test('is unavailable while dancing', () => {
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    expect(screen.getByRole('button', { name: '遊戲' })).toBeDisabled()
  })
})

describe('what Mr.Ji does', () => {
  beforeEach(() => {
    setPetEnabled(ME, true)
    jest.spyOn(Math, 'random').mockReturnValue(0.9) // 不加好感度
  })
  const interact = () => { clickMascot(); fireEvent.click(screen.getByRole('button', { name: '互動' })) }

  test('waves when he shows up, then stands breathing', () => {
    render(<DesktopPet accountId={ME} />)
    expect(showing()).toBe('wave')
    fireEvent.ended(clipFor('wave'))
    expect(showing()).toBe('idle')
    expect(clipFor('idle').loop).toBe(true)
  })

  test('jumps when you interact, every time', () => {
    render(<DesktopPet accountId={ME} />)
    interact()
    expect(showing()).toBe('jump')
    clipFor('jump').currentTime = 2
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(clipFor('jump').currentTime).toBe(0)
    fireEvent.ended(clipFor('jump'))
    expect(showing()).toBe('idle')
  })

  test('cheers after the jump when the affection went up', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0)
    render(<DesktopPet accountId={ME} />)
    interact()
    expect(showing()).toBe('jump') // 先做完手上的動作
    fireEvent.ended(clipFor('jump'))
    expect(showing()).toBe('cheer')
    fireEvent.ended(clipFor('cheer'))
    expect(showing()).toBe('idle')
  })

  test('stands quietly for people who asked for less motion', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('pointer: fine') || query.includes('prefers-reduced-motion'), media: query, onchange: null,
        addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
      }),
    })
    render(<DesktopPet accountId={ME} />)
    expect(showing()).toBe('idle')
    expect(play).not.toHaveBeenCalled()
  })
})

describe('the stage', () => {
  beforeEach(() => {
    setPetEnabled(ME, true)
    jest.spyOn(Math, 'random').mockReturnValue(0) // 擲骰一律中：互動一次就 +1
  })
  const setAffection = (value: number) => localStorage.setItem('socrates.desktopPet.affection:account-1', String(value))
  const interact = () => { clickMascot(); fireEvent.click(screen.getByRole('button', { name: '互動' })) }

  test('has no stage button: it opens by itself when the hearts get there', () => {
    setAffection(9)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    expect(screen.queryByRole('button', { name: '舞台' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('opens by itself and plays the video when the affection reaches 5, then closes again', () => {
    setAffection(4)
    const { container } = render(<DesktopPet accountId={ME} />)
    interact()
    const dialog = screen.getByRole('dialog', { name: 'Mr.Ji 的舞台' })
    expect(container.querySelector('.pet')?.contains(dialog)).toBe(false) // 同遊戲視窗：不能放在 pointer-events: none 裡
    const clips = dialog.querySelectorAll('video')
    expect(clips).toHaveLength(1) // 去背的 Mr.Ji 直接在台上跳，沒有別的背景影片
    expect(clips[0]).toHaveAttribute('src')
    expect(clips[0].muted).toBe(false) // 影片有聲音（音樂）
    expect(clips[0].loop).toBe(false) // 只播一次
    expect(play).toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: '關閉舞台' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  const screenClip = () => screen.getByRole('dialog').querySelector('video') as HTMLVideoElement

  test('closes itself when the video has played once', () => {
    setAffection(4)
    render(<DesktopPet accountId={ME} />)
    interact()
    expect(screen.getByRole('dialog', { name: 'Mr.Ji 的舞台' })).toBeInTheDocument()
    fireEvent.ended(screenClip())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('keeps the sound when play() was only interrupted by our own pause()', async () => {
    setAffection(4)
    play.mockImplementation(() => Promise.reject(new DOMException('interrupted', 'AbortError')))
    render(<DesktopPet accountId={ME} />)
    interact()
    await act(async () => { await Promise.resolve() })
    expect(screenClip().muted).toBe(false)
  })

  test('plays without sound when the browser refuses sound', async () => {
    setAffection(4)
    play.mockImplementation(() => Promise.reject(new DOMException('no gesture', 'NotAllowedError')))
    render(<DesktopPet accountId={ME} />)
    interact()
    await act(async () => { await Promise.resolve() })
    expect(screenClip().muted).toBe(true)
  })

  test('opens again at 10, and not at the levels in between or when the pet starts out above 5', () => {
    setAffection(6)
    render(<DesktopPet accountId={ME} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument() // 一開始就在 6，不補演
    interact() // 7
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => { rollAffection(ME, () => 0); rollAffection(ME, () => 0) }) // 8、9
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => { rollAffection(ME, () => 0) }) // 10
    expect(screen.getByRole('dialog', { name: 'Mr.Ji 的舞台' })).toBeInTheDocument()
  })

  test('puts the table away and stops the dance when the stage opens', () => {
    setAffection(4)
    render(<DesktopPet accountId={ME} />)
    interact()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(mascot()).toHaveAttribute('aria-expanded', 'false')
  })

  test('waits for a running game to be closed instead of stacking on top of it', () => {
    setAffection(4)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '遊戲' }))
    act(() => { rollAffection(ME, () => 0) }) // 玩遊戲加到 5
    expect(screen.queryByRole('dialog', { name: 'Mr.Ji 的舞台' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '貪吃蛇' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' }) // 關掉遊戲
    expect(screen.getByRole('dialog', { name: 'Mr.Ji 的舞台' })).toBeInTheDocument()
  })
})

describe('where the table opens', () => {
  beforeEach(() => setPetEnabled(ME, true))
  const section = () => screen.getByRole('region', { name: 'Mr.Ji' }) as HTMLElement
  const originalHeight = window.innerHeight
  afterEach(() => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight })
    delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight
  })

  function open(viewportHeight: number, panelHeight?: number) {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewportHeight })
    if (panelHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return (this as HTMLElement).tagName === 'SECTION' ? panelHeight : 0 } })
    localStorage.removeItem('socrates.desktopPet.position')
    render(<DesktopPet accountId={ME} />)
    clickMascot()
  }

  test('a short window (laptop at 125% zoom) still shows the whole table', () => {
    open(614, 333) // 西班牙文的高度：333 px
    const top = parseInt(section().style.top, 10)
    const figureTop = 614 - 112 - 150
    expect(figureTop + top).toBeGreaterThanOrEqual(8)
    expect(figureTop + top + 333).toBeLessThanOrEqual(614 - 8)
  })

  test('a very short window caps the table and lets it scroll, so every button stays reachable', () => {
    open(300, 333)
    expect(section().style.maxHeight).toBe('284px')
    expect(parseInt(section().style.top, 10) + (300 - 112 - 150)).toBe(8)
  })
})

describe('accounts and closing the table', () => {
  beforeEach(() => jest.spyOn(Math, 'random').mockReturnValue(0))

  test('another account on the same browser does not inherit the switch, the hearts or the position of the one before', () => {
    setPetEnabled('account-1', true)
    const view = render(<DesktopPet accountId="account-1" />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(affection()).toBe('2')
    view.rerender(<DesktopPet accountId="account-2" />)
    expect(mascot()).not.toBeInTheDocument() // 這個帳號沒開過
    act(() => setPetEnabled('account-2', true))
    clickMascot()
    expect(affection()).toBe('1')
    view.rerender(<DesktopPet accountId="account-1" />)
    clickMascot() // 換帳號會重新來過，角色表是收起來的
    expect(affection()).toBe('2')
  })

  test('the table has a way to put the pet away, for guests who have no settings page', () => {
    setPetEnabled(ME, true)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '收起桌寵' }))
    expect(mascot()).not.toBeInTheDocument()
    expect(localStorage.getItem('socrates.desktopPet.enabled:account-1')).toBe('false')
  })

  test('Esc closes the table', () => {
    setPetEnabled(ME, true)
    render(<DesktopPet accountId={ME} />)
    clickMascot()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(mascot()).toHaveAttribute('aria-expanded', 'false')
  })
})
