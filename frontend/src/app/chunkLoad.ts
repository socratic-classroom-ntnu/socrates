// 按需載入的頁面（React.lazy）下載失敗時的處理：部署後舊分頁要的 chunk 已經不在、或網路斷了。
// 失敗的 import 會被 React.lazy 快取起來，同一個分頁重新 render 也拿不到，只能整頁重新整理。

const RELOADED_AT = 'socrates.chunkReloadAt'
// 一分鐘內只自動重新整理一次：重新整理後還是載不到（例如離線），就留給 ChunkErrorBoundary 顯示提示，不會無限重整。
const RELOAD_WINDOW_MS = 60_000

/** 整頁重新整理；包成物件方便測試換掉（jsdom 沒有實作 location.reload）。 */
export const fullPage = { reload: () => window.location.reload() }

// Vite 在 vite:preloadError 帶出的錯誤：不同瀏覽器的訊息不一樣，記下來就不必只靠訊息判斷。
const failedLoads = new WeakSet<object>()

const CHUNK_MESSAGE = /dynamically imported module|Importing a module script failed|Failed to load module script|Unable to preload CSS/i

/** 這個錯誤是不是「按需載入的程式碼下載失敗」。 */
export function isChunkLoadError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && failedLoads.has(error)) return true
  if (!(error instanceof Error)) return false
  return error.name === 'ChunkLoadError' || CHUNK_MESSAGE.test(error.message)
}

type PreloadErrorEvent = Event & { payload?: unknown }

/**
 * Vite 的 vite:preloadError：第一次失敗就整頁重新整理一次，拿到新版的 index.html 與 chunk。
 * 不呼叫 preventDefault：錯誤照樣往上丟，重新整理完成前畫面由 ChunkErrorBoundary 接住，不會整頁空白。
 */
export function onPreloadError(event: PreloadErrorEvent, now = Date.now()): void {
  if (typeof event.payload === 'object' && event.payload !== null) failedLoads.add(event.payload)
  try {
    const last = Number(sessionStorage.getItem(RELOADED_AT)) || 0
    if (now - last >= 0 && now - last < RELOAD_WINDOW_MS) return
    sessionStorage.setItem(RELOADED_AT, String(now))
  } catch {
    // 記不住重新整理過沒有就不自動重新整理，免得無限重整；改由提示的按鈕處理。
    return
  }
  fullPage.reload()
}

export function listenForPreloadErrors(target: Window = window): () => void {
  const listener = (event: Event) => onPreloadError(event)
  target.addEventListener('vite:preloadError', listener)
  return () => target.removeEventListener('vite:preloadError', listener)
}
