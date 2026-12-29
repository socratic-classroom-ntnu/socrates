import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { api, setCSRF } from '../../contract/classroomClient'
import { clearSessionSwitched, isSessionSwitched, markSessionSwitched, onSessionChangedElsewhere, onSessionLost } from '../../contract/sessionEvents'
import type { components } from '../../contract/classroomTypes'
import { publishDevAccount } from '../dev-console/devConsoleStore'
import { applyLocale, currentLocale } from '../../i18n'
import { AccountLocaleContext } from '../../shared/useLocalizedResource'

export type Account = components['schemas']['AccountView']
type Status = 'loading' | 'anonymous' | 'ready'

type Auth = {
  status: Status
  account: Account | null
  refresh(): Promise<void>
  signIn(view: Account): void
  replaceAccount(view: Account): void
  signOut(): Promise<void>
  clearSession(): void
}

const AuthContext = createContext<Auth | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [account, setAccount] = useState<Account | null>(null)
  // 這個分頁目前是誰：null＝還沒讀過，''＝未登入
  const known = useRef<string | null>(null)

  const apply = useCallback((view: Account) => {
    known.current = view.id
    setCSRF(view.csrf_token, view.id)
    setAccount(view)
    setStatus('ready')
  }, [])

  // 每次重讀的編號：別的分頁登出又登入會連發好幾次通知，較早發出、較晚回來的結果不能蓋掉較新的
  const latestRead = useRef(0)
  // 這個分頁的第幾個登入狀態：登入、登出、session 結束或換新就加一，之前送出的請求回來時作廢
  const session = useRef(0)
  const [epoch, setEpoch] = useState(0)
  const newSession = useCallback(() => {
    latestRead.current++
    setEpoch(++session.current)
  }, [])

  // 給存檔之類的回應用：拿到它之後登入狀態變過，或回應不是目前這個帳號的，就丟掉
  const replaceAccount = useMemo(() => (view: Account) => {
    if (epoch === session.current && view.id === known.current) apply(view)
  }, [epoch, apply])

  // spec §4.8：登入後以帳號偏好為準；帳號還沒有偏好時，把登入前已經在用的語言寫進帳號。
  const adopt = useCallback((view: Account) => {
    apply(view)
    if (view.locale) {
      // 語言檔下載失敗就維持原本的語言（chunkLoad.ts 會重新整理一次）
      void applyLocale(view.locale).catch(() => undefined)
      return
    }
    const asked = session.current
    void api('/account/locale', 'PUT', { locale: currentLocale() })
      .then((saved: Account) => { if (asked === session.current && saved.id === known.current) apply(saved) })
      .catch(() => undefined)
  }, [apply])

  /**
   * 重新讀 /auth/me。讀回來的身分和這個分頁原本的不同（A→B、登入→登出、登出→登入），就**不**在背景換過去：
   * account 與 CSRF token 都留著原本的，把分頁標成「身分已切換」，寫入全部擋下、頁面提示重新整理（fb011）。
   * 標記之後仍然照常重讀：讀回來又是原本那個人（例如別的分頁登出後用同一個帳號登入），就換上新 token、解除標記；
   * 不是原本那個人就維持標記，什麼都不換。
   */
  const read = useCallback(async (reason: 'check' | 'lost' | 'elsewhere') => {
    const mine = ++latestRead.current
    let next: Account | null
    try {
      next = await api('/auth/me')
    } catch (failure) {
      if (mine !== latestRead.current) return
      // 網路斷了、伺服器錯誤：已經知道是誰時不據此改變身分，只有第一次讀取才當成未登入
      if (known.current !== null && (failure as { status?: unknown } | null)?.status !== 401) return
      next = null
    }
    if (mine !== latestRead.current) return
    const before = known.current
    const after = next?.id ?? ''
    if (isSessionSwitched()) {
      if (before === null || after !== before) return
      clearSessionSwitched()
      newSession()
      if (next) adopt(next)
      return
    }
    // 別的分頁通知的：任何變化都算切換。這個分頁自己要求重讀的（refresh()、session 失效）：只有換成另一個人算切換；
    // 變成未登入（訪客過期、登入過期）照舊導到登入頁，未登入變成已登入（訪客加入遇到 ALREADY_SIGNED_IN）照舊沿用
    const switchedAway = reason === 'elsewhere' || (before !== '' && next !== null)
    if (before !== null && after !== before && switchedAway) {
      markSessionSwitched()
      return
    }
    if (next) {
      adopt(next)
      return
    }
    newSession()
    known.current = ''
    setAccount(null)
    setStatus('anonymous')
  }, [adopt, newSession])

  const refresh = useCallback(() => read('check'), [read])

  const signIn = useCallback((view: Account) => {
    newSession()
    adopt(view)
  }, [adopt, newSession])

  const clearSession = useCallback(() => {
    newSession()
    known.current = ''
    setCSRF('')
    setAccount(null)
    setStatus('anonymous')
  }, [newSession])

  const signOut = useCallback(async () => {
    await api('/auth/logout', 'POST')
    clearSession()
  }, [clearSession])

  useEffect(() => { void refresh() }, [refresh])
  // 訪客過期或 session 失效：重新讀一次帳號，未登入時 RequireAuth 會帶著目前網址導到登入頁
  useEffect(() => onSessionLost(() => { void read('lost') }), [read])
  // 別的分頁登入、登出或換帳號：登入 cookie 是共用的，重新讀一次。同一個人就換上新 token，換了人就標成身分已切換
  useEffect(() => onSessionChangedElsewhere(() => { void read('elsewhere') }), [read])
  useEffect(() => { publishDevAccount(account) }, [account]) // 開發控制台沿用這次 /auth/me，不另外查詢

  const value = useMemo(
    () => ({
      status,
      account,
      refresh,
      signIn,
      replaceAccount,
      signOut,
      clearSession,
    }),
    [status, account, refresh, signIn, replaceAccount, signOut, clearSession],
  )
  return <AuthContext.Provider value={value}>
    <AccountLocaleContext.Provider value={account?.locale ?? null}>{children}</AccountLocaleContext.Provider>
  </AuthContext.Provider>
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('useAuth must be used inside <AuthProvider>')
  return auth
}
