import { openDB } from 'idb'
import type { ActivityMaterial } from '../../../../contract/classroomClient'
import type { ActivityForm } from './editorState'

// 編輯器的本機未完成暫存：只在這台裝置、這個帳號，7 天後過期。和後端的「草稿」是兩回事。
// materials 只在老師動過「給學生看的資料」時才有；加入這一欄之前存的暫存沒有它，照樣能恢復表單。
export type ActivityDraftSnapshot = { version: 1; form: ActivityForm; updatedAt: string; materials?: DraftMaterials }
/** 給學生看的資料 as the teacher left it: the list in its order, and every material
 * this page has seen, by when it was added here (ms), or 0 when it was already on the activity. Both are
 * empty when the list itself has no unsaved change and only the lost ones are to be remembered.
 * dismissed and fromAi are the page's AiMaterialState: what AI 出題 must not bring back, and what it
 * brought in. A draft kept before they were part of it has neither. */
export type DraftMaterials = {
  items: ActivityMaterial[]; added: Record<string, number>; lost?: LostMaterial[]
  dismissed?: string[]; fromAi?: Record<string, string>
}
/** One the server no longer has. told: a press on 建立活動／儲存變更 stopped to say so, the next goes on. */
export type LostMaterial = { id: string; title: string; told?: boolean }
export type DraftTarget = { kind: 'new'; courseId: string } | { kind: 'activity'; activityId: string }

/** The few operations the store needs; IndexedDB in the browser, a Map in tests. */
export interface DraftKV {
  get(key: string): Promise<unknown>
  put(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

const TTL_MS = 7 * 24 * 60 * 60 * 1000
const DB_NAME = 'socrates-activity-drafts'
const STORE = 'drafts'

function idbKV(): DraftKV {
  const db = () => openDB(DB_NAME, 1, { upgrade(database) { database.createObjectStore(STORE) } })
  return {
    get: async key => (await db()).get(STORE, key),
    put: async (key, value) => { await (await db()).put(STORE, value, key) },
    delete: async key => { await (await db()).delete(STORE, key) },
    keys: async () => (await (await db()).getAllKeys(STORE)).map(String),
  }
}

export function memoryKV(): DraftKV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>()
  return {
    data,
    get: async key => data.get(key),
    put: async (key, value) => { data.set(key, value) },
    delete: async key => { data.delete(key) },
    keys: async () => [...data.keys()],
  }
}

let backend: DraftKV | null = null
/** Test seam; `null` goes back to IndexedDB. */
export function setDraftBackend(kv: DraftKV | null): void { backend = kv }
const store = () => (backend ??= idbKV())

export function activityDraftKey(accountId: string, target: DraftTarget): string {
  return target.kind === 'new' ? `${accountId}:new:${target.courseId}` : `${accountId}:activity:${target.activityId}`
}

const isString = (value: unknown): value is string => typeof value === 'string'

// 舊版表單（有多題與選項，或只有單一輸入、沒有情境描述）暫存的內容不再相容，直接當作沒有
function isForm(value: unknown): value is ActivityForm {
  const f = value as ActivityForm
  return !!f && isString(f.title) && isString(f.scenario) && !('questions' in f)
    && !!f.start && (f.start.mode === 'now' || (f.start.mode === 'at' && isString(f.start.date) && isString(f.start.time)))
    && !!f.end && isString(f.end.date) && isString(f.end.time)
}

function materialsOf(value: unknown): DraftMaterials | undefined {
  const m = value as DraftMaterials | undefined
  return m && Array.isArray(m.items) && m.items.every(item => item && isString(item.id) && isString(item.title)) && m.added && typeof m.added === 'object'
    && (m.lost === undefined || (Array.isArray(m.lost) && m.lost.every(item => item && isString(item.id) && isString(item.title))))
    && (m.dismissed === undefined || (Array.isArray(m.dismissed) && m.dismissed.every(isString)))
    && (m.fromAi === undefined || (!!m.fromAi && typeof m.fromAi === 'object' && Object.values(m.fromAi).every(isString)))
    ? m : undefined
}

function expired(updatedAt: string, now: number): boolean {
  const at = Date.parse(updatedAt)
  return Number.isNaN(at) || now - at > TTL_MS
}

function warn(error: unknown) {
  console.warn('activity draft storage unavailable', error)
}

export async function loadActivityDraft(key: string): Promise<ActivityDraftSnapshot | null> {
  try {
    const raw = (await store().get(key)) as ActivityDraftSnapshot | undefined
    if (raw === undefined) return null
    if (raw?.version !== 1 || !isString(raw.updatedAt) || expired(raw.updatedAt, Date.now()) || !isForm(raw.form)) {
      await store().delete(key)
      return null
    }
    return { ...raw, materials: materialsOf(raw.materials) }
  } catch (error) {
    warn(error)
    return null
  }
}

// 寫入與刪除照呼叫的順序一個一個做：先開始的寫入不會在後來的搬移或清除之後才落地
let writes: Promise<unknown> = Promise.resolve()
function inOrder(work: () => Promise<void>): Promise<void> {
  const mine = writes.then(work)
  writes = mine.catch(() => undefined)
  return mine
}

/** Whether it is really kept. */
export async function saveActivityDraft(key: string, form: ActivityForm, updatedAt: string, materials?: DraftMaterials): Promise<boolean> {
  try {
    await inOrder(() => store().put(key, { version: 1, form, updatedAt, ...(materials && { materials }) } satisfies ActivityDraftSnapshot))
    return true
  } catch (error) {
    warn(error)
    return false
  }
}

export async function clearActivityDraft(key: string): Promise<void> {
  try {
    await inOrder(() => store().delete(key))
  } catch (error) {
    warn(error)
  }
}

export async function purgeExpiredActivityDrafts(now: Date): Promise<void> {
  try {
    for (const key of await store().keys()) {
      const raw = (await store().get(key)) as Partial<ActivityDraftSnapshot> | undefined
      if (!raw || !isString(raw.updatedAt) || expired(raw.updatedAt, now.getTime())) await store().delete(key)
    }
  } catch (error) {
    warn(error)
  }
}
