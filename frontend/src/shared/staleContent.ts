import { useEffect, useSyncExternalStore } from 'react'

// What is still on screen in the language from before a switch, because reading it again failed.
// Each holder leaves its own way of reading again here; the banner (StaleLanguageBanner) runs them.
const retries = new Set<() => void>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

const notify = () => listeners.forEach(listener => listener())

/** While `stale`, say so on the page and offer `retry`. */
export function useReportStale(stale: boolean, retry: () => void) {
  useEffect(() => {
    if (!stale) return
    retries.add(retry)
    notify()
    return () => { retries.delete(retry); notify() }
  }, [stale, retry])
}

export function useHasStaleContent(): boolean {
  return useSyncExternalStore(subscribe, () => retries.size > 0)
}

export function retryStaleContent() {
  for (const retry of [...retries]) retry()
}
