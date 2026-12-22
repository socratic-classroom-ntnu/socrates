import { useEffect, useState, useSyncExternalStore } from 'react'
import { useIsPhone } from '../../shared/useIsPhone'

const KEY = 'socrates.desktopPet.enabled'
const CHANGED = 'socrates:desktop-pet-changed'
const FINE_POINTER = '(hover: hover) and (pointer: fine)'

function read(): boolean {
  try { return localStorage.getItem(KEY) === 'true' } catch { return false }
}

/** 偏好只存在這台瀏覽器：每台裝置各自決定，不需要後端欄位。 */
export function setPetEnabled(enabled: boolean): void {
  try { localStorage.setItem(KEY, String(enabled)) } catch { /* 沒存成功就只在這次分頁有效 */ }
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

export function usePetEnabled(): boolean {
  return useSyncExternalStore(subscribe, read, () => false)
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
