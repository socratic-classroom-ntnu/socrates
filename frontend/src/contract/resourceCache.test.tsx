import { act, renderHook } from '@testing-library/react'
import { api } from './classroomClient'
import { RESOURCE_CACHE_LIMIT, clearResourceCache, handOffResource, keepResource, peekResource, resourceGeneration } from './resourceCache'
import { useResource } from './useResource'

jest.mock('./classroomClient', () => ({ api: jest.fn() }))

type Pending = { resolve(value: unknown): void; reject(error: unknown): void }
let pending: Pending[] = []
beforeEach(() => {
  pending = []
  jest.mocked(api).mockReset().mockImplementation(() => new Promise((resolve, reject) => { pending.push({ resolve, reject }) }))
})
const answer = async (value: unknown) => { await act(async () => { pending.shift()!.resolve(value) }) }
const fail = async (status: number) => { await act(async () => { pending.shift()!.reject({ status }) }) }
const open = (path = '/a') => renderHook(() => useResource<string>(path, { keep: true }))
const visit = async (value: string) => { const page = open(); await answer(value); page.unmount() }

test('a page opened again shows what it read last and reads anew', async () => {
  await visit('old')
  const { result } = open()
  expect(result.current).toMatchObject({ data: 'old', loading: false, stale: true })
  await answer('new')
  expect(result.current).toMatchObject({ data: 'new', stale: false })
})

test('nothing is kept unless asked for', async () => {
  const first = renderHook(() => useResource<string>('/a'))
  await answer('old')
  first.unmount()
  expect(renderHook(() => useResource<string>('/a')).result.current.data).toBeNull()
})

test.each([401, 403, 404])('a %s takes the kept data away', async status => {
  await visit('old')
  const { result } = open()
  await fail(status)
  expect(result.current.data).toBeNull()
  expect(peekResource('/a')).toBeUndefined()
})

test('a network error leaves the kept data next to the error', async () => {
  await visit('old')
  const { result } = open()
  await fail(0)
  expect(result.current).toMatchObject({ data: 'old', error: { status: 0 } })
})

test('after a clear (another account) nothing is shown, and an answer asked for before is not kept', async () => {
  await visit('teacher one')
  const page = open()
  act(() => { clearResourceCache() })
  await answer('asked before the clear')
  expect(peekResource('/a')).toBeUndefined()
  page.unmount()
  expect(open().result.current.data).toBeNull()
})

test('a page handed what was just read does not read it again, the next one does', async () => {
  await visit('read')
  handOffResource('/a')
  const first = open()
  expect(first.result.current).toMatchObject({ data: 'read', stale: false })
  expect(api).toHaveBeenCalledTimes(1)
  first.unmount()
  open()
  expect(api).toHaveBeenCalledTimes(2)
})

test('the oldest entry goes when there are too many', () => {
  for (let i = 0; i <= RESOURCE_CACHE_LIMIT; i += 1) keepResource(`/${i}`, i, resourceGeneration())
  expect(peekResource('/0')).toBeUndefined()
  expect(peekResource(`/${RESOURCE_CACHE_LIMIT}`)).toBe(RESOURCE_CACHE_LIMIT)
})
