import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './classroomClient'
import { dropResource, isHandedOff, keepResource, peekResource, pendingResource, resourceGeneration, takeHandOff, trackResource } from './resourceCache'

/** `stale`: the data is what was kept from an earlier visit and the new read has not answered yet. */
export type Resource<T> = { data: T | null; error: unknown; loading: boolean; stale?: boolean; reload(): Promise<void> }

type State<T> = { path: string | null; data: T | null; error: unknown; loading: boolean; stale: boolean }

// The server says this reader may not see it, or it is gone: what was kept must not stay on screen.
const GONE = new Set([401, 403, 404, 410])
function isGone(error: unknown): boolean {
  return GONE.has((error as { status?: number } | null)?.status ?? 0)
}

function start<T>(path: string | null, keep: boolean): State<T> {
  const kept = keep && path !== null ? peekResource<T>(path) : undefined
  if (kept === undefined) return { path, data: null, error: null, loading: path !== null, stale: false }
  return { path, data: kept, error: null, loading: false, stale: !isHandedOff(path as string) }
}

/**
 * GET `path` whenever it changes; `null` skips the request. Data belongs to the path it came
 * from: after the path changes the old data is never returned, not even for one render, and
 * answers for an old path (load or reload) are dropped, and so is one asked for before the answer
 * already shown (it would put back, say, the language from before a switch).
 *
 * `keep` (only for pages where last visit's data does no harm for a moment): a path read before is
 * shown at once from memory (see resourceCache) while it is read again. A 401/403/404/410 then
 * takes it away; other failures leave it, next to the error.
 *
 * `read` replaces the plain GET when the page has its own typed function for this path.
 */
export function useResource<T>(path: string | null, { keep = false, read: own }: { keep?: boolean; read?: () => Promise<T> } = {}): Resource<T> {
  const fetcher = useRef(own)
  fetcher.current = own
  const [state, setState] = useState<State<T>>(() => start<T>(path, keep))
  const current = useRef(path)
  current.current = path
  const asked = useRef(0)
  const answered = useRef(0)

  useEffect(() => {
    setState(previous => previous.path === path && previous.data !== null
      ? { ...previous, loading: !keep && path !== null }
      : start<T>(path, keep))
    if (path === null || (keep && takeHandOff(path))) return
    let live = true
    const get = () => fetcher.current ? fetcher.current() : api(path)
    const read = () => {
      const turn = ++asked.current
      const generation = resourceGeneration()
      // A read of this path still on the way (sent ahead, say) is this read; if it fails, ask again.
      const ahead = keep ? pendingResource(path) : undefined
      ;(ahead ? ahead.catch(get) : keep ? trackResource(path, get()) : get()).then(
        data => {
          if (!live || turn < answered.current) return
          // Something was written (or the account changed) while this was on its way: it may be from before.
          if (keep && generation !== resourceGeneration()) { read(); return }
          answered.current = turn
          if (keep) keepResource(path, data, generation)
          setState({ path, data: data as T, error: null, loading: false, stale: false })
        },
        error => {
          if (!live || turn <= answered.current) return
          if (keep && isGone(error)) dropResource(path)
          setState(previous => {
            const data = keep && !isGone(error) && previous.path === path ? previous.data : null
            return { path, data, error, loading: false, stale: data !== null && previous.stale }
          })
        },
      )
    }
    read()
    return () => { live = false }
  }, [path, keep])

  useEffect(() => () => { current.current = null }, [])

  // After a mutation: fetch again and keep showing the current data meanwhile; a failure keeps it too
  // (except, for kept data, one that says it may not be shown).
  const reload = useCallback(async () => {
    if (path === null) return
    const turn = ++asked.current
    const generation = resourceGeneration()
    try {
      const data = await (fetcher.current ? fetcher.current() : api(path))
      if (current.current !== path || turn < answered.current) return
      answered.current = turn
      if (keep) keepResource(path, data, generation)
      setState({ path, data: data as T, error: null, loading: false, stale: false })
    } catch (error) {
      if (current.current !== path || turn <= answered.current) return
      const gone = keep && isGone(error)
      if (gone) dropResource(path)
      setState(previous => previous.path === path ? { ...previous, ...(gone && { data: null, stale: false }), error, loading: false } : previous)
    }
  }, [path, keep])

  const shown = state.path === path ? state : start<T>(path, keep)
  return { data: shown.data, error: shown.error, loading: shown.loading, stale: shown.stale, reload }
}
