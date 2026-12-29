import { act, renderHook, waitFor } from '@testing-library/react'
import { setCSRF } from './classroomClient'
import { cancelPrefetch, prefetchCourse, prefetchPage } from './prefetch'
import { peekResource } from './resourceCache'
import { onSessionLost } from './sessionEvents'
import { useResource } from './useResource'

const BANK = '/teacher-bank/items'
const realFetch = globalThis.fetch
let waiting: { url: string; answer(body: unknown, status?: number): void }[] = []
const request = jest.fn()
const sent = () => request.mock.calls.map(call => String(call[0]).replace('/api/v2', ''))
const flush = () => act(() => new Promise<void>(done => setTimeout(done, 0)))
async function answer(body: unknown, status = 200) {
  await act(async () => { waiting.shift()!.answer(body, status) })
  await flush()
}

beforeEach(() => {
  cancelPrefetch()
  setCSRF('token', 'one')
  waiting = []
  request.mockReset().mockImplementation((url: string) => new Promise(resolve => {
    waiting.push({ url, answer: (body, status = 200) => resolve({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body }) })
  }))
  globalThis.fetch = request
})
// Every request is answered, so the queue is free for the next test.
afterEach(async () => {
  cancelPrefetch()
  while (waiting.length) await answer({})
  globalThis.fetch = realFetch
})

test('when idle: one request at a time, and what was read is kept', async () => {
  void prefetchPage('/teach/bank')
  await flush()
  expect(sent()).toEqual([BANK])
  await answer({ items: [] })
  expect(peekResource(BANK)).toEqual({ items: [] })
  expect(sent()).toEqual([BANK, '/solo/practice/bank'])
})

test('another account sees nothing read ahead, and what was queued for the first one is not sent', async () => {
  void prefetchPage('/teach/bank')
  await flush()
  await answer({ items: ['one'] })
  void prefetchPage('/teach/ai-settings')
  setCSRF('token', 'two')
  expect(peekResource(BANK)).toBeUndefined()
  await answer(['store of one'])
  expect(peekResource('/solo/practice/bank')).toBeUndefined()
  expect(sent()).toEqual([BANK, '/solo/practice/bank'])
})

test('an answer that arrives after a clear is not kept, and the page does not take that request over', async () => {
  void prefetchPage('/teach/bank')
  await flush()
  setCSRF('token', 'two')
  const page = renderHook(() => useResource<{ items: string[] }>(BANK, { keep: true }))
  await flush()
  expect(sent()).toEqual([BANK, BANK])
  await answer({ items: ['one'] })
  expect(peekResource(BANK)).toBeUndefined()
  expect(page.result.current.data).toBeNull()
  await answer({ items: ['two'] })
  expect(page.result.current.data).toEqual({ items: ['two'] })
})

test('a page opened while the read is on its way shares it', async () => {
  void prefetchPage('/teach/bank')
  await flush()
  const page = renderHook(() => useResource<{ items: string[] }>(BANK, { keep: true }))
  await answer({ items: ['a'] })
  await waitFor(() => expect(page.result.current.data).toEqual({ items: ['a'] }))
  expect(sent().filter(path => path === BANK)).toHaveLength(1)
})

test('a failed read ahead stays quiet and signs nobody out; a page sharing it asks again', async () => {
  const lost = jest.fn()
  const off = onSessionLost(lost)
  void prefetchPage('/teach/bank')
  await flush()
  const page = renderHook(() => useResource<{ items: string[] }>(BANK, { keep: true }))
  await answer({ detail: 'SESSION_REQUIRED' }, 401)
  expect(lost).not.toHaveBeenCalled()
  expect(page.result.current.error).toBeNull()
  expect(sent().filter(path => path === BANK)).toHaveLength(2)
  off?.()
})

test('pointing at a course reads that course, its activities and then their numbers', async () => {
  prefetchCourse('c-1')
  await flush()
  await answer({ id: 'c-1' })
  await answer({ items: [{ id: 'a-1', status: 'open' }, { id: 'a-2', status: 'draft' }] })
  await answer({ summary: {} })
  expect(sent()).toEqual(['/courses/c-1?role=teacher', '/courses/c-1/activities?role=teacher', '/solo/activities/a-1/progress'])
  expect(peekResource('/solo/activities/a-1/progress')).toEqual({ summary: {} })
})

test('pointing at a link sends everything at once, past the idle queue, and a page change cancels none of it', async () => {
  void prefetchPage('/teach/ai-settings')
  await flush()
  void prefetchPage('/teach/bank', true)
  void prefetchPage('/teach/bank', true)
  cancelPrefetch()
  await flush()
  expect(sent()).toEqual(['/ai-settings/connection', BANK, '/solo/practice/bank'])
})

test('what was read on pointing is not read again by a page opened within five seconds', async () => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
  void prefetchPage('/teach/bank', true)
  await flush()
  await answer({ items: ['a'] })
  await answer([])
  now.mockReturnValue(1_000_000 + 4_900)
  const page = renderHook(() => useResource<{ items: string[] }>(BANK, { keep: true }))
  await flush()
  expect(page.result.current).toMatchObject({ data: { items: ['a'] }, stale: false })
  expect(sent().filter(path => path === BANK)).toHaveLength(1)
  now.mockRestore()
})

test.each([['idle', false, 0], ['on pointing, more than five seconds ago', true, 5_100]])('what was read %s is read again', async (_, urgent, later) => {
  const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000)
  void prefetchPage('/teach/bank', urgent)
  await flush()
  await answer({ items: ['a'] })
  await answer([])
  now.mockReturnValue(1_000_000 + later)
  const page = renderHook(() => useResource<{ items: string[] }>(BANK, { keep: true }))
  await flush()
  expect(page.result.current.stale).toBe(true)
  expect(sent().filter(path => path === BANK)).toHaveLength(2)
  now.mockRestore()
})

test('a page\'s own read on the way is not sent again by pointing at its link', async () => {
  renderHook(() => useResource(BANK, { keep: true }))
  await flush()
  void prefetchPage('/teach/bank', true)
  await flush()
  expect(sent()).toEqual([BANK, '/solo/practice/bank'])
})
