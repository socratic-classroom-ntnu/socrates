import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, setCSRF } from '../../contract/classroomClient'
import { onSessionChangedElsewhere, onSessionLost } from '../../contract/sessionEvents'
import type { components } from '../../contract/classroomTypes'
import { publishDevAccount } from '../dev-console/devConsoleStore'
import { applyLocale, currentLocale } from '../../i18n'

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

  const replaceAccount = useCallback((view: Account) => {
    setCSRF(view.csrf_token, view.id)
    setAccount(view)
    setStatus('ready')
  }, [])

  // spec §4.8：登入後以帳號偏好為準；帳號還沒有偏好時，把登入前已經在用的語言寫進帳號。
  const adopt = useCallback((view: Account) => {
    replaceAccount(view)
    if (view.locale) {
      void applyLocale(view.locale)
      return
    }
    void api('/account/locale', 'PUT', { locale: currentLocale() })
      .then((saved: Account) => replaceAccount(saved))
      .catch(() => undefined)
  }, [replaceAccount])

  const refresh = useCallback(async () => {
    try {
      adopt(await api('/auth/me'))
    } catch {
      setAccount(null)
      setStatus('anonymous')
    }
  }, [adopt])

  const clearSession = useCallback(() => {
    setCSRF('')
    setAccount(null)
    setStatus('anonymous')
  }, [])

  const signOut = useCallback(async () => {
    await api('/auth/logout', 'POST')
    clearSession()
  }, [clearSession])

  useEffect(() => { void refresh() }, [refresh])
  // 訪客過期或 session 失效：重新讀一次帳號，未登入時 RequireAuth 會帶著目前網址導到登入頁
  useEffect(() => onSessionLost(() => { void refresh() }), [refresh])
  // 別的分頁登入、登出或換帳號：登入 cookie 是共用的，這個分頁的 CSRF token 已經對不上，重新讀一次（fb011）
  useEffect(() => onSessionChangedElsewhere(() => { void refresh() }), [refresh])
  useEffect(() => { publishDevAccount(account) }, [account]) // 開發控制台沿用這次 /auth/me，不另外查詢

  const value = useMemo(
    () => ({
      status,
      account,
      refresh,
      signIn: adopt,
      replaceAccount,
      signOut,
      clearSession,
    }),
    [status, account, refresh, adopt, replaceAccount, signOut, clearSession],
  )
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('useAuth must be used inside <AuthProvider>')
  return auth
}
