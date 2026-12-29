/**
 * Reads what a page is about to need before it is opened, into resourceCache. Silent: a failure
 * keeps nothing, says nothing and never signs anyone out. A page that opens while its read is still
 * on the way takes that request over (resourceCache.pendingResource).
 *
 * Two kinds. When idle: one request at a time, dropped on a page change. When the link is pointed
 * at, focused or pressed (`urgent`): sent at once, side by side, never cancelled, and what arrives
 * is not read again by a page opened within FRESH_MS.
 */
import { api } from './classroomClient'
import { handOffResource, keepResource, peekResource, pendingResource, resourceGeneration, trackResource } from './resourceCache'
import type { components } from './classroomTypes'

type Job = () => Promise<void>

/** 一門課最多先讀幾個活動的統計。 */
export const PREFETCH_STATS_LIMIT = 8
/** 滑到連結時讀到的內容，這段時間內開頁不再讀一次。 */
export const FRESH_MS = 5_000

let queue: Job[] = []
let running = false

async function drain(): Promise<void> {
  if (running) return
  running = true
  while (queue.length) await queue.shift()!()
  running = false
}

/** Queued jobs not sent yet are dropped; the ones on the way finish. */
export function cancelPrefetch(): void {
  queue = []
}

async function read<T>(path: string, urgent: boolean): Promise<T | undefined> {
  const kept = peekResource<T>(path)
  if (kept !== undefined || pendingResource(path)) return kept
  const generation = resourceGeneration()
  const request = trackResource(path, api(path, 'GET', undefined, undefined, { background: true }))
  try {
    const data = await request
    keepResource(path, data, generation)
    if (urgent) handOffResource(path, FRESH_MS)
    return data as T
  } catch {
    return undefined
  }
}

/** Queued for the account signed in now: after any clear it is no longer wanted. */
function job(path: string, after?: (data: unknown) => void, urgent = false): Job {
  const generation = resourceGeneration()
  return async () => {
    if (generation !== resourceGeneration()) return
    const data = await read(path, urgent)
    if (data !== undefined && generation === resourceGeneration()) after?.(data)
  }
}

/** `urgent`: the pointer or the focus is on the link, so these go before what is already queued. */
function add(jobs: Job[], urgent: boolean): void {
  queue = urgent ? [...jobs, ...queue] : [...queue, ...jobs]
  void drain()
}

const PAGE_DATA: Record<string, string[]> = {
  '/teach/bank': ['/teacher-bank/items', '/solo/practice/bank'],
  '/teach/ai-settings': ['/ai-settings/connection'],
}

/**
 * `urgent` sends them all now. Otherwise they are queued, and this resolves once they are read
 * (never, if they are cancelled first).
 */
export function prefetchPage(href: string, urgent = false): Promise<void> {
  const paths = PAGE_DATA[href]
  if (!paths) return Promise.resolve()
  if (urgent) return Promise.all(paths.map(path => job(path, undefined, true)())).then(() => undefined)
  return new Promise(done => add([...paths.map(path => job(path)), async () => done()], false))
}

/** 課程頁：課程、活動清單，接著是進行中／已結束活動的統計。只給滑到或聚焦的那一門。 */
export function prefetchCourse(courseId: string): void {
  void job(`/courses/${courseId}?role=teacher`, undefined, true)()
  void job(`/courses/${courseId}/activities?role=teacher`, data => {
      const cards = (data as components['schemas']['ActivityTeacherList']).items
      add(cards.filter(card => card.status === 'open' || card.status === 'ended').slice(0, PREFETCH_STATS_LIMIT)
        .map(card => job(`/solo/activities/${card.id}/progress`)), true)
  }, true)()
}
