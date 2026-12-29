import { preloadHref, preloadWhenIdle, QUIET_MS, resetPreloads } from './preloadPages'

const BANK = 'features/course/bank/BankPage'
const LIVE = 'features/course/teach/TeacherLivePage'
const realFetch = window.fetch
const request = jest.fn()
const fetched = () => request.mock.calls.map(call => call[0])
const ok = () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) } as Response)

beforeEach(() => {
  resetPreloads()
  document.body.innerHTML = `<script type="application/json" id="page-assets">${JSON.stringify({ [BANK]: ['/assets/bank.js', '/assets/bank.css'], [LIVE]: ['/assets/live.js'] })}</script>`
  request.mockReset().mockImplementation(ok)
  window.fetch = request
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
  window.fetch = realFetch
  Reflect.deleteProperty(navigator, 'connection')
})

test('pointing at a sidebar item downloads that page once', async () => {
  preloadHref('/teach/bank')
  preloadHref('/teach/bank')
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/bank.js', '/assets/bank.css'])
})

test('a failed download stays quiet, reloads nothing and is tried again next time', async () => {
  const preloadError = jest.fn()
  window.addEventListener('vite:preloadError', preloadError)
  request.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  preloadHref('/teach/bank')
  await jest.advanceTimersByTimeAsync(0)
  preloadHref('/teach/bank')
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/bank.js', '/assets/bank.css', '/assets/bank.js'])
  expect(preloadError).not.toHaveBeenCalled()
  window.removeEventListener('vite:preloadError', preloadError)
})

test('idle preloading waits for the quiet time, then takes the sidebar and course pages', async () => {
  preloadWhenIdle('teacher', ['/', '/teach/bank'], false)
  await jest.advanceTimersByTimeAsync(QUIET_MS - 1)
  expect(request).not.toHaveBeenCalled()
  await jest.advanceTimersByTimeAsync(1)
  expect(fetched()).toEqual(['/assets/bank.js', '/assets/bank.css', '/assets/live.js'])
})

test('cancelled before the page went quiet, nothing is downloaded', async () => {
  preloadWhenIdle('teacher', ['/teach/bank'])()
  await jest.advanceTimersByTimeAsync(QUIET_MS)
  expect(request).not.toHaveBeenCalled()
})

test.each([{ saveData: true }, { effectiveType: '2g' }, { effectiveType: 'slow-2g' }])('no idle preloading with %o', async connection => {
  Object.defineProperty(navigator, 'connection', { configurable: true, value: connection })
  preloadWhenIdle('teacher', ['/teach/bank'])
  await jest.advanceTimersByTimeAsync(QUIET_MS)
  expect(request).not.toHaveBeenCalled()
})

test('a teacher\'s idle preloading reads the sidebar page\'s data after its files', async () => {
  preloadWhenIdle('teacher', ['/teach/bank'])
  await jest.advanceTimersByTimeAsync(QUIET_MS)
  expect(fetched()).toEqual(['/assets/bank.js', '/assets/bank.css', '/api/v2/teacher-bank/items', '/api/v2/solo/practice/bank', '/assets/live.js'])
})
