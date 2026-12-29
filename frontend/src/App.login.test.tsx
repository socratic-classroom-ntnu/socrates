import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import App from './App'
import { HomePage } from './app/homePage'
import { preloadPage, preloadTeacherSidePages } from './app/preloadPages'
import { needsComputerNow } from './shared/useIsPhone'

type Props = { onSubmitLogin(): void; onSignedIn(account: { account_role: string; verified: boolean }): void }
let mockLogin: Props

jest.mock('./features/auth/LoginPage', () => ({ LoginPage: (props: Props) => { mockLogin = props; return null } }))
jest.mock('./features/auth/AuthContext', () => ({ AuthProvider: ({ children }: { children: ReactNode }) => children }))
jest.mock('./shared/publicConfig', () => ({ PublicConfigProvider: ({ children }: { children: ReactNode }) => children }))
jest.mock('./app/documentTitle', () => ({ DocumentTitle: () => null }))
jest.mock('./app/homePage', () => ({ HomePage: { preload: jest.fn() } }))
jest.mock('./app/downloadAfterForm', () => ({ downloadAfterForm: jest.fn(), loadRestWhenHere: () => Promise.resolve(true) }))
jest.mock('./app/preloadPages', () => ({ HOME: 'home', preloadPage: jest.fn(), preloadTeacherSidePages: jest.fn() }))
jest.mock('./shared/useIsPhone', () => ({ needsComputerNow: jest.fn(() => false) }))

beforeEach(() => {
  jest.clearAllMocks()
  window.history.pushState(null, '', '/login')
  render(<App />)
})

test.each([[[true, true], 1], [[true, false], 0]])('the home page is imported only when all its files arrived: %j', async (files, times) => {
  jest.mocked(preloadPage).mockResolvedValue(files)
  await act(async () => { mockLogin.onSubmitLogin() })
  expect(HomePage.preload).toHaveBeenCalledTimes(times)
})

test.each([
  ['a teacher', 'teacher', true, false, 1],
  ['a student', 'student', true, false, 0],
  ['an unverified teacher', 'teacher', false, false, 0],
  ['a teacher on a phone', 'teacher', true, true, 0],
])('after signing in as %s the side pages are fetched %#', (_who, account_role, verified, phone, times) => {
  jest.mocked(needsComputerNow).mockReturnValue(phone)
  mockLogin.onSignedIn({ account_role, verified })
  expect(preloadTeacherSidePages).toHaveBeenCalledTimes(times)
})
