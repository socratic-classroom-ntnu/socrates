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
  // 標了之後不再重讀，也不會被後來的通知換過去
  otherTab()
  await act(async () => undefined)
  expect(api).toHaveBeenCalledTimes(2)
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
