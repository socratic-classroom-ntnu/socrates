import type { SoloAttemptView } from './soloView'

type Place = Pick<SoloAttemptView, 'id' | 'scenario_index' | 'messages'>

/** The boxes the student writes in: the answer box, what is wrong with the final summary, and
 * talking on after it. Each keeps its own draft. */
export type SoloBox = 'composer' | 'final' | 'after'

export function soloDraftKey(attemptId: string, scenarioIndex: number, box: SoloBox = 'composer') {
  return `solo:draft:${attemptId}:scenario:${scenarioIndex}:${box}`
}

export function readSoloDraft(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? ''
  } catch {
    return ''
  }
}

export function writeSoloDraft(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value)
    else window.localStorage.removeItem(key)
  } catch {
    // Draft persistence must never block the conversation UI.
  }
}

export function clearSoloDraft(key: string) {
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Draft persistence must never block the conversation UI.
  }
}

/** `message` is stored now. Only that text goes: words written since stay. */
export function dropSentSoloDraft(key: string, message: string) {
  if (readSoloDraft(key).trim() === message) clearSoloDraft(key)
}

/** What the student wrote in this box and the server does not have. A review sentence whose answer
 * was lost may be in the record all the same: then it is not unsent. */
export function unsentSoloDraft(view: Place, box: SoloBox = 'composer'): string {
  const draft = readSoloDraft(soloDraftKey(view.id, view.scenario_index, box))
  const stored = box !== 'composer' && view.messages.some(message =>
    (box === 'final' ? message.final_feedback : message.after_summary) && message.role === 'student' && message.text === draft.trim())
  return stored ? '' : draft
}
