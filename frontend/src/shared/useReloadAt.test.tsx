import { act, renderHook } from '@testing-library/react'
import { useReloadAt } from './useReloadAt'

const START = 1_800_000_000
beforeEach(() => { jest.useFakeTimers({ now: START * 1000 }) })
afterEach(() => { jest.useRealTimers() })
const pass = (seconds: number) => act(async () => { await jest.advanceTimersByTimeAsync(seconds * 1000) })

test('reads again just after the time, and keeps trying while the server still has the old status', async () => {
  const reload = jest.fn()
  const { rerender, unmount } = renderHook(({ at }: { at: number | null }) => useReloadAt(at, reload), { initialProps: { at: START + 60 as number | null } })
  await pass(60)
  expect(reload).not.toHaveBeenCalled()
  await pass(1)
  expect(reload).toHaveBeenCalledTimes(1)
  await pass(5)
  expect(reload).toHaveBeenCalledTimes(2)
  rerender({ at: null })
  await pass(600)
  expect(reload).toHaveBeenCalledTimes(2)
  unmount()
})

test('a time further away than a timer can hold does not fire at once', async () => {
  const reload = jest.fn()
  renderHook(() => useReloadAt(START + 90 * 86400, reload))
  await pass(3600)
  expect(reload).not.toHaveBeenCalled()
})

test('looks every so often when the time may be moved, and stops when the page is left', async () => {
  const reload = jest.fn()
  const { unmount } = renderHook(() => useReloadAt(START + 3600, reload, 30_000))
  await pass(61)
  expect(reload).toHaveBeenCalledTimes(2)
  unmount()
  await pass(3600)
  expect(reload).toHaveBeenCalledTimes(2)
})
