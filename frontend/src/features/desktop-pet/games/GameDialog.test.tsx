import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { runner } from './runner'
import { snake } from './snake'
import { readBest } from './scores'
import { GameDialog } from './GameDialog'

function stubCanvas() {
  // 每個繪圖方法都回一個空殼（漸層要有 addColorStop、量字要有 width），什麼都不畫
  const ctx = new Proxy({}, { get: (_target, prop) => (prop === 'canvas' ? null : () => ({ addColorStop: () => undefined, width: 0 })), set: () => true })
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
}

let frames: Array<(now: number) => void>
let clock: number
beforeEach(() => {
  frames = []
  clock = 0
  stubCanvas()
  jest.spyOn(performance, 'now').mockImplementation(() => clock)
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frames.push(callback); return frames.length })
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  // 沒有真的圖片載入：直接當作載入失敗，遊戲改畫備用外觀
  jest.spyOn(Image.prototype, 'src', 'set').mockImplementation(function (this: HTMLImageElement) { setTimeout(() => this.onerror?.(new Event('error')), 0) })
})

/** 往前推 `ms` 毫秒，每幀 16ms。 */
function advance(ms: number) {
  for (let spent = 0; spent < ms; spent += 16) {
    clock += 16
    const pending = frames
    frames = []
    act(() => pending.forEach(frame => frame(clock)))
  }
}

const open = (id: 'snake' | 'runner' | 'pacman', handlers: { onAgain?(): void; onClose?(): void } = {}) =>
  render(<GameDialog accountId="account-1" id={id} onAgain={handlers.onAgain ?? jest.fn()} onClose={handlers.onClose ?? jest.fn()} />)

describe('the game window', () => {
  test('shows the chosen game with its name and how to play, waiting to start', () => {
    open('snake')
    expect(screen.getByRole('dialog', { name: '貪吃蛇' })).toBeInTheDocument()
    expect(screen.getByText(/方向鍵或 WASD/)).toBeInTheDocument()
    expect(screen.getByText('按任意方向鍵、空白鍵，或點一下開始')).toBeInTheDocument()
  })

  test('an arrow key starts the game; P pauses and resumes it', () => {
    open('snake')
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.queryByText(/按任意方向鍵/)).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'p' })
    expect(screen.getByText(/已暫停/)).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'P' })
    expect(screen.queryByText(/已暫停/)).not.toBeInTheDocument()
  })

  test('the space bar starts the game without pressing a button', () => {
    const onClose = jest.fn()
    open('runner', { onClose })
    fireEvent.keyDown(window, { key: ' ' })
    expect(screen.queryByText(/按任意方向鍵/)).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  test('clicking the screen starts it, and clicking again while paused continues', () => {
    open('pacman')
    const stage = document.querySelector('canvas')?.parentElement as HTMLElement
    fireEvent.pointerDown(stage)
    expect(screen.queryByText(/按任意方向鍵/)).not.toBeInTheDocument()
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(screen.getByText(/已暫停/)).toBeInTheDocument()
    fireEvent.pointerDown(stage)
    expect(screen.queryByText(/已暫停/)).not.toBeInTheDocument()
  })

  test('pauses by itself when the window loses focus', () => {
    open('runner')
    fireEvent.keyDown(window, { key: ' ' })
    act(() => { window.dispatchEvent(new Event('blur')) })
    expect(screen.getByText(/已暫停/)).toBeInTheDocument()
  })

  test('tells the game whether the down key is being held, and lets go when the window loses focus', () => {
    const step = jest.spyOn(runner, 'step')
    const lastDown = () => (step.mock.calls[step.mock.calls.length - 1][1] as { down: boolean }).down
    open('runner')
    fireEvent.keyDown(window, { key: ' ' })
    advance(32)
    expect(lastDown()).toBe(false)
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    advance(32)
    expect(lastDown()).toBe(true)
    fireEvent.keyUp(window, { key: 'ArrowDown' })
    advance(32)
    expect(lastDown()).toBe(false)
    fireEvent.keyDown(window, { key: 's' }) // 按住的時候切走視窗：放開的事件收不到，回來不能還卡在蹲著
    act(() => { window.dispatchEvent(new Event('blur')) })
    fireEvent.keyDown(window, { key: 'p' })
    advance(32)
    expect(lastDown()).toBe(false)
    step.mockRestore()
  })

  test('Shift ducks too, and letting go of S while Shift is held does not leave the player stuck down', () => {
    const step = jest.spyOn(runner, 'step')
    const lastDown = () => (step.mock.calls[step.mock.calls.length - 1][1] as { down: boolean }).down
    open('runner')
    fireEvent.keyDown(window, { key: ' ' })
    fireEvent.keyDown(window, { key: 'Shift', code: 'ShiftLeft' })
    advance(32)
    expect(lastDown()).toBe(true)
    fireEvent.keyUp(window, { key: 'Shift', code: 'ShiftLeft' })
    advance(32)
    expect(lastDown()).toBe(false)
    // S 按住後再壓 Shift，放開時瀏覽器回報的是大寫 S；兩種寫法都要放得掉
    fireEvent.keyDown(window, { key: 's', code: 'KeyS' })
    fireEvent.keyDown(window, { key: 'Shift', code: 'ShiftLeft' })
    fireEvent.keyUp(window, { key: 'S', code: 'KeyS' })
    fireEvent.keyUp(window, { key: 'Shift', code: 'ShiftLeft' })
    advance(32)
    expect(lastDown()).toBe(false)
    step.mockRestore()
  })

  test('Esc closes the window', () => {
    const onClose = jest.fn()
    open('snake', { onClose })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})

describe('finishing', () => {
  test('hitting the wall shows the result, saves the best score and offers another game', () => {
    const onAgain = jest.fn()
    const onClose = jest.fn()
    jest.spyOn(Math, 'random').mockReturnValue(0) // 食物固定放在角落，不會剛好擋在蛇的路上
    open('snake', { onAgain, onClose })
    fireEvent.keyDown(window, { key: 'ArrowUp' }) // 蛇在中間偏左往上走，一路撞到上牆
    advance(3000)
    expect(screen.getByText('遊戲結束')).toBeInTheDocument()
    expect(within(screen.getByRole('status')).getByText(/分數/)).toHaveTextContent('分數：0')
    expect(readBest('account-1', 'snake')).toBe(0)
    fireEvent.click(screen.getByRole('button', { name: '再來一場（隨機）' }))
    expect(onAgain).toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: '關閉' }))
    expect(onClose).toHaveBeenCalled()
  })

  test('the display width is set on the stage, so the overlay and the canvas stay the same size on a high-DPI screen', () => {
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
    const { container } = open('snake')
    const stage = container.querySelector('canvas')?.parentElement as HTMLElement
    expect(stage.style.getPropertyValue('--w')).toBe(String(snake.width))
    expect(stage.style.getPropertyValue('--h')).toBe(String(snake.height))
    expect(container.querySelector('canvas')).toHaveAttribute('width', String(snake.width * 2))
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
  })

  test('changing the page zoom mid-game redraws at the new scale and does not restart the game', () => {
    const create = jest.spyOn(runner, 'create')
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
    const view = open('runner')
    fireEvent.keyDown(window, { key: ' ' })
    advance(1500)
    const score = screen.getByText(/分數：/).textContent
    expect(create).toHaveBeenCalledTimes(1)
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
    view.rerender(<GameDialog accountId="account-1" id="runner" onAgain={jest.fn()} onClose={jest.fn()} />)
    advance(16)
    expect(create).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/分數：/).textContent).not.toBe('分數：0')
    expect(Number(screen.getByText(/分數：/).textContent?.replace(/\D/g, ''))).toBeGreaterThanOrEqual(Number(score?.replace(/\D/g, '')))
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 })
  })

  test('Space on a focused button presses that button instead of being swallowed by the game', () => {
    open('snake')
    const close = screen.getByRole('button', { name: /關閉|Close/ })
    const notPrevented = fireEvent.keyDown(close, { key: ' ' })
    expect(notPrevented).toBe(true)
    // 焦點在遊戲畫面上時，空白鍵仍然開始遊戲並吃掉預設動作
    const stage = document.querySelector('canvas')?.parentElement as HTMLElement
    expect(fireEvent.keyDown(stage, { key: ' ' })).toBe(false)
  })

  test('keys do nothing once the game is over', () => {
    open('snake')
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    advance(3000)
    fireEvent.keyDown(window, { key: 'p' })
    expect(screen.getByText('遊戲結束')).toBeInTheDocument()
  })

  test('the best score shows after a run that scored', () => {
    open('runner')
    fireEvent.keyDown(window, { key: ' ' })
    advance(8000) // 不跳，撞上第一棵仙人掌
    expect(screen.getByText('遊戲結束')).toBeInTheDocument()
    expect(readBest('account-1', 'runner')).toBeGreaterThan(0)
    expect(screen.getByText('新紀錄！')).toBeInTheDocument()
  })
})
