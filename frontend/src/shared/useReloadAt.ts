import { useEffect, useRef } from 'react'

/** Read a little after the moment itself, so the server's clock is past it too. */
const AFTER_MS = 1000
/** Past it on this clock and the server still has the old status: its clock is behind, look again. */
const BEHIND_MS = 5000
// setTimeout holds a signed 32-bit delay.
const MAX_MS = 2 ** 31 - 1

type Timed = { status: string; starts_at?: number | null; ends_at?: number | null }

/** When the next of these activities changes by itself: a scheduled one opens, an open one ends (seconds). */
export function nextChange(items: Timed[]): number | null {
  const times = items.flatMap(item => (item.status === 'scheduled' ? item.starts_at : item.status === 'open' ? item.ends_at : null) ?? [])
  return times.length ? Math.min(...times) : null
}

/** Reads the page's data again when something on it changes by itself at `at` (epoch seconds): an
 * activity opens or ends. Goes on until the caller gives another time, or null when nothing is left
 * to wait for. `every`: also look this often meanwhile, for a time that may be moved. */
export function useReloadAt(at: number | null, reload: () => unknown, every = MAX_MS) {
  const latest = useRef(reload)
  latest.current = reload
  useEffect(() => {
    if (at === null) return
    let timer: number
    let live = true
    const wait = () => {
      const left = at * 1000 - Date.now()
      timer = window.setTimeout(async () => { await latest.current(); if (live) wait() }, Math.min(left > 0 ? left + AFTER_MS : BEHIND_MS, every))
    }
    wait()
    return () => { live = false; window.clearTimeout(timer) }
  }, [at, every])
}
