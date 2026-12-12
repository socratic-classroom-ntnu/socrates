import { render } from '@testing-library/react'
import { HobermanSphere } from './HobermanSphere'

const strokes: string[] = []
const rings: number[] = []
const joints: number[] = []
const fills: string[] = []
function fakeContext() {
  const ctx = {
    setTransform: jest.fn(), clearRect: jest.fn(), beginPath: jest.fn(), arc: jest.fn((x: number, y: number, r: number) => { (x === 180 && y === 180 ? rings : joints).push(r) }), moveTo: jest.fn(), lineTo: jest.fn(),
    closePath: jest.fn(), stroke: jest.fn(), fill: jest.fn(),
    globalAlpha: 1, lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
  }
  Object.defineProperty(ctx, 'strokeStyle', { set: (value: string) => strokes.push(value), get: () => '' })
  Object.defineProperty(ctx, 'fillStyle', { set: (value: string) => fills.push(value), get: () => '' })
  return ctx as unknown as CanvasRenderingContext2D
}

let frames: FrameRequestCallback[] = []
let reducedMotion = false
beforeEach(() => {
  strokes.length = 0
  fills.length = 0
  rings.length = 0
  joints.length = 0
  frames = []
  reducedMotion = false
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => fakeContext() as never)
  jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => { frames.push(callback); return frames.length })
  jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  // setupTests defines matchMedia as a read-only property, so it is swapped rather than spied on.
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('reduce') && reducedMotion, media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
  }) })
})
const originalMatchMedia = window.matchMedia
afterEach(() => {
  jest.restoreAllMocks()
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia })
})

test('the sphere is a decorative canvas that says which state it shows', () => {
  const { container, rerender } = render(<HobermanSphere status="connecting" level={() => 0} tone="dark" />)
  const canvas = container.querySelector('canvas')
  expect(canvas).toHaveAttribute('aria-hidden', 'true')
  expect(canvas).toHaveClass('solo-voice__sphere', 'solo-voice__sphere--connecting')
  expect(canvas).toHaveAttribute('data-sphere-state', 'Thinking')
  for (const [status, state] of [['listening', 'Listening'], ['thinking', 'Thinking'], ['speaking', 'Speaking'], ['off', 'Listening']] as const) {
    rerender(<HobermanSphere status={status} level={() => 0} tone="dark" />)
    expect(canvas).toHaveAttribute('data-sphere-state', state)
  }
})

test('while voice is on it keeps animating, and stops when it goes away', () => {
  const { unmount } = render(<HobermanSphere status="listening" level={() => 0.2} tone="dark" />)
  expect(frames).toHaveLength(1)
  frames[0](16)
  expect(frames).toHaveLength(2)
  expect(strokes.length).toBeGreaterThan(0)
  unmount()
  expect(window.cancelAnimationFrame).toHaveBeenCalled()
})

test('waiting to start, the sphere is drawn once and stands still (Figma V06)', () => {
  render(<HobermanSphere status="off" level={() => 0} tone="dark" />)
  expect(frames).toHaveLength(0)
  expect(strokes.length).toBeGreaterThan(0)
})

test('a hidden still sphere repaints at the visible width and pixel ratio', () => {
  const original = window.ResizeObserver
  const dpr = window.devicePixelRatio
  let resize!: () => void
  const disconnect = jest.fn()
  const observe = jest.fn()
  Object.assign(window, {
    devicePixelRatio: 2,
    ResizeObserver: class {
      constructor(callback: () => void) { resize = callback }
      observe = observe
      disconnect = disconnect
    },
  })
  try {
    const { container, unmount } = render(<HobermanSphere status="off" level={() => 0} tone="dark" />)
    const canvas = container.querySelector('canvas')!
    expect(canvas.width).toBe(1)
    expect(observe).toHaveBeenCalledWith(canvas)
    strokes.length = 0
    jest.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({ width: 44 } as DOMRect)
    resize()
    expect([canvas.width, canvas.height]).toEqual([88, 88])
    expect(strokes.length).toBeGreaterThan(0)
    expect(frames).toHaveLength(0)
    unmount()
    expect(disconnect).toHaveBeenCalled()
  } finally {
    Object.assign(window, { ResizeObserver: original, devicePixelRatio: dpr })
  }
})

test('a still sphere paints even without ResizeObserver', () => {
  const original = window.ResizeObserver
  Reflect.deleteProperty(window, 'ResizeObserver')
  try {
    render(<HobermanSphere status="off" level={() => 0} tone="dark" />)
    expect(strokes.length).toBeGreaterThan(0)
  } finally {
    window.ResizeObserver = original
  }
})

test('with reduced motion the sphere stands still in every state', () => {
  reducedMotion = true
  const { rerender } = render(<HobermanSphere status="thinking" level={() => 0} tone="dark" />)
  rerender(<HobermanSphere status="speaking" level={() => 0.5} tone="dark" />)
  expect(frames).toHaveLength(0)
  expect(strokes.length).toBeGreaterThan(0)
})

test('on the dark card and on the light full screen it uses the Figma colours for that ground', () => {
  render(<HobermanSphere status="off" level={() => 0} tone="dark" />)
  expect(strokes).toContain('#508C81')
  expect(fills).toContain('#DDF8F1')
  strokes.length = 0
  fills.length = 0
  render(<HobermanSphere status="off" level={() => 0} tone="light" />)
  expect(strokes).toContain('#2E6B5E')
  expect(fills).toContain('#3E8072')
})

test('without a canvas context (an old browser) nothing breaks', () => {
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  expect(() => render(<HobermanSphere status="speaking" level={() => 0.5} tone="light" />)).not.toThrow()
})

test('speaking, it reads the level of what is playing on every frame and grows and shrinks with it', () => {
  let playing = 0
  const level = jest.fn(() => playing)
  render(<HobermanSphere status="speaking" level={level} tone="light" />)
  const run = (seconds: number) => {
    for (let i = 0; i < seconds * 60; i += 1) frames.at(-1)!(1000 + frames.length * (1000 / 60))
  }
  // The biggest hinge seat drawn in the last frame grows with the sphere (2 × 108 hinges a frame).
  const size = () => Math.max(...joints.slice(-216))
  run(2)
  const quiet = size()
  playing = 0.4
  run(1)
  const loud = size()
  playing = 0
  run(1)
  expect(loud / quiet).toBeGreaterThan(1.8)
  expect(size()).toBeCloseTo(quiet, 1)
  expect(level.mock.calls.length).toBeGreaterThanOrEqual(4 * 60)
})
