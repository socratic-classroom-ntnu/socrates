/**
 * Reads what a page is about to need before it is opened, into resourceCache. One request at a
 * time, silent: a failure keeps nothing, says nothing and never signs anyone out. A page that opens
 * while its read is still on the way takes that request over (resourceCache.pendingResource).
 */
import { api } from './classroomClient'
import { keepResource, peekResource, pendingResource, resourceGeneration, trackResource } from './resourceCache'

type Job = () => Promise<void>

let queue: Job[] = []
let running = false

async function drain(): Promise<void> {
  if (running) return
  running = true
  while (queue.length) await queue.shift()!()
  running = false
}

/** Jobs not sent yet are dropped; the one on the way finishes. */
export function cancelPrefetch(): void {
  queue = []
}

async function read<T>(path: string): Promise<T | undefined> {
  const kept = peekResource<T>(path)
  if (kept !== undefined || pendingResource(path)) return kept
  const generation = resourceGeneration()
  const request = trackResource(path, api(path, 'GET', undefined, undefined, { background: true }))
  try {
    const data = await request
    keepResource(path, data, generation)
    return data as T
  } catch {
    return undefined
  }
}

/** Queued for the account signed in now: after any clear it is no longer wanted. */
function job(path: string): Job {
  const generation = resourceGeneration()
  return async () => {
    if (generation !== resourceGeneration()) return
    await read(path)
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

/** Resolves once these are read (never, if they are cancelled first). */
export function prefetchPage(href: string, urgent = false): Promise<void> {
  const paths = PAGE_DATA[href]
  if (!paths) return Promise.resolve()
  return new Promise(done => add([...paths.map(path => job(path)), async () => done()], urgent))
}

/** 課程頁：課程和活動清單（清單帶著卡片的統計）。只給滑到或聚焦的那一門。 */
export function prefetchCourse(courseId: string): void {
  add([job(`/courses/${courseId}?role=teacher`), job(`/courses/${courseId}/activities?role=teacher`)], true)
}
