// 任何請求收到這兩個代碼，代表這個分頁的身分已經不在了（訪客過期、session 失效）。
// API client 在這裡通知，AuthContext 重新讀 /auth/me；變成未登入後由 RequireAuth 帶著目前網址導到登入頁。
export const SESSION_LOST_CODES = new Set(['GUEST_EXPIRED', 'LOGIN_REQUIRED'])

const listeners = new Set<() => void>()

export function onSessionLost(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** /auth/me itself answers LOGIN_REQUIRED when signed out; that is how the re-read ends, not a new loss. */
export function reportSessionLost(code: unknown, path: string): void {
  if (typeof code !== 'string' || !SESSION_LOST_CODES.has(code)) return
  if (/\/auth\/me(\?|$)/.test(path)) return
  listeners.forEach(listener => listener())
}

// 登入 cookie 整個瀏覽器共用，CSRF token 卻只在各分頁的記憶體裡：一個分頁登入、登出或換帳號，
// 其他分頁要重新讀 /auth/me，不然手上的 token 已經對不上（fb011）。這裡只負責通知，不帶任何帳號資料。
const SESSION_CHANNEL = 'socrates-session'
const SESSION_STORAGE_KEY = 'socrates-session-changed'
const changeListeners = new Set<() => void>()
let channel: BroadcastChannel | null = null
let wired = false

function notifyChange() {
  changeListeners.forEach(listener => listener())
}

function onStorage(event: StorageEvent) {
  if (event.key === SESSION_STORAGE_KEY && event.newValue) notifyChange()
}

function wire() {
  if (wired || typeof window === 'undefined') return
  wired = true
  if (typeof BroadcastChannel === 'function') {
    channel = new BroadcastChannel(SESSION_CHANNEL)
    channel.onmessage = notifyChange
  } else {
    window.addEventListener('storage', onStorage)
  }
}

/** 這個分頁的登入身分變了（登入、登出、換帳號）：叫其他分頁重新讀登入狀態。自己的分頁不會收到。 */
export function announceSessionChange(): void {
  wire()
  try {
    if (channel) channel.postMessage('changed')
    // storage 事件只有值真的改變時才發，所以每次寫不同的值
    else localStorage.setItem(SESSION_STORAGE_KEY, `${Date.now()}:${Math.random()}`)
  } catch {
    // 私密視窗或封鎖網站資料時寫不進去：其他分頁送出時仍會靠 CSRF 重抓發現身分變了
  }
}

/** 其他分頁的登入身分變了。 */
export function onSessionChangedElsewhere(listener: () => void): () => void {
  wire()
  changeListeners.add(listener)
  return () => { changeListeners.delete(listener) }
}

// 這個分頁發現登入身分在別處被換掉了（別的分頁登入、登出或換帳號）。分頁不會在背景改用新身分：
// 畫面上打到一半的東西是原本那個人的，換過去就會用別人的名義存檔。標記之後所有寫入都在送出前擋下，
// 頁面顯示「請重新整理」的提示。重新整理會清掉標記；別的分頁又換回原本那個人時（例如登出後用同一個帳號
// 登入），AuthContext 重讀確認是同一個人，也會清掉標記，打到一半的內容就不必靠重新整理才能送出。
let switched = false
const switchListeners = new Set<() => void>()

export function markSessionSwitched(): void {
  if (switched) return
  switched = true
  switchListeners.forEach(listener => listener())
}

/** 讀回來的又是這個分頁原本的身分：解除凍結，寫入照常送出、頁首提示收起來。 */
export function clearSessionSwitched(): void {
  if (!switched) return
  switched = false
  switchListeners.forEach(listener => listener())
}

export function isSessionSwitched(): boolean {
  return switched
}

export function onSessionSwitched(listener: () => void): () => void {
  switchListeners.add(listener)
  return () => { switchListeners.delete(listener) }
}

/** 只給測試用：在同一個測試檔裡把分頁還原成沒被切換過。 */
export function resetSessionSwitched(): void {
  switched = false
}
