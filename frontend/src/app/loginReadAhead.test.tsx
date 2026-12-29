import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AIConnectionPage } from '../features/ai-settings/AIConnectionPage'
import { AuthProvider } from '../features/auth/AuthContext'
import { LoginPage } from '../features/auth/LoginPage'
import { BankPage } from '../features/course/bank/BankPage'
import { preloadTeacherSidePages } from './preloadPages'

const account = { id: 'u-2', username: 'Wang', verified: true, csrf_token: 'c', locale: 'zh-Hant', kind: 'registered', account_role: 'teacher' }
const original = global.fetch
afterAll(() => { global.fetch = original })

test('what is read ahead right after signing in is not read again by the pages', async () => {
  const sent: string[] = []
  let answerCourses = () => {}
  const answerBank: (() => void)[] = []
  global.fetch = jest.fn((url: string, init?: { method?: string }) => {
    const { pathname } = new URL(url, 'http://localhost')
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${pathname.replace('/api/v2', '')}`
    sent.push(key)
    const json = (body: unknown, status = 200) => Promise.resolve({ ok: status < 300, status, headers: { get: (name: string) => name === 'content-type' ? 'application/json' : null }, json: async () => body })
    if (key === 'GET /auth/me') return json({ detail: 'LOGIN_REQUIRED' }, 401)
    if (key === 'POST /auth/login') return json(account)
    if (key === 'GET /courses') return new Promise(done => { answerCourses = () => done(json({ teaching: [], learning: [] })) })
    const bank: Record<string, unknown> = { 'GET /teacher-bank/items': { items: [] }, 'GET /solo/practice/bank': [] }
    if (key in bank) return new Promise(done => { answerBank.push(() => done(json(bank[key]))) })
    // Still on the way when the page opens: it takes the request over.
    return new Promise(() => {})
  }) as never

  const app = (page: 'login' | 'bank' | 'ai') => <MemoryRouter><AuthProvider>
    {page === 'login' ? <LoginPage onSignedIn={() => preloadTeacherSidePages()} /> : page === 'bank' ? <BankPage /> : <AIConnectionPage />}
  </AuthProvider></MemoryRouter>
  const view = render(app('login'))
  fireEvent.change(await screen.findByLabelText('使用者名稱或 Email'), { target: { value: 'Wang' } })
  fireEvent.change(screen.getByLabelText('密碼'), { target: { value: 'secret' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登入' })) })
  await act(async () => {})
  const ahead = ['GET /teacher-bank/items', 'GET /solo/practice/bank', 'GET /ai-settings/connection']
  // The course list goes first; the rest waits for it, so it does not slow the home page down.
  expect(sent).toContain('GET /courses')
  for (const key of ahead) expect(sent).not.toContain(key)
  await act(async () => { answerCourses() })
  // One side page at a time: the bank's reads first, the AI settings' once those are in.
  expect(sent).toEqual(expect.arrayContaining(ahead.slice(0, 2)))
  expect(sent).not.toContain(ahead[2])

  // The bank page opens while its reads are on the way and takes them over.
  await act(async () => { view.rerender(app('bank')) })
  await act(async () => { answerBank.forEach(answer => answer()) })
  expect(sent).toEqual(expect.arrayContaining(ahead))
  await act(async () => { view.rerender(app('ai')) })
  for (const key of ahead) expect(sent.filter(one => one === key)).toEqual([key])
})
