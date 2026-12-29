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

type Job = () => Promise<void>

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

async function read<T>(path: string, urgent: boolean, signal?: AbortSignal): Promise<T | undefined> {
  const kept = peekResource<T>(path)
  if (kept !== undefined || pendingResource(path)) return kept
  const generation = resourceGeneration()
  const request = trackResource(path, api(path, 'GET', undefined, signal, { background: true }))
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
function job(path: string, urgent = false, signal?: AbortSignal): Job {
  const generation = resourceGeneration()
  return async () => {
    if (signal?.aborted || generation !== resourceGeneration()) return
    await read(path, urgent, signal)
  }
}

function add(jobs: Job[]): void {
  queue = [...queue, ...jobs]
  void drain()
}

const PAGE_DATA: Record<string, string[]> = {
  // 首頁（學生的側欄；老師剛登入時）與學生的我的練習
  '/': ['/courses'],
  '/my-dialogues': ['/solo/practice', '/solo/practice/bank'],
  '/teach/bank': ['/teacher-bank/items', '/solo/practice/bank'],
  '/teach/ai-settings': ['/ai-settings/connection'],
}

/**
 * `urgent` sends them all now. Otherwise they are queued, and this resolves once they are read
 * (never, if they are cancelled first). Aborting `signal` drops the reads not sent and those on the way.
 */
export function prefetchPage(href: string, urgent = false, signal?: AbortSignal): Promise<void> {
  const paths = PAGE_DATA[href]
  if (!paths) return Promise.resolve()
  if (urgent) return Promise.all(paths.map(path => job(path, true, signal)())).then(() => undefined)
  return new Promise(done => add([...paths.map(path => job(path, false, signal)), async () => done()]))
}

/** 課程頁：課程和活動清單（清單帶著卡片的統計）。只給滑到或聚焦的那一門。 */
export function prefetchCourse(courseId: string, role: 'student' | 'teacher' = 'teacher'): void {
  void job(`/courses/${courseId}?role=${role}`, true)()
  void job(`/courses/${courseId}/activities?role=${role}`, true)()
}

/** 活動頁：即時狀況和統計分析共用進度；另外讀那一頁自己要的。只給滑到、聚焦或按下的那一個。 */
export function prefetchActivityTabs(activityId: string, tab: 'live' | 'analysis' = 'live'): void {
  void job(`/solo/activities/${activityId}/progress`, true)()
  void job(tab === 'live' ? `/activities/${activityId}` : `/solo/activities/${activityId}/decision-factors`, true)()
}
