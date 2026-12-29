import type { ActivityMaterial } from '../../../../contract/classroomClient'
import { materialKey } from '../../bank/AiDraftPanel'

/**
 * AI 出題 → 給學生看的資料 (新增活動): which rows AI 出題 brought in (material id → its key) and
 * which keys the teacher took out with × (never brought back). Kept on this device with the list
 * (draftStorage DraftMaterials); nothing about it reaches the server.
 */
export type AiMaterialState = { fromAi: Record<string, string>; dismissed: string[] }

export const emptyAiState = (): AiMaterialState => ({ fromAi: {}, dismissed: [] })

/** The keys a row of the list stands for: its link, a PDF's file name, and what AI 出題 sent. */
function keysOf(item: ActivityMaterial, state: AiMaterialState): string[] {
  const keys: string[] = []
  if (item.url) keys.push(materialKey({ kind: 'url', url: item.url }))
  if (item.kind === 'pdf' && !item.url) keys.push(`pdfname:${item.title}`)
  const sent = state.fromAi[item.id]
  if (sent) keys.push(sent)
  return keys
}

export function presentKeys(items: ActivityMaterial[], state: AiMaterialState): Set<string> {
  return new Set(items.flatMap(item => keysOf(item, state)))
}

export const dismissKeys = keysOf

const storageKey = (accountId: string, courseId: string) => `socrates.newActivityMaterials:${accountId}:${courseId}`

type Snapshot = { materials: ActivityMaterial[]; ai: AiMaterialState }

/** Before 先試一次 leaves 新增活動: the list (uploaded already, not yet attached) for the way back. */
export function saveMaterialSnapshot(accountId: string, courseId: string, snapshot: Snapshot) {
  try {
    sessionStorage.setItem(storageKey(accountId, courseId), JSON.stringify(snapshot))
  } catch {
    // Private mode or full storage: the list starts empty again, as before.
  }
}

/** Back from 先試一次: the list once, then forgotten. */
export function readMaterialSnapshot(accountId: string, courseId: string): Snapshot | null {
  try {
    const key = storageKey(accountId, courseId)
    const raw = sessionStorage.getItem(key)
    sessionStorage.removeItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Snapshot
    return Array.isArray(parsed.materials) && parsed.ai ? parsed : null
  } catch {
    return null
  }
}
