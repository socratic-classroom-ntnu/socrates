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
  writeSoloDraft(key, '')
}

/** `message` is stored now. Only that text goes: words written since stay. */
export function dropSentSoloDraft(key: string, message: string) {
  if (readSoloDraft(key).trim() === message) clearSoloDraft(key)
}

/** The last message sent in this attempt, kept until the page has seen it stored: the page may be
 * left, reloaded or cut off before the answer comes. */
type Sent = { id: string; scenario_index: number; text: string; stored: number }

// Where the browser keeps nothing, for as long as the page is open.
const unsaved = new Map<string, Sent>()

const sentKey = (attemptId: string) => `solo:draft:${attemptId}:sent`

/** How many times the student has this message stored in the current scenario. */
function stored(view: Place, text: string): number {
  return view.messages.filter(message => message.role === 'student' && message.scenario_index === view.scenario_index && message.text === text).length
}

function lastSent(view: Place): Sent | null {
  let sent = unsaved.get(view.id) ?? null
  try {
    sent ??= JSON.parse(window.localStorage.getItem(sentKey(view.id)) ?? 'null') as Sent | null
  } catch {
    // Unreadable: as if nothing had been sent.
  }
  return sent?.scenario_index === view.scenario_index ? sent : null
}

/** 32 random characters or a UUID (the server takes up to 64). crypto.randomUUID is only there on
 * https and localhost; a school may open the site over plain http by its LAN address. */
function newSendId(): string {
  const source = globalThis.crypto as Partial<Crypto> | undefined
  try {
    if (source?.randomUUID) return source.randomUUID()
    if (source?.getRandomValues) return Array.from(source.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
  } catch {
    // Below: it only has to differ from the other messages of this attempt.
  }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
}

/** Call right before sending `text`: the id to send it under. The same id when this message was
 * sent before and is not known to have arrived, so that the server keeps it once; a new one when it
 * did arrive and the student says the same words again (「對」 twice). */
export function soloSendId(view: Place, text: string): string {
  const last = lastSent(view)
  if (last && last.text === text && stored(view, text) <= last.stored) return last.id
  const sent: Sent = { id: newSendId(), scenario_index: view.scenario_index, text, stored: stored(view, text) }
  try {
    window.localStorage.setItem(sentKey(view.id), JSON.stringify(sent))
    unsaved.delete(view.id)
  } catch {
    // Sent all the same; sent again from this page, it still goes under this id.
    unsaved.set(view.id, sent)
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
  unsaved.delete(view.id)
  try {
    window.localStorage.removeItem(sentKey(view.id))
  } catch {
    // Draft persistence must never block the conversation UI.
  }
}

/** What the student wrote in this box and the server does not have. A review sentence with no note
 * of having been sent counts as arrived when the record has it: it must not be sent a second time.
 * The same words said again on purpose do have that note, and stay until they arrive. */
export function unsentSoloDraft(view: Place, box: SoloBox = 'composer'): string {
  const draft = readSoloDraft(soloDraftKey(view.id, view.scenario_index, box))
  const sentence = draft.trim()
  if (sentence && lastSent(view)?.text === sentence) return soloArrived(view) === sentence ? '' : draft
  const recorded = box !== 'composer' && view.messages.some(message =>
    (box === 'final' ? message.final_feedback : message.after_summary) && message.role === 'student' && message.text === sentence)
  return recorded ? '' : draft
}
