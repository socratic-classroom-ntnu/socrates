import { useEffect, useState, useSyncExternalStore } from 'react'
import { useIsPhone } from '../../shared/useIsPhone'

const KEY = 'socrates.desktopPet.enabled'
/** 開關、好感度、最高分都跟著帳號：共用電腦換人登入，不會沿用上一個人的。 */
const keyFor = (accountId: string) => `${KEY}:${accountId}`
const CHANGED = 'socrates:desktop-pet-changed'
const FINE_POINTER = '(hover: hover) and (pointer: fine)'

function read(accountId: string): boolean {
  try { return localStorage.getItem(keyFor(accountId)) === 'true' } catch { return false }
}

/** 偏好只存在這台瀏覽器：每台裝置各自決定，不需要後端欄位。 */
export function setPetEnabled(accountId: string, enabled: boolean): void {
  try { localStorage.setItem(keyFor(accountId), String(enabled)) } catch { /* 沒存成功就只在這次分頁有效 */ }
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

export function usePetEnabled(accountId: string): boolean {
  return useSyncExternalStore(subscribe, () => read(accountId), () => false)
}

function finePointer(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(FINE_POINTER).matches
}

/** 只有電腦（寬螢幕、有滑鼠）才有桌寵；手機與平板觸控不顯示，設定也不出現。 */
export function usePetSupported(): boolean {
  const phone = useIsPhone()
  const [fine, setFine] = useState(finePointer)
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(FINE_POINTER)
    const update = () => setFine(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [])
  return !phone && fine
}
