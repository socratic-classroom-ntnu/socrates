import type { SoloAttemptView } from './soloView'

type Place = Pick<SoloAttemptView, 'id' | 'scenario_index' | 'messages'>

export function soloDraftKey(attemptId: string, scenarioIndex: number) {
  return `solo:draft:${attemptId}:scenario:${scenarioIndex}:composer`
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
  writeSoloDraft(key, '')
}

/** The last message sent in this attempt, kept until the page has seen it stored: the page may be
 * left, reloaded or cut off before the answer comes. */
type Sent = { id: string; scenario_index: number; text: string; stored: number }

const sentKey = (attemptId: string) => `solo:draft:${attemptId}:sent`

/** How many times the student has this message stored in the current scenario. */
function stored(view: Place, text: string): number {
  return view.messages.filter(message => message.role === 'student' && message.scenario_index === view.scenario_index && message.text === text).length
}

function lastSent(view: Place): Sent | null {
  try {
    const sent = JSON.parse(window.localStorage.getItem(sentKey(view.id)) ?? 'null') as Sent | null
    return sent?.scenario_index === view.scenario_index ? sent : null
  } catch {
    return null
  }
}

/** Call right before sending `text`: the id to send it under. The same id when this message was
 * sent before and is not known to have arrived, so that the server keeps it once; a new one when it
 * did arrive and the student says the same words again (「對」 twice). */
export function soloSendId(view: Place, text: string): string {
  const last = lastSent(view)
  if (last && last.text === text && stored(view, text) <= last.stored) return last.id
  const sent: Sent = { id: crypto.randomUUID(), scenario_index: view.scenario_index, text, stored: stored(view, text) }
  try {
    window.localStorage.setItem(sentKey(view.id), JSON.stringify(sent))
  } catch {
    // Draft persistence must never block the conversation UI.
  }
  return sent.id
}

/** The message sent last, once `view` shows it stored. */
export function soloArrived(view: Place): string | null {
  const last = lastSent(view)
  return last && stored(view, last.text) > last.stored ? last.text : null
}

/** Seen as stored: the same words written from now on are a new message. */
export function forgetSoloSent(view: Place) {
  try {
    window.localStorage.removeItem(sentKey(view.id))
  } catch {
    // Draft persistence must never block the conversation UI.
  }
}

/** What the student wrote here and the server does not have. */
export function unsentSoloDraft(view: Place): string {
  const draft = readSoloDraft(soloDraftKey(view.id, view.scenario_index))
  return draft && draft.trim() === soloArrived(view) ? '' : draft
}
