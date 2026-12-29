import { downloadAfterForm } from './downloadAfterForm'
import { loadRest } from './loadRest'
import { preloadHref, resetPreloads } from './preloadPages'

jest.mock('./loadRest', () => ({
  loadRest: jest.fn(() => Promise.resolve()),
  restAssets: () => ({ js: ['/assets/rest.js'], css: '/assets/full.css', locales: { 'zh-Hant': { rest: '/assets/words.js' } } }),
}))

const REST = ['/assets/rest.js', '/assets/full.css', '/assets/words.js']
const realFetch = window.fetch
const request = jest.fn()
const fetched = () => request.mock.calls.map(call => call[0])
const ok = () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) } as Response)

beforeEach(() => {
  resetPreloads()
  document.body.innerHTML = `<script type="application/json" id="page-assets">${JSON.stringify({
    'features/admin/AdminPage': ['/assets/admin.js'],
    'features/course/home/HomePage': ['/assets/home.js'],
    'features/course/bank/BankPage': ['/assets/bank.js'],
  })}</script>`
  request.mockReset().mockImplementation(ok)
  window.fetch = request
  jest.mocked(loadRest).mockClear()
})

afterEach(() => {
  window.fetch = realFetch
  Reflect.deleteProperty(navigator, 'connection')
})

test('the rest first, then the home page, then every other page, each once', async () => {
  jest.mocked(loadRest).mockImplementationOnce(async () => { expect(fetched()).toEqual(REST) })
  await downloadAfterForm()
  expect(fetched()).toEqual([...REST, '/assets/home.js', '/assets/admin.js', '/assets/bank.js'])
  preloadHref('/teach/bank')
  expect(request).toHaveBeenCalledTimes(6)
})

test.each([{ saveData: true }, { effectiveType: '2g' }])('stops after the home page with %o', async connection => {
  Object.defineProperty(navigator, 'connection', { configurable: true, value: connection })
  await downloadAfterForm()
  expect(fetched()).toEqual([...REST, '/assets/home.js'])
})

test('a failed download runs nothing and throws nothing, and is tried again', async () => {
  request.mockImplementation(() => Promise.reject(new Error('offline')))
  await expect(downloadAfterForm()).resolves.toBeUndefined()
  expect(loadRest).not.toHaveBeenCalled()
  request.mockImplementation(ok)
  await downloadAfterForm()
  expect(loadRest).toHaveBeenCalledTimes(1)
})
