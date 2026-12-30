import { useCallback, useEffect, useRef, useState } from 'react'
import { api, typedApi } from '../../../contract/classroomClient'
import { errorCode } from '../../../i18n/errors'
import type { components } from '../../../contract/classroomTypes'
import type { FoundPageLink } from './FoundPage'

export type SoloSearch = components['schemas']['SoloSearchView']
export type SoloSearchList = components['schemas']['SoloSearchList']
export type SearchKind = SoloSearch['kind']
export type SearchRequest = { kind: SearchKind; query: string; after?: string }
/** Why the last search gave nothing to show: failed (not counted, try again), the limit is used
 * up, the course's AI cannot search (known from the list before any search too: available), or
 * the activity ended meanwhile. */
export type SearchProblem = 'failed' | 'refused' | 'limit' | 'unavailable' | 'ended'

/** The longest query the backend takes (SEARCH_QUERY_LIMIT in its contracts). */
export const SEARCH_QUERY_LIMIT = 200

/** The lists of a search whose results open here: 專家怎麼說's cards, or the web results of any
 * other kind */
export type FoundList = 'experts' | 'sources'

/** A page of the results opened over them: which result, and how far the results were scrolled. */
export type OpenedPage = FoundPageLink & { searchId: string; listed: FoundList; position: number; scroll: number }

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
  /** The page open over the results; kept here so it is still open after a switch of tabs or
   * the phone's sheet closing. Another search or 返回 to 查一查 closes it. */
  page: OpenedPage | null
  openFound(search: SoloSearch, listed: FoundList, position: number, scroll: number): void
  closePage(): void
}

const PROBLEMS: Record<string, SearchProblem> = {
  SOLO_SEARCH_LIMIT: 'limit',
  SOLO_SEARCH_REFUSED: 'refused',
  SOLO_SEARCH_UNAVAILABLE: 'unavailable',
  ACTIVITY_ENDED: 'ended',
}

/** Why no new search can be asked, as 查一查 itself reads it: every search is used up, or it is
 * closed (the activity ended, or the AI cannot search). */
export function searchStops({ list, problem, available }: SoloSearchState) {
  return {
    usedUp: problem === 'limit' || (list !== null && list.used >= list.limit),
    unavailable: problem === 'unavailable' || !available,
    ended: problem === 'ended' || Boolean(list?.ended),
  }
}

/** 查一查's state, kept by the left column so it survives switching tabs. What was searched stays
 * here and on the server for the student only: the tutor never gets it. */
export function useSoloSearch(activityId: string): SoloSearchState {
  const [list, setList] = useState<SoloSearchList | null>(null)
  const [current, setCurrent] = useState<SoloSearch | null>(null)
  const [pending, setPending] = useState<SearchRequest | null>(null)
  const [problem, setProblem] = useState<SearchProblem | null>(null)
  const [last, setLast] = useState<SearchRequest | null>(null)
  const [page, setPage] = useState<OpenedPage | null>(null)
  const running = useRef<AbortController | null>(null)
  // Each reopening's reread gets the next number; only the latest may land. Another show, 返回 or a
  // new search takes a number too, so an earlier reread (even of the same search) is dropped.
  const reread = useRef(0)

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
    reread.current += 1
    setPage(null)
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
      // The same question again comes back as the search already listed: not counted or listed twice.
      setList(before => before && {
        ...before,
        used: before.used + (found.counted && !before.items.some(item => item.id === found.id) ? 1 : 0),
        items: [found, ...before.items.filter(item => item.id !== found.id)],
      })
    }, error => {
      if (controller.signal.aborted) return
      const code = errorCode(error)
      const next = (code && PROBLEMS[code]) || 'failed'
      setProblem(next)
      if (next === 'limit') setList(before => before && { ...before, used: before.limit })
      if (next === 'ended') setList(before => before && { ...before, ended: true })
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

  const openFound = useCallback((search: SoloSearch, listed: FoundList, position: number, scroll: number) => {
    const found = search[listed][position]
    if (!found) return
    const { url, title, outlet } = found
    setPage({
      url, title, outlet, searchId: search.id, listed, position, scroll,
      load: signal => typedApi('/solo/activities/{activity_id}/searches/{search_id}/{listed}/{position}/page', 'GET', {
        path: { activity_id: activityId, search_id: search.id, listed, position },
        signal,
      }).catch(error => {
        // Ended meanwhile: behind this page the results become links to their originals.
        if (errorCode(error) === 'ACTIVITY_ENDED') setList(before => before && { ...before, ended: true })
        throw error
      }),
    })
  }, [activityId])
  const closePage = useCallback(() => setPage(null), [])

  const show = useCallback((search: SoloSearch | null) => {
    setPage(null)
    setProblem(null)
    const ticket = ++reread.current
    if (search === null) {
      setCurrent(null)
      return
    }
    // The passage of 老師的資料 kept on this page may be gone: the teacher can remove a material
    // or stop showing it after the search. Shown without it until the server's own reading of the
    // search comes back, and without it still when that read fails.
    setCurrent({ ...search, material: null })
    ;(api(`/solo/activities/${encodeURIComponent(activityId)}/searches`) as Promise<SoloSearchList>)
      .then(found => {
        if (!found || reread.current !== ticket) return
        setList(found)
        const fresh = found.items.find(item => item.id === search.id)
        if (fresh) setCurrent(fresh)
      }, () => undefined)
  }, [activityId])

  // The AI cannot search now (none set for 我的練習, or a connection without web search): known
  // from the list, before the student types, and not only after a search is refused.
  const available = list?.available !== false
  return { list, current, pending, problem, last, available, run, cancel, show, page, openFound, closePage }
}
