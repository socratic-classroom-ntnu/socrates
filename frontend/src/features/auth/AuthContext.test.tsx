import { act, render, screen, waitFor } from '@testing-library/react'
import { ApiError, api, setCSRF } from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { isSessionSwitched, reportSessionLost, resetSessionSwitched } from '../../contract/sessionEvents'
import { AuthProvider, useAuth } from './AuthContext'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const base = { id: 'u-1', username: 'Fizzy', verified: true, csrf_token: 'csrf-1' }
let auth: ReturnType<typeof useAuth>

function Probe() {
  auth = useAuth()
  return <p data-testid="probe" data-account={auth.account?.id ?? ''}>{auth.status}:{auth.account?.locale ?? 'none'}</p>
}

beforeEach(() => {
  jest.mocked(api).mockReset()
  jest.mocked(setCSRF).mockClear()
  resetSessionSwitched()
})

test('an account preference wins over the browser language and sets the csrf token', async () => {
  jest.mocked(api).mockResolvedValue({ ...base, locale: 'es' })
  render(<AuthProvider><Probe /></AuthProvider>)
  await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('ready:es'))
  expect(setCSRF).toHaveBeenCalledWith('csrf-1', 'u-1')
  expect(document.documentElement.lang).toBe('es')
})

// 新帳號還沒有偏好：把登入前已經在用的語言寫進帳號，並用回應更新 context，避免之後 refresh 又變回 null
test('a first sign-in stores the current language on the account', async () => {
  await applyLocale('en')
  jest.mocked(api).mockImplementation(async (url: string, method?: string) => {
    if (url === '/auth/me') return { ...base, locale: null }
    if (url === '/account/locale' && method === 'PUT') return { ...base, locale: 'en' }
    throw new Error('unexpected ' + url)
  })
  render(<AuthProvider><Probe /></AuthProvider>)
  await waitFor(() => expect(api).toHaveBeenCalledWith('/account/locale', 'PUT', { locale: 'en' }))
  await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('ready:en'))
})

test('signing out returns to anonymous', async () => {
  jest.mocked(api).mockResolvedValue({ ...base, locale: 'zh-Hant' })
  render(<AuthProvider><Probe /></AuthProvider>)
  await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('ready:zh-Hant'))
  await act(async () => { await auth.signOut() })
  expect(api).toHaveBeenCalledWith('/auth/logout', 'POST')
  expect(screen.getByTestId('probe')).toHaveTextContent('anonymous:none')
})

// fb011：登入 cookie 是整個瀏覽器共用的。別的分頁登入、登出或換帳號時，這個分頁重新讀登入狀態：
// 同一個人就換上新 token；換了人就不在背景換過去（畫面上打到一半的東西是原本那個人的），標成身分已切換
const otherTab = () => act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'socrates-session-changed', newValue: String(Math.random()) })) })
const probe = () => screen.getByTestId('probe')

async function signedInAs(view: Record<string, unknown> | null) {
  if (view) jest.mocked(api).mockResolvedValueOnce(view)
  else jest.mocked(api).mockRejectedValueOnce(new ApiError(401, 'LOGIN_REQUIRED'))
  render(<AuthProvider><Probe /></AuthProvider>)
  await waitFor(() => expect(probe()).toHaveTextContent(view ? 'ready' : 'anonymous'))
  jest.mocked(setCSRF).mockClear()
}

test('the same account signing in again in another tab only swaps in the new token', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockResolvedValueOnce({ ...base, csrf_token: 'csrf-new', locale: 'zh-Hant' })
  otherTab()
  await waitFor(() => expect(setCSRF).toHaveBeenCalledWith('csrf-new', 'u-1'))
  expect(api).toHaveBeenLastCalledWith('/auth/me')
  expect(probe()).toHaveAttribute('data-account', 'u-1')
  expect(isSessionSwitched()).toBe(false)
  // 不相干的 storage 變動不觸發
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: '1' })) })
  expect(api).toHaveBeenCalledTimes(2)
})

test('another account signing in elsewhere does not take over this tab', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockResolvedValueOnce({ ...base, id: 'u-2', csrf_token: 'csrf-2', locale: 'en' })
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  expect(probe()).toHaveAttribute('data-account', 'u-1')
  expect(probe()).toHaveTextContent('ready:zh-Hant')
  expect(setCSRF).not.toHaveBeenCalled()
  // 標了之後仍會重讀，但還是 B 就維持標記，不會被換過去
  jest.mocked(api).mockResolvedValueOnce({ ...base, id: 'u-2', csrf_token: 'csrf-2b', locale: 'en' })
  otherTab()
  await waitFor(() => expect(api).toHaveBeenCalledTimes(3))
  await act(async () => undefined)
  expect(isSessionSwitched()).toBe(true)
  expect(probe()).toHaveAttribute('data-account', 'u-1')
  expect(setCSRF).not.toHaveBeenCalled()
})

// 複審：B 分頁登出、再用同一個 A 登入。A 分頁被標記後仍要收通知，讀回 A 就換上新 token 並解除標記，
// 不必重新整理（總結修訂草稿只在 React state，一重整就沒了）
test('signing out and back in as the same account elsewhere unfreezes this tab with the new token', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockRejectedValueOnce(new ApiError(401, 'LOGIN_REQUIRED'))
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  expect(setCSRF).not.toHaveBeenCalled()

  jest.mocked(api).mockResolvedValueOnce({ ...base, csrf_token: 'csrf-again', locale: 'zh-Hant' })
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(false))
  expect(setCSRF).toHaveBeenCalledWith('csrf-again', 'u-1')
  expect(probe()).toHaveAttribute('data-account', 'u-1')
  expect(probe()).toHaveTextContent('ready:zh-Hant')
})

test('a tab switched to someone else stays frozen until its own account comes back', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockResolvedValueOnce({ ...base, id: 'u-2', csrf_token: 'csrf-2', locale: 'en' })
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  // B 登出：仍不是 A
  jest.mocked(api).mockRejectedValueOnce(new ApiError(401, 'LOGIN_REQUIRED'))
  otherTab()
  await waitFor(() => expect(api).toHaveBeenCalledTimes(3))
  await act(async () => undefined)
  expect(isSessionSwitched()).toBe(true)
  expect(probe()).toHaveTextContent('ready:zh-Hant')
  // 讀不到（網路錯誤）也不解除
  jest.mocked(api).mockRejectedValueOnce(new ApiError(0, 'Network Error'))
  otherTab()
  await waitFor(() => expect(api).toHaveBeenCalledTimes(4))
  await act(async () => undefined)
  expect(isSessionSwitched()).toBe(true)
  expect(setCSRF).not.toHaveBeenCalled()
  // A 回來了
  jest.mocked(api).mockResolvedValueOnce({ ...base, csrf_token: 'csrf-a2', locale: 'zh-Hant' })
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(false))
  expect(setCSRF).toHaveBeenCalledWith('csrf-a2', 'u-1')
})

test('a signed-out tab is unfrozen when the browser is signed out again', async () => {
  await signedInAs(null)
  jest.mocked(api).mockResolvedValueOnce({ ...base, id: 'u-2', csrf_token: 'csrf-2', locale: 'en' })
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  jest.mocked(api).mockRejectedValueOnce(new ApiError(401, 'LOGIN_REQUIRED'))
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(false))
  expect(probe()).toHaveTextContent('anonymous:none')
  expect(setCSRF).not.toHaveBeenCalled()
})

// 別的分頁登出又馬上登入：兩次重讀的結果可能倒著回來，較早那次（已登出）不能蓋掉較新那次（同一個 A）
test('an older sign-in read that answers late does not override a newer one', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  let answerFirst: (failure: unknown) => void = () => undefined
  jest.mocked(api).mockImplementationOnce(() => new Promise((_, reject) => { answerFirst = reject }))
  otherTab()
  jest.mocked(api).mockResolvedValueOnce({ ...base, csrf_token: 'csrf-latest', locale: 'zh-Hant' })
  otherTab()
  await waitFor(() => expect(setCSRF).toHaveBeenCalledWith('csrf-latest', 'u-1'))
  await act(async () => { answerFirst(new ApiError(401, 'LOGIN_REQUIRED')) })
  await act(async () => undefined)
  expect(isSessionSwitched()).toBe(false)
  expect(probe()).toHaveAttribute('data-account', 'u-1')
})

test('signing out elsewhere marks this tab instead of dropping it to signed out', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockRejectedValueOnce(new ApiError(401, 'LOGIN_REQUIRED'))
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  expect(probe()).toHaveTextContent('ready:zh-Hant')
  expect(setCSRF).not.toHaveBeenCalled()
})

test('signing in elsewhere marks a signed-out tab instead of signing it in', async () => {
  await signedInAs(null)
  jest.mocked(api).mockResolvedValueOnce({ ...base, id: 'u-2', csrf_token: 'csrf-2', locale: 'en' })
  otherTab()
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  expect(probe()).toHaveTextContent('anonymous:none')
  expect(setCSRF).not.toHaveBeenCalled()
})

test('a sign-in read that fails for network reasons changes nothing', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockRejectedValueOnce(new ApiError(0, 'Network Error'))
  otherTab()
  await act(async () => undefined)
  expect(probe()).toHaveTextContent('ready:zh-Hant')
  expect(isSessionSwitched()).toBe(false)
})

// 這個分頁自己的請求被告知 session 失效（登入過期、訪客過期）：照舊變成未登入，交給 RequireAuth 導到登入頁
test('a session this tab is told has ended still drops to signed out', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockRejectedValueOnce(new ApiError(401, 'LOGIN_REQUIRED'))
  act(() => { reportSessionLost('LOGIN_REQUIRED', '/api/v2/courses') })
  await waitFor(() => expect(probe()).toHaveTextContent('anonymous:none'))
  expect(isSessionSwitched()).toBe(false)
})

test('a session this tab is told has ended but now belongs to someone else is marked, not adopted', async () => {
  await signedInAs({ ...base, locale: 'zh-Hant' })
  jest.mocked(api).mockResolvedValueOnce({ ...base, id: 'u-2', csrf_token: 'csrf-2', locale: 'en' })
  act(() => { reportSessionLost('GUEST_EXPIRED', '/api/v2/courses') })
  await waitFor(() => expect(isSessionSwitched()).toBe(true))
  expect(probe()).toHaveAttribute('data-account', 'u-1')
})

test('a 401 for the read sent before signing in does not sign the reader out again', async () => {
  let refuse: (error: unknown) => void = () => undefined
  jest.mocked(api).mockImplementation(() => new Promise((_, reject) => { refuse = reject }))
  render(<AuthProvider><Probe /></AuthProvider>)
  act(() => { auth.signIn({ ...base, locale: 'zh-Hant' } as never) })
  await act(async () => { refuse(new ApiError(401, 'LOGIN_REQUIRED')) })
  expect(screen.getByTestId('probe')).toHaveTextContent('ready:zh-Hant')
  // a session that really ended is still noticed
  await act(async () => { reportSessionLost('LOGIN_REQUIRED', '/courses') })
  await act(async () => { refuse(new ApiError(401, 'LOGIN_REQUIRED')) })
  expect(screen.getByTestId('probe')).toHaveTextContent('anonymous')
})
