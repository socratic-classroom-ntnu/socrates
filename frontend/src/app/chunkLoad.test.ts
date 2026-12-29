import { fullPage, isChunkLoadError, listenForPreloadErrors, onPreloadError } from './chunkLoad'

function preloadError(payload: unknown) {
  return Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload })
}

beforeEach(() => sessionStorage.clear())

test('the first failed chunk reloads the page once, and lets the error through to the boundary', () => {
  const reload = jest.spyOn(fullPage, 'reload').mockImplementation(() => {})
  const event = preloadError(new Error('x'))
  onPreloadError(event, 1_000_000)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(event.defaultPrevented).toBe(false)
})

test('a failure right after that reload does not reload again (no loop); a later one does', () => {
  const reload = jest.spyOn(fullPage, 'reload').mockImplementation(() => {})
  onPreloadError(preloadError(new Error('x')), 1_000_000)
  onPreloadError(preloadError(new Error('x')), 1_000_000 + 5_000)
  expect(reload).toHaveBeenCalledTimes(1)
  onPreloadError(preloadError(new Error('x')), 1_000_000 + 61_000)
  expect(reload).toHaveBeenCalledTimes(2)
})

test('without sessionStorage it never reloads by itself', () => {
  const reload = jest.spyOn(fullPage, 'reload').mockImplementation(() => {})
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  onPreloadError(preloadError(new Error('x')), 1_000_000)
  expect(reload).not.toHaveBeenCalled()
})

test('the listener reacts to the event Vite dispatches on window', () => {
  const reload = jest.spyOn(fullPage, 'reload').mockImplementation(() => {})
  const stop = listenForPreloadErrors()
  window.dispatchEvent(preloadError(new Error('x')))
  stop()
  window.dispatchEvent(preloadError(new Error('x')))
  expect(reload).toHaveBeenCalledTimes(1)
})

test('chunk load errors are told apart from other errors', () => {
  expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: /assets/A-1.js'))).toBe(true)
  expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true)
  expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/A-1.css'))).toBe(true)
  expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(false)
  expect(isChunkLoadError('boom')).toBe(false)
  // 瀏覽器的訊息認不出來時，Vite 事件帶出的那個錯誤本身也算
  const odd = new Error('something else')
  jest.spyOn(fullPage, 'reload').mockImplementation(() => {})
  onPreloadError(preloadError(odd), 1_000_000)
  expect(isChunkLoadError(odd)).toBe(true)
})
