import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import { ApiError, api } from '../../contract/classroomClient'
import { AuthProvider } from './AuthContext'
import { AppRoutes } from '../../app/routes'
import { applyLocale } from '../../i18n'
import { readableText } from './testText'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('../classroom-stage/Arena', () => ({ Arena: () => null }))
jest.mock('../group-dialogue/GroupClassroom', () => ({ GroupClassroomGate: () => null }))
jest.mock('../ai-settings/ProviderSettings', () => ({ ProviderSettings: () => null }))

const pending = { id: 'u-1', username: 'Fizzy', email: 'mi@gmail.com', email_masked: 'mi•••@gmail.com', verified: false, csrf_token: 'csrf', locale: 'zh-Hant' }
const status = { verified: false, email_masked: 'mi•••@gmail.com', delivery: {} }

function openApp(url: string) {
  window.history.replaceState({}, '', url)
  render(<BrowserRouter><AuthProvider><AppRoutes /></AuthProvider></BrowserRouter>)
}
const here = () => window.location.pathname + window.location.search

beforeEach(() => jest.mocked(api).mockReset())

test('verifies token then continues to next', async () => {
  let verified = false
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') return { ...pending, verified }
    if (url === '/auth/verify') { verified = true; return { status: 'VERIFIED' } }
    return []
  })
  openApp('/verify?token=t-1&next=' + encodeURIComponent('/teacher/home?view=bank'))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/auth/verify', 'POST', { token: 't-1' }))
  await waitFor(() => expect(here()).toBe('/teach/bank/mine'))
})

test('an anonymous visitor with a valid token is sent to log in', async () => {
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') throw new ApiError(401, 'LOGIN_REQUIRED')
    if (url === '/auth/verify') return { status: 'VERIFIED' }
    return []
  })
  openApp('/verify?token=t-1')
  await waitFor(() => expect(window.location.pathname).toBe('/login'))
})

test('an expired token explains itself in the current language', async () => {
  await applyLocale('es')
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') throw new ApiError(401, 'LOGIN_REQUIRED')
    if (url === '/auth/verify') throw new ApiError(400, 'AUTH_TOKEN_INVALID')
    return []
  })
  openApp('/verify?token=old')
  expect(await screen.findByText('Este enlace de verificación ya no es válido. Pide uno nuevo.')).toBeInTheDocument()
  expect(readableText(screen.getByRole('main'))).not.toMatch(/[\u3400-\u9fff]/)
})

test('the waiting card shows the masked email and resends with a cooldown', async () => {
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') return pending
    if (url === '/auth/verification-status') return status
    if (url === '/auth/verification-email') return { status: 'QUEUED' }
    return []
  })
  openApp('/verify')
  expect(await screen.findByText(/mi•••@gmail\.com/)).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重新寄送驗證信' })) })
  expect(api).toHaveBeenCalledWith('/auth/verification-email', 'POST', { email: 'mi@gmail.com' })
  expect(screen.getByRole('button', { name: /秒後可再次寄送/ })).toBeDisabled()
})

// 訪客沒有 Email 可驗證：開著舊的 /verify 網址（書籤、網址列自動完成、沒關的分頁）不能看到「寄到 。」的空白驗證頁
test('a guest has no email to verify, so the page sends it on instead of waiting', async () => {
  const guest = { id: 'g-1', username: '安靜的燕子-9457630c', display_name: '安靜的燕子', kind: 'guest', email: '', email_masked: '', verified: false, csrf_token: 'csrf', locale: 'zh-Hant' }
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') return guest
    return []
  })
  openApp('/verify?next=' + encodeURIComponent('/my-dialogues'))
  await waitFor(() => expect(here()).toBe('/my-dialogues'))
  expect(api).not.toHaveBeenCalledWith('/auth/verification-status')
  expect(screen.queryByRole('button', { name: '重新寄送驗證信' })).not.toBeInTheDocument()
})

// 後端的節流訊息是中文句子；新頁只看狀態碼，顯示自己的翻譯
test('resend respects cooldown error code', async () => {
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') return pending
    if (url === '/auth/verification-status') return status
    if (url === '/auth/verification-email') throw new ApiError(429, '稍候即可再次送出。')
    return []
  })
  openApp('/verify')
  const button = await screen.findByRole('button', { name: '重新寄送驗證信' })
  await act(async () => { fireEvent.click(button) })
  expect(screen.getByRole('status')).toHaveTextContent('操作太頻繁，請稍候再試。')
  expect(screen.queryByText('稍候即可再次送出。')).toBeNull()
})

test('checking again while still unverified says so', async () => {
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') return pending
    if (url === '/auth/verification-status') return status
    return []
  })
  openApp('/verify')
  const button = await screen.findByRole('button', { name: '我已經驗證了' })
  await act(async () => { fireEvent.click(button) })
  expect(screen.getByRole('status')).toHaveTextContent('還沒有完成驗證')
})

test('local fixture mail shows the verification link so developers can verify without an inbox', async () => {
  jest.mocked(api).mockImplementation(async (url: string) => {
    if (url === '/auth/me') return pending
    if (url === '/auth/verification-status') return { ...status, delivery: { preview_url: 'http://localhost:5173/?verify_token=abc' } }
    return []
  })
  openApp('/verify')
  expect(await screen.findByRole('link', { name: '本機測試：開啟這次的驗證連結' })).toHaveAttribute('href', 'http://localhost:5173/?verify_token=abc')
})

describe('the mail carries where the student was going (scanned an activity QR, then registered)', () => {
  const activity = '/activities/a-1/join'
  const mailed = '/?verify_token=t-1&next=' + encodeURIComponent(activity)
  const student = { ...pending, account_role: 'student', kind: 'registered' }
  const preview = { id: 'a-1', title: '電車難題', course_id: 'c-1', course_name: '哲學導論', teacher_name: '王老師', status: 'open', enrolled: false }

  function answer(signedIn: boolean, fails = false) {
    let verified = false
    jest.mocked(api).mockImplementation(async (url: string) => {
      if (url === '/auth/me') {
        if (!signedIn) throw new ApiError(401, 'LOGIN_REQUIRED')
        return { ...student, verified }
      }
      if (url === '/auth/verify') {
        if (fails) throw new ApiError(400, 'AUTH_TOKEN_INVALID')
        verified = true
        return { status: 'VERIFIED' }
      }
      if (url === '/auth/verification-status') return { ...status, verified }
      if (url.startsWith('/activities/a-1')) return preview
      return []
    })
  }

  test('in the same browser it goes straight there, with no token left in the address', async () => {
    answer(true)
    openApp(mailed)
    await waitFor(() => expect(here()).toBe(activity))
    expect(api).toHaveBeenCalledWith('/auth/verify', 'POST', { token: 't-1' })
  })

  test('in another browser it goes to log in, on the way there', async () => {
    answer(false)
    openApp(mailed)
    await waitFor(() => expect(here()).toBe('/login?next=' + encodeURIComponent(activity)))
  })

  test.each(['https://evil.example/x', '//evil.example', '/\t/evil.example'])('a link tampered with to leave the site goes home: %j', async bad => {
    answer(false)
    openApp('/?verify_token=t-1&next=' + encodeURIComponent(bad))
    await waitFor(() => expect(here()).toBe('/login'))
  })

  test('a link used twice says so as before, and logging in still leads there', async () => {
    answer(false, true)
    openApp(mailed)
    expect(await screen.findByText('這個驗證連結已經失效，請重新寄送驗證信。')).toBeInTheDocument()
    expect(within(screen.getByRole('main')).getByRole('link')).toHaveAttribute('href', '/login?next=' + encodeURIComponent(activity))
  })

  test.each([
    ['student', { email: 'mi@gmail.com', next: activity }],
    ['teacher', { email: 'mi@gmail.com' }],
  ])('sending it again as a %s', async (account_role, body) => {
    jest.mocked(api).mockImplementation(async (url: string) => {
      if (url === '/auth/me') return { ...student, account_role }
      if (url === '/auth/verification-status') return status
      return []
    })
    openApp('/verify?next=' + encodeURIComponent(activity))
    const again = await screen.findByRole('button', { name: '重新寄送驗證信' })
    await act(async () => { fireEvent.click(again) })
    expect(api).toHaveBeenCalledWith('/auth/verification-email', 'POST', body)
  })
})
