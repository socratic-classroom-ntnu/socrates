import { useSyncExternalStore } from 'react'

const KEY = 'socrates.desktopPet.affection'
const keyFor = (accountId: string) => `${KEY}:${accountId}`
const CHANGED = 'socrates:desktop-pet-affection-changed'

export const AFFECTION_MIN = 1
export const AFFECTION_MAX = 10
/** 每做一個動作，有這個機率好感度 +1。 */
export const GAIN_CHANCE = 0.5

function read(accountId: string): number {
  try {
    const stored = Number.parseInt(localStorage.getItem(keyFor(accountId)) ?? '', 10)
    if (Number.isNaN(stored)) return AFFECTION_MIN
    return Math.min(AFFECTION_MAX, Math.max(AFFECTION_MIN, stored))
  } catch { return AFFECTION_MIN }
}

function write(accountId: string, value: number): void {
  try { localStorage.setItem(keyFor(accountId), String(value)) } catch { /* 沒存成功就只在這次分頁有效 */ }
  window.dispatchEvent(new Event(CHANGED))
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange)
  window.addEventListener('storage', onChange)
  return () => {
    window.removeEventListener(CHANGED, onChange)
    window.removeEventListener('storage', onChange)
  }
}

export function useAffection(accountId: string): number {
  return useSyncExternalStore(subscribe, () => read(accountId), () => AFFECTION_MIN)
}

/** 擲一次：沒滿且擲中就 +1 並回傳 true。`random` 讓測試可以指定結果。 */
export function rollAffection(accountId: string, random: () => number = Math.random): boolean {
  const current = read(accountId)
  if (current >= AFFECTION_MAX || random() >= GAIN_CHANCE) return false
  write(accountId, current + 1)
  return true
}
