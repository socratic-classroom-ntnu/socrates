import { useSyncExternalStore } from 'react'
import { api, ApiError } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { errorCode } from '../../../i18n/errors'
import { translateMissing } from '../translations/translationApi'

type View = components['schemas']['ActivityTeacherView']

/** 發布前最多等 AI 寫立場和理由多久，到了就不等。比後端一條連線的上限（130 秒）長一點；用真的 AI 量過再調。 */
export const EXPANSION_WAIT_MS = 135_000
/** 發布前最多等翻譯多久；和立場理由各算各的。翻譯到時候還沒完就照樣發布。 */
export const TRANSLATION_WAIT_MS = 30_000

/**
 * 一次發布走到哪裡。running：正在送；writing：在等 AI 寫立場和理由。結束後是結果：
 * published；noReasons：發布了，但沒有立場和理由（原因在 why）；draftChanged：等待中草稿改過，沒有發布；failed：沒有發布。
 */
export type Publishing = {
  courseId: string
  title: string
  step: 'running' | 'writing' | 'published' | 'noReasons' | 'draftChanged' | 'failed'
  error?: unknown
  /** 沒有立場和理由的原因；不知道原因就沒有這一欄 */
  why?: WhyNoReasons
  /** 按下發布時的草稿版本：「再試一次」只補那一版，不會把之後的修改發布出去 */
  draftVersion?: string
  /** 發布成功但沒翻成的語言數：那些語言的學生看原文 */
  untranslated?: number
  /** 發布時翻譯還沒完成（unfinished），或讀不到結果、不知道有沒有完成（unknown） */
  translation?: 'unfinished' | 'unknown'
}

/** noConnection：沒有可用的 AI 連線；aiFailed：有連線，但 AI 這次沒有寫成；locked：已經有學生開始作答，不能再加 */
export type WhyNoReasons = 'noConnection' | 'aiFailed' | 'locked'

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
 * 缺的或過期的譯文一起補；翻不成、等太久或讀不到結果都照樣發布。
 * 每次發布都帶著按下時的草稿版本，之後才存的草稿不會發布出去。不會 reject，結果看 `usePublishing`。
 */
export async function publishActivity(saved: View): Promise<void> {
  if (isRunning(items.get(saved.id))) return
  const item = { courseId: saved.course_id, title: saved.draft.title, draftVersion: saved.draft_version }
  put(saved.id, { ...item, step: 'running' })
  try {
    const result = await send(saved, () => put(saved.id, { ...item, step: 'writing' }))
    put(saved.id, { ...item, ...result })
  } catch (error) {
    const changed = ['ACTIVITY_DRAFT_CHANGED', 'EXPANSION_STALE'].includes(errorCode(error) ?? '')
    put(saved.id, { ...item, ...(changed ? { step: 'draftChanged' } : { step: 'failed', error }) })
  }
}

/** 發布了但沒有立場和理由，再請 AI 寫一次；寫好就讓它上線。結果一樣看 `usePublishing`。 */
export async function retryReasons(activityId: string, last: Publishing): Promise<void> {
  if (isRunning(items.get(activityId))) return
  const item = { courseId: last.courseId, title: last.title, draftVersion: last.draftVersion }
  put(activityId, { ...item, step: 'writing' })
  put(activityId, { ...item, ...await addReasons(activityId, () => sendPublish(activityId, last.draftVersion)) })
}

const sendPublish = (activityId: string, draftVersion?: string): Promise<View> =>
  api(`/activities/${activityId}/publish`, 'POST', { draft_version: draftVersion })

type Reasons = { step: 'published' } | { step: 'noReasons'; why?: WhyNoReasons }
type Translation = Pick<Publishing, 'untranslated' | 'translation'>
type Sent = Translation & Reasons

async function send(saved: View, writing: () => void): Promise<Sent> {
  const publish = () => sendPublish(saved.id, saved.draft_version)
  if (saved.status === 'draft') {
    writing()
    const [missing, translated] = await Promise.all([saved.expansion ? null : writeExpansion(saved.id), translate(saved.id)])
    await publish()
    return { ...(missing ? { step: 'noReasons', why: missing } : { step: 'published' }), ...translated }
  }
  // 系統題庫的題目不用 AI，發布時後端就帶入了
  const live = await publish()
  writing()
  const [reasons, translated] = await Promise.all([saved.expansion || live.expansion ? { step: 'published' as const } : addReasons(saved.id, publish), translate(saved.id)])
  return { ...reasons, ...translated }
}

/** 修改已經上線；之後的失敗（例如第一位學生開始作答）只會少了立場和理由 */
async function addReasons(activityId: string, publish: () => Promise<unknown>): Promise<Reasons> {
  try {
    const missing = await writeExpansion(activityId)
    if (missing) return { step: 'noReasons', why: missing }
    await publish()
    return { step: 'published' }
  } catch (error) {
    const locked = ['EXPANSION_LOCKED', 'ACTIVITY_LOCKED', 'ACTIVITY_ACTION_UNAVAILABLE'].includes(errorCode(error) ?? '')
    return { step: 'noReasons', ...(locked && { why: 'locked' }) }
  }
}

/** Where the translations stand, waiting at most TRANSLATION_WAIT_MS; a later answer is not heard. */
async function translate(activityId: string): Promise<Translation> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<Translation>(resolve => { timer = setTimeout(() => resolve({ translation: 'unfinished' }), TRANSLATION_WAIT_MS) })
  const asked: Promise<Translation> = translateMissing('activities', activityId).then(
    ({ untranslated, pending }) => ({ untranslated, ...(pending && { translation: 'unfinished' }) }),
    () => ({ translation: 'unknown' }),
  )
  try {
    return await Promise.race([asked, waited])
  } finally {
    clearTimeout(timer)
  }
}

/** Why the AI did not write them in time, or null when it did. Only a 409 throws: locked, or the narrative changed meanwhile. */
async function writeExpansion(activityId: string): Promise<WhyNoReasons | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<WhyNoReasons>(resolve => { timer = setTimeout(() => resolve('aiFailed'), EXPANSION_WAIT_MS) })
  const written = api(`/activities/${activityId}/expansion`, 'POST').then(() => null, (error): WhyNoReasons => {
    if (error instanceof ApiError && error.status === 409) throw error
    return errorCode(error) === 'EXPANSION_UNAVAILABLE' ? 'noConnection' : 'aiFailed'
  })
  try {
    return await Promise.race([written, waited])
  } finally {
    clearTimeout(timer)
  }
}
