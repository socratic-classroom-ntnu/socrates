import { useSyncExternalStore } from 'react'
import { api, ApiError } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { errorCode } from '../../../i18n/errors'

type View = components['schemas']['ActivityTeacherView']

/** 發布前最多等 AI 寫立場和理由多久，到了就不等。比後端一條連線的上限（130 秒）長一點；用真的 AI 量過再調。 */
export const EXPANSION_WAIT_MS = 135_000

/**
 * 一次發布走到哪裡。running：正在送；writing：在等 AI 寫立場和理由。結束後是結果：
 * published；noReasons：發布了，但沒有立場和理由；draftChanged：等待中草稿改過，沒有發布；failed：沒有發布。
 */
export type Publishing = {
  courseId: string
  title: string
  step: 'running' | 'writing' | 'published' | 'noReasons' | 'draftChanged' | 'failed'
  error?: unknown
}

export const isRunning = (item: Publishing | undefined) => item?.step === 'running' || item?.step === 'writing'

// 發布不屬於哪一頁：老師在等待中離開，結果由之後看到這個活動的頁面說，不會沒人講
let items: ReadonlyMap<string, Publishing> = new Map()
const listeners = new Set<() => void>()

function put(id: string, item: Publishing | null) {
  const next = new Map(items)
  if (item) next.set(id, item)
  else next.delete(id)
  items = next
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Every publish under way, and every result no page has told the teacher yet, by activity id. */
export function usePublishing() {
  return useSyncExternalStore(subscribe, () => items)
}

/** The page has told the teacher this result. */
export function dismissPublishing(id: string) {
  if (items.has(id)) put(id, null)
}

/**
 * 發布 `saved`（剛存好或剛讀到的活動）。還沒有立場和理由就請 AI 寫；寫不出來照樣發布。
 * 草稿活動先寫再發布；已經發布的先讓修改上線，寫好再發布一次，中途有學生開始作答也不會丟掉修改。
 * 每次發布都帶著按下時的草稿版本，之後才存的草稿不會發布出去。不會 reject，結果看 `usePublishing`。
 */
export async function publishActivity(saved: View): Promise<void> {
  if (isRunning(items.get(saved.id))) return
  const item = { courseId: saved.course_id, title: saved.draft.title }
  put(saved.id, { ...item, step: 'running' })
  try {
    const step = await send(saved, () => put(saved.id, { ...item, step: 'writing' }))
    put(saved.id, { ...item, step })
  } catch (error) {
    const changed = ['ACTIVITY_DRAFT_CHANGED', 'EXPANSION_STALE'].includes(errorCode(error) ?? '')
    put(saved.id, { ...item, ...(changed ? { step: 'draftChanged' } : { step: 'failed', error }) })
  }
}

async function send(saved: View, writing: () => void): Promise<'published' | 'noReasons'> {
  const publish = () => api(`/activities/${saved.id}/publish`, 'POST', { draft_version: saved.draft_version })
  if (saved.expansion) {
    await publish()
    return 'published'
  }
  if (saved.status === 'draft') {
    writing()
    const written = await writeExpansion(saved.id)
    await publish()
    return written ? 'published' : 'noReasons'
  }
  await publish()
  // 修改已經上線；之後的失敗（例如第一位學生開始作答）只會少了立場和理由
  writing()
  try {
    if (!await writeExpansion(saved.id)) return 'noReasons'
    await publish()
    return 'published'
  } catch {
    return 'noReasons'
  }
}

/** Whether the AI wrote them in time. Only a 409 throws: locked, or the narrative changed meanwhile. */
async function writeExpansion(activityId: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), EXPANSION_WAIT_MS) })
  const written = api(`/activities/${activityId}/expansion`, 'POST').then(() => true, error => {
    if (error instanceof ApiError && error.status === 409) throw error
    return false
  })
  try {
    return await Promise.race([written, waited])
  } finally {
    clearTimeout(timer)
  }
}
