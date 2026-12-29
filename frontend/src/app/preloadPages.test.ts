import * as prefetch from '../contract/prefetch'
import { clearForNewAccount } from '../contract/resourceCache'
import { HOME, preloadHref, preloadTeacherSidePages, preloadWhenIdle, QUIET_MS, resetPreloads, yieldToOpened } from './preloadPages'

jest.mock('../contract/prefetch', () => {
  const actual = jest.requireActual<typeof import('../contract/prefetch')>('../contract/prefetch')
  return { ...actual, prefetchPage: jest.fn(actual.prefetchPage) }
})

const BANK = 'features/course/bank/BankPage'
const LIVE = 'features/course/teach/TeacherLivePage'
const AI = 'features/ai-settings/AIConnectionPage'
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

test.each([[false, ['/assets/bank.js', '/assets/bank.css'], ['/', '/teach/bank', '/teach/ai-settings']], [true, [], []]])(
  'a teacher signing in fetches the bank and AI settings after the home page, unless saving data: %s', async (saveData, files, pages) => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData } })
    const data = jest.mocked(prefetch.prefetchPage)
    data.mockClear()
    pages.forEach(() => data.mockResolvedValueOnce())
    preloadTeacherSidePages()
    await jest.advanceTimersByTimeAsync(0)
    expect(fetched()).toEqual(files)
    expect(data.mock.calls).toEqual(pages.map(href => href === '/' ? [href, true] : [href, true, expect.any(AbortSignal)]))
  })

/** The home page's code and course list, answered by hand. */
function homeOnItsWay(withData = true) {
  document.body.innerHTML = `<script type="application/json" id="page-assets">${JSON.stringify({ [HOME]: ['/assets/home.js'], [BANK]: ['/assets/bank.js'] })}</script>`
  const data = jest.mocked(prefetch.prefetchPage)
  data.mockClear()
  const home: { files(arrived: boolean): void; courses(): void } = { files: () => {}, courses: () => {} }
  request.mockImplementationOnce(() => new Promise((done, fail) => { home.files = got => got ? done(ok()) : fail(new TypeError('Failed to fetch')) }))
  if (withData) data.mockImplementationOnce(() => new Promise<void>(done => { home.courses = done }))
  data.mockResolvedValue()
  preloadTeacherSidePages(withData)
  return { home, data }
}

test.each([true, false])('the side pages wait for both halves of the home page (files arrive: %s)', async arrived => {
  const { home, data } = homeOnItsWay()
  home.files(arrived)
  await jest.advanceTimersByTimeAsync(60_000)
  expect(fetched()).toEqual(['/assets/home.js'])
  expect(data.mock.calls).toEqual([['/', true]])
  home.courses()
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/home.js', '/assets/bank.js'])
  expect(data.mock.calls.slice(1)).toEqual(['/teach/bank', '/teach/ai-settings'].map(href => [href, true, expect.any(AbortSignal)]))
  data.mockReset().mockImplementation(jest.requireActual<typeof prefetch>('../contract/prefetch').prefetchPage)
})

test('a sidebar item pointed at while the home page is on its way is downloaded at once', async () => {
  const { data } = homeOnItsWay()
  preloadHref('/teach/bank')
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/home.js', '/assets/bank.js'])
  data.mockReset().mockImplementation(jest.requireActual<typeof prefetch>('../contract/prefetch').prefetchPage)
})

test('signed out before the home page arrived: nothing more is fetched', async () => {
  const { home, data } = homeOnItsWay()
  clearForNewAccount()
  home.files(true)
  home.courses()
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/home.js'])
  expect(data.mock.calls).toEqual([['/', true]])
  data.mockReset().mockImplementation(jest.requireActual<typeof prefetch>('../contract/prefetch').prefetchPage)
})

test('without a language preference only the files are fetched, after the home page\'s', async () => {
  const { home, data } = homeOnItsWay(false)
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/home.js'])
  home.files(true)
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched()).toEqual(['/assets/home.js', '/assets/bank.js'])
  expect(data).not.toHaveBeenCalled()
})

/** Every request waits to be answered by hand, and fails when it is aborted. */
function holdAll() {
  // Nothing kept or stubbed by the tests before, so the data is really asked for.
  clearForNewAccount()
  jest.mocked(prefetch.prefetchPage).mockReset().mockImplementation(jest.requireActual<typeof prefetch>('../contract/prefetch').prefetchPage)
  document.body.innerHTML = `<script type="application/json" id="page-assets">${JSON.stringify({ [HOME]: ['/assets/home.js'], [BANK]: ['/assets/shared.js', '/assets/bank.js'], [AI]: ['/assets/shared.js', '/assets/ai.js'] })}</script>`
  const held: { url: string; signal?: AbortSignal | null; arrive(): void }[] = []
  request.mockImplementation((url: string, init?: RequestInit) => new Promise((done, fail) => {
    held.push({ url, signal: init?.signal, arrive: () => done(ok()) })
    init?.signal?.addEventListener('abort', () => fail(new DOMException('aborted', 'AbortError')))
  }))
  const aborted = () => held.filter(one => one.signal?.aborted).map(one => one.url)
  return { held, aborted }
}

test('signed in, one side page at a time; pointing at the other aborts only what that one does not need', async () => {
  const preloadError = jest.fn()
  window.addEventListener('vite:preloadError', preloadError)
  const { held, aborted } = holdAll()
  jest.mocked(prefetch.prefetchPage).mockResolvedValueOnce()
  preloadTeacherSidePages()
  held[0].arrive()
  await jest.advanceTimersByTimeAsync(0)
  const bank = ['/assets/shared.js', '/assets/bank.js', '/api/v2/teacher-bank/items', '/api/v2/solo/practice/bank']
  expect(fetched()).toEqual(['/assets/home.js', ...bank])
  preloadHref('/teach/ai-settings')
  await jest.advanceTimersByTimeAsync(0)
  expect(aborted()).toEqual(bank.slice(1))
  expect(fetched().slice(5)).toEqual(['/assets/ai.js'])
  // Back to the first one: what was aborted is asked for again, the rest is still on its way.
  preloadHref('/teach/bank')
  void prefetch.prefetchPage('/teach/bank', true)
  await jest.advanceTimersByTimeAsync(0)
  expect(fetched().slice(6)).toEqual(bank.slice(1))
  held.forEach(one => one.arrive())
  await jest.advanceTimersByTimeAsync(0)
  expect(aborted()).toEqual(bank.slice(1))
  expect(preloadError).not.toHaveBeenCalled()
  window.removeEventListener('vite:preloadError', preloadError)
})

test('idle preloading gives way to the page asked for and takes up again after the quiet time', async () => {
  const { aborted } = holdAll()
  const stop = preloadWhenIdle('teacher', ['/teach/bank', '/teach/ai-settings'], false)
  await jest.advanceTimersByTimeAsync(QUIET_MS)
  // Opening the page being fetched keeps it going.
  yieldToOpened('/teach/bank/mine')
  expect(aborted()).toEqual([])
  yieldToOpened('/teach/ai-settings')
  await jest.advanceTimersByTimeAsync(0)
  expect(aborted()).toEqual(['/assets/shared.js', '/assets/bank.js'])
  await jest.advanceTimersByTimeAsync(QUIET_MS)
  expect(fetched().slice(2)).toEqual(['/assets/shared.js', '/assets/bank.js'])
  stop()
})
