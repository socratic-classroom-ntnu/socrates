import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { DesktopPet } from './DesktopPet'
import { AFFECTION_MAX, rollAffection } from './petAffection'
import { setPetEnabled } from './petPreference'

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

const mascot = () => screen.queryByRole('button', { name: /桌寵/ })
const clickMascot = () => fireEvent.click(mascot() as HTMLElement)
const video = (container: HTMLElement) => container.querySelector('video') as HTMLVideoElement
const affection = () => screen.getByRole('meter', { name: '好感度' }).getAttribute('aria-valuenow')

describe('showing the pet', () => {
  test('shows nothing until the user turns the pet on', () => {
    render(<DesktopPet />)
    expect(mascot()).not.toBeInTheDocument()
    act(() => setPetEnabled(true))
    expect(mascot()).toBeInTheDocument()
    act(() => setPetEnabled(false))
    expect(mascot()).not.toBeInTheDocument()
  })

  test('stays hidden on a phone or touch device even when turned on', () => {
    mockMedia(false)
    setPetEnabled(true)
    render(<DesktopPet />)
    expect(mascot()).not.toBeInTheDocument()
  })

  test('stands still on the first frame and shows no table until clicked', () => {
    setPetEnabled(true)
    const { container } = render(<DesktopPet />)
    expect(video(container).muted).toBe(true)
    expect(video(container).loop).toBe(false)
    expect(play).not.toHaveBeenCalled()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})

describe('the pet and its table', () => {
  beforeEach(() => {
    setPetEnabled(true)
    jest.spyOn(Math, 'random').mockReturnValue(0.9) // 不加好感度，單看動作
  })

  test('clicking the pet only opens and closes the table — it does not dance', () => {
    render(<DesktopPet />)
    clickMascot()
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.getAllByText('Mr.Ji').length).toBeGreaterThan(0)
    expect(affection()).toBe('1')
    expect(play).not.toHaveBeenCalled()
    clickMascot()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  test('the table can be closed with its close button', () => {
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '關閉' }))
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })

  test('the dance button plays the clip from the start with sound', () => {
    const { container } = render(<DesktopPet />)
    video(container).currentTime = 6
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    expect(video(container).muted).toBe(false)
    expect(video(container).currentTime).toBe(0)
    expect(play).toHaveBeenCalledTimes(1)
  })

  test('goes back to standing quietly when the dance ends', () => {
    const { container } = render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    fireEvent.ended(video(container))
    expect(video(container).muted).toBe(true)
    expect(pause).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '跳舞' })).toBeInTheDocument()
  })

  test('while dancing the same button stops it and interact is unavailable', () => {
    const { container } = render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    expect(screen.getByRole('button', { name: '互動' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    expect(video(container).muted).toBe(true)
    expect(screen.getByRole('button', { name: '互動' })).toBeEnabled()
  })

  test('falls back to a silent dance when the browser refuses sound', async () => {
    play.mockRejectedValueOnce(new Error('NotAllowedError')).mockResolvedValue(undefined)
    const { container } = render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    await act(async () => { await Promise.resolve() })
    expect(video(container).muted).toBe(true)
    expect(play).toHaveBeenCalledTimes(2)
  })

  test('interact answers with one of the replies and does not dance', () => {
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(screen.getByText(/今天過得好嗎|你怎麼想呢|再多說一點|一起慢慢想吧|你的想法很有意思|加油，你可以的/)).toBeInTheDocument()
    expect(play).not.toHaveBeenCalled()
  })

  test('the reply is picked at random', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9)
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(screen.getByText('加油，你可以的！')).toBeInTheDocument()
  })
})

describe('affection', () => {
  beforeEach(() => setPetEnabled(true))

  test('a lucky action raises affection by one and tells the user', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.1)
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(affection()).toBe('2')
    expect(screen.getByText('好感度 +1')).toBeInTheDocument()
  })

  test('an unlucky action leaves it unchanged', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0.9)
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '互動' }))
    expect(affection()).toBe('1')
    expect(screen.queryByText('好感度 +1')).not.toBeInTheDocument()
  })

  test('never goes above 10 and is remembered', () => {
    for (let i = 0; i < 20; i++) rollAffection(() => 0)
    render(<DesktopPet />)
    clickMascot()
    expect(affection()).toBe(String(AFFECTION_MAX))
    expect(screen.getByText('好感度已滿')).toBeInTheDocument()
    expect(localStorage.getItem('socrates.desktopPet.affection')).toBe('10')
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

  beforeEach(() => setPetEnabled(true))
  const stage = (container: HTMLElement) => container.firstElementChild as HTMLElement

  function drag(from: [number, number], to: [number, number]) {
    const el = mascot() as HTMLElement
    fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: from[0], clientY: from[1] })
    fireEvent.pointerMove(el, { pointerId: 1, clientX: to[0], clientY: to[1] })
    fireEvent.pointerUp(el, { pointerId: 1, clientX: to[0], clientY: to[1] })
    fireEvent.click(el)
  }

  test('starts in the bottom-right corner', () => {
    const { container } = render(<DesktopPet />)
    expect(stage(container).style.right).toBe('104px')
    expect(stage(container).style.bottom).toBe('0px')
  })

  test('dragging moves the pet by the distance dragged and remembers it', () => {
    const { container } = render(<DesktopPet />)
    drag([700, 700], [600, 640]) // 往左 100、往上 60
    expect(stage(container).style.right).toBe('204px')
    expect(stage(container).style.bottom).toBe('60px')
    expect(JSON.parse(localStorage.getItem('socrates.desktopPet.position') ?? '{}')).toEqual({ right: 204, bottom: 60 })
  })

  test('letting go after a drag does not open the table, a plain click still does', () => {
    render(<DesktopPet />)
    drag([700, 700], [600, 640])
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    clickMascot()
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  test('a tiny wobble while clicking is not a drag', () => {
    const { container } = render(<DesktopPet />)
    drag([700, 700], [702, 701])
    expect(stage(container).style.right).toBe('104px')
    expect(screen.getByRole('table')).toBeInTheDocument()
  })

  test('cannot be dragged out of the window', () => {
    const { container } = render(<DesktopPet />)
    drag([700, 700], [5000, 5000])
    expect(stage(container).style.right).toBe('0px')
    expect(stage(container).style.bottom).toBe('0px')
  })

  test('opens the position it was left at next time', () => {
    localStorage.setItem('socrates.desktopPet.position', JSON.stringify({ right: 300, bottom: 40 }))
    const { container } = render(<DesktopPet />)
    expect(stage(container).style.right).toBe('300px')
    expect(stage(container).style.bottom).toBe('40px')
  })

  test('arrow keys nudge it for people without a mouse', () => {
    const { container } = render(<DesktopPet />)
    fireEvent.keyDown(mascot() as HTMLElement, { key: 'ArrowLeft' })
    fireEvent.keyDown(mascot() as HTMLElement, { key: 'ArrowUp' })
    expect(stage(container).style.right).toBe('120px')
    expect(stage(container).style.bottom).toBe('16px')
  })
})

describe('the game button', () => {
  beforeEach(() => setPetEnabled(true))

  const names = { 0: '貪吃蛇', 0.5: '跑酷', 0.99: '吃豆人' } as const

  test.each(Object.entries(names))('a random number %s picks %s and opens its window', (value, name) => {
    jest.spyOn(Math, 'random').mockReturnValue(Number(value))
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '遊戲' }))
    expect(screen.getByRole('dialog', { name })).toBeInTheDocument()
  })

  test('the window sits outside the pet box, whose pointer-events: none would make its buttons unclickable', () => {
    jest.spyOn(Math, 'random').mockReturnValue(0)
    const { container } = render(<DesktopPet />)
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
    render(<DesktopPet />)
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
    render(<DesktopPet />)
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
    render(<DesktopPet />)
    clickMascot()
    fireEvent.click(screen.getByRole('button', { name: '跳舞' }))
    expect(screen.getByRole('button', { name: '遊戲' })).toBeDisabled()
  })
})
