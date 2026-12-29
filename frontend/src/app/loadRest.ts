// 第一包只有登入頁要的東西。其餘的程式、文字、樣式在這裡一起載，都到了才交給 App 畫。
import { useSyncExternalStore } from 'react'
import { loadRestLocale } from '../i18n'

type Rest = typeof import('./rest')
type State = { module: Rest | null; error: unknown }

export type RestAssets = { js: string[]; css: string; locales: Record<string, { login: string; rest: string }> }

/** build 寫進 index.html 的檔名（vite.config.js 的 bootShell）；開發伺服器和測試沒有。 */
export function restAssets(): RestAssets | null {
  const text = document.getElementById('rest-assets')?.textContent
  return text ? JSON.parse(text) as RestAssets : null
}

// 完整的樣式表（順序和只有一包時一樣）。呼叫當下就掛上去，之後按需載入頁面的 CSS 才會排在它後面
function addFullStylesheet(): Promise<void> {
  const href = restAssets()?.css
  if (!href) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const link = document.createElement('link')
    link.rel = 'stylesheet'
    link.href = href
    link.onload = () => resolve()
    link.onerror = () => {
      link.remove()
      reject(Object.assign(new Error('Unable to preload CSS ' + href), { name: 'ChunkLoadError' }))
    }
    document.head.append(link)
  })
}

let state: State = { module: null, error: null }
let pending: Promise<void> | null = null
const listeners = new Set<() => void>()
function set(next: State) {
  state = next
  listeners.forEach(listener => listener())
}

export function loadRest(): Promise<void> {
  // 重試時先清掉上次的錯誤，畫面回到載入中
  if (!pending && state.error) set({ module: null, error: null })
  pending ??= Promise.all([addFullStylesheet(), import('./rest'), loadRestLocale()]).then(
    ([, module]) => set({ module, error: null }),
    (error: unknown) => {
      pending = null
      set({ module: null, error })
      throw error
    },
  )
  return pending
}

export function useRest(): State {
  return useSyncExternalStore(listener => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, () => state)
}
