import { act, renderHook } from '@testing-library/react'
import { useBackCloses } from './useBackCloses'

/** The Navigation API as browsers have it, over jsdom's history: a key per entry, kept when the
 * entry's state is replaced. */
function withNavigation() {
  const entry = { currentEntry: { key: 'under' }, traverseTo: jest.fn(() => ({ finished: Promise.resolve() })) }
  Object.defineProperty(window, 'navigation', { configurable: true, value: entry })
  const push = jest.spyOn(history, 'pushState').mockImplementation(() => { entry.currentEntry = { key: 'found' } })
  return { entry, restore: () => { push.mockRestore(); Reflect.deleteProperty(window, 'navigation') } }
}

test('its entry is taken away even when the router replaced the state on it meanwhile', async () => {
  const { entry, restore } = withNavigation()
  const onBack = jest.fn()
  const { unmount } = renderHook(() => useBackCloses(onBack))
  await act(async () => undefined)
  history.replaceState({ key: 'router' }, '')
  unmount()
  expect(entry.traverseTo).toHaveBeenCalledWith('under')
  expect(onBack).not.toHaveBeenCalled()
  restore()
})

test('an entry that is not its own is left alone', async () => {
  const { entry, restore } = withNavigation()
  const { unmount } = renderHook(() => useBackCloses(jest.fn()))
  await act(async () => undefined)
  entry.currentEntry = { key: 'courses' }
  unmount()
  expect(entry.traverseTo).not.toHaveBeenCalled()
  restore()
})
