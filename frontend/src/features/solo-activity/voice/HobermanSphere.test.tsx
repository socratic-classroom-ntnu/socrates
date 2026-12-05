import { render } from '@testing-library/react'
import { HobermanSphere } from './HobermanSphere'

const strokes: string[] = []
const fills: string[] = []
function fakeContext() {
  const ctx = {
    setTransform: jest.fn(), clearRect: jest.fn(), beginPath: jest.fn(), arc: jest.fn(), moveTo: jest.fn(), lineTo: jest.fn(),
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
  const { container, rerender } = render(<HobermanSphere status="connecting" loudness={0} tone="dark" />)
  const canvas = container.querySelector('canvas')
  expect(canvas).toHaveAttribute('aria-hidden', 'true')
  expect(canvas).toHaveClass('solo-voice__sphere', 'solo-voice__sphere--connecting')
  expect(canvas).toHaveAttribute('data-sphere-state', 'Thinking')
  for (const [status, state] of [['listening', 'Listening'], ['thinking', 'Thinking'], ['speaking', 'Speaking'], ['off', 'Listening']] as const) {
    rerender(<HobermanSphere status={status} loudness={0} tone="dark" />)
    expect(canvas).toHaveAttribute('data-sphere-state', state)
  }
})

test('while voice is on it keeps animating, and stops when it goes away', () => {
  const { unmount } = render(<HobermanSphere status="listening" loudness={0.2} tone="dark" />)
  expect(frames).toHaveLength(1)
  frames[0](16)
  expect(frames).toHaveLength(2)
  expect(strokes.length).toBeGreaterThan(0)
  unmount()
  expect(window.cancelAnimationFrame).toHaveBeenCalled()
})

test('waiting to start, the sphere is drawn once and stands still (Figma V06)', () => {
  render(<HobermanSphere status="off" loudness={0} tone="dark" />)
  expect(frames).toHaveLength(0)
  expect(strokes.length).toBeGreaterThan(0)
})

test('with reduced motion the sphere stands still in every state', () => {
  reducedMotion = true
  const { rerender } = render(<HobermanSphere status="thinking" loudness={0} tone="dark" />)
  rerender(<HobermanSphere status="speaking" loudness={0.5} tone="dark" />)
  expect(frames).toHaveLength(0)
  expect(strokes.length).toBeGreaterThan(0)
})

test('on the dark card and on the light full screen it uses the Figma colours for that ground', () => {
  render(<HobermanSphere status="off" loudness={0} tone="dark" />)
  expect(strokes).toContain('#508C81')
  expect(fills).toContain('#DDF8F1')
  strokes.length = 0
  fills.length = 0
  render(<HobermanSphere status="off" loudness={0} tone="light" />)
  expect(strokes).toContain('#2E6B5E')
  expect(fills).toContain('#3E8072')
})

test('without a canvas context (an old browser) nothing breaks', () => {
  jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  expect(() => render(<HobermanSphere status="speaking" loudness={0.5} tone="light" />)).not.toThrow()
})
