import { useCallback, useEffect, useRef, useState } from 'react'
import { api, typedApi } from '../../../contract/classroomClient'
import { errorCode } from '../../../i18n/errors'
import type { components } from '../../../contract/classroomTypes'

export type SoloSearch = components['schemas']['SoloSearchView']
export type SoloSearchList = components['schemas']['SoloSearchList']
export type SearchKind = SoloSearch['kind']
export type SearchRequest = { kind: SearchKind; query: string; after?: string }
/** Why the last search gave nothing to show: failed (not counted, try again), the limit is used
 * up, the course's AI cannot search (known from the list before any search too: available), or
 * the activity ended meanwhile. */
export type SearchProblem = 'failed' | 'limit' | 'unavailable' | 'ended'

export type SoloSearchState = {
  list: SoloSearchList | null
  current: SoloSearch | null
  pending: SearchRequest | null
  problem: SearchProblem | null
  last: SearchRequest | null
  /** Whether a new search can be asked now (the list's available). False only stops new
   * searches: the student's own earlier ones stay listed and readable. */
  available: boolean
  run(request: SearchRequest): void
  cancel(): void
  show(search: SoloSearch | null): void
}

const PROBLEMS: Record<string, SearchProblem> = {
  SOLO_SEARCH_LIMIT: 'limit',
  SOLO_SEARCH_UNAVAILABLE: 'unavailable',
  ACTIVITY_ENDED: 'ended',
}

/** 查一查's state, kept by the left column so it survives switching tabs. What was searched stays
 * here and on the server for the student only: the tutor never gets it. */
export function useSoloSearch(activityId: string): SoloSearchState {
  const [list, setList] = useState<SoloSearchList | null>(null)
  const [current, setCurrent] = useState<SoloSearch | null>(null)
  const [pending, setPending] = useState<SearchRequest | null>(null)
  const [problem, setProblem] = useState<SearchProblem | null>(null)
  const [last, setLast] = useState<SearchRequest | null>(null)
  const running = useRef<AbortController | null>(null)

  useEffect(() => {
    let live = true
    ;(api(`/solo/activities/${encodeURIComponent(activityId)}/searches`) as Promise<SoloSearchList>)
      .then(found => { if (live && found) setList(found) }, () => undefined)
    return () => {
      live = false
      running.current?.abort()
    }
  }, [activityId])

  const run = useCallback((request: SearchRequest) => {
    running.current?.abort()
    const controller = new AbortController()
    running.current = controller
    setPending(request)
    setProblem(null)
    setLast(request)
    typedApi('/solo/activities/{activity_id}/searches', 'POST', {
      path: { activity_id: activityId },
      body: { kind: request.kind, query: request.query, after: request.after ?? null },
      signal: controller.signal,
    }).then(found => {
      if (controller.signal.aborted) return
      setCurrent(found)
      setList(before => before && {
        ...before,
        used: before.used + (found.counted ? 1 : 0),
        items: [found, ...before.items],
      })
    }, error => {
      if (controller.signal.aborted) return
      const code = errorCode(error)
      const next = (code && PROBLEMS[code]) || 'failed'
      setProblem(next)
      if (next === 'limit') setList(before => before && { ...before, used: before.limit })
    }).finally(() => {
      if (running.current !== controller) return
      running.current = null
      setPending(null)
    })
  }, [activityId])

  const cancel = useCallback(() => {
    running.current?.abort()
    running.current = null
    setPending(null)
  }, [])

  const show = useCallback((search: SoloSearch | null) => {
    setCurrent(search)
    setProblem(null)
  }, [])

  // The AI cannot search now (none set for 我的練習, or a connection without web search): known
  // from the list, before the student types, and not only after a search is refused.
  const available = list?.available !== false
  return { list, current, pending, problem, last, available, run, cancel, show }
}
