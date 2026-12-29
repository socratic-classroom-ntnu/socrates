/**
 * What useResource({ keep: true }) read last, so that a page opened again shows it at once while
 * it reads anew. In memory only (a reload of the tab empties it) and emptied by anything that could
 * make it someone else's or out of date: every write (sign in and out, guest upgrade, language,
 * delete, publish…), a 401, another account in this tab, and session news from other tabs.
 */
import { isSessionSwitched, onSessionChangedElsewhere, onSessionLost, onSessionSwitched } from './sessionEvents'

export const RESOURCE_CACHE_LIMIT = 50

type Entry = { data: unknown; freshUntil: number }
const entries = new Map<string, Entry>()
let generation = 0
let owner = 0
/** Reads sent ahead of their page that have not answered yet. */
const pending = new Map<string, Promise<unknown>>()

export function trackResource<T>(path: string, request: Promise<T>): Promise<T> {
  pending.set(path, request)
  const done = () => { if (pending.get(path) === request) pending.delete(path) }
  request.then(done, done)
  return request
}

/** The request already on its way for `path`; none after a clear, or once the cookie may be someone else's. */
export function pendingResource<T>(path: string): Promise<T> | undefined {
  return isSessionSwitched() ? undefined : pending.get(path) as Promise<T> | undefined
}

export function clearResourceCache(): void {
  generation += 1
  entries.clear()
  pending.clear()
}

/** A clear for the paths `match` picks; the others stay. Reads on the way are asked again, as after a clear. */
export function dropResources(match: (path: string) => boolean): void {
  generation += 1
  for (const map of [entries, pending]) {
    for (const path of map.keys()) if (match(path)) map.delete(path)
  }
}

/** Another account, or none, may hold the cookie now: everything goes. */
export function clearForNewAccount(): void {
  owner += 1
  clearResourceCache()
}

/** Changes only with the account, not on writes: for keeping what a write answered. */
export function resourceOwner(): number {
  return owner
}

/** Changes on every clear: an answer asked for before it must not be kept. */
export function resourceGeneration(): number {
  return generation
}

/** `undefined` when nothing is kept, and always while the tab's cookie may be someone else's. */
export function peekResource<T>(path: string): T | undefined {
  return isSessionSwitched() ? undefined : entries.get(path)?.data as T | undefined
}

export function keepResource(path: string, data: unknown, askedIn: number): void {
  if (askedIn !== generation || isSessionSwitched()) return
  entries.delete(path)
  entries.set(path, { data, freshUntil: 0 })
  if (entries.size > RESOURCE_CACHE_LIMIT) entries.delete(entries.keys().next().value as string)
}

export function dropResource(path: string): void {
  entries.delete(path)
}

const HAND_OFF_MS = 2_000

/** `path` has just been read for a page about to show it: opened within `forMs`, that one does not read it again. */
export function handOffResource(path: string, forMs = HAND_OFF_MS): void {
  const entry = entries.get(path)
  if (entry) entry.freshUntil = Date.now() + forMs
}

export function isHandedOff(path: string): boolean {
  const entry = entries.get(path)
  return entry !== undefined && Date.now() < entry.freshUntil
}

/** Once: the next open reads it again. */
export function takeHandOff(path: string): boolean {
  const handed = isHandedOff(path)
  if (handed) entries.get(path)!.freshUntil = 0
  return handed
}

onSessionLost(clearForNewAccount)
onSessionChangedElsewhere(clearForNewAccount)
onSessionSwitched(clearForNewAccount)
