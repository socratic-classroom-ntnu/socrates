// fb011 複審（P1／P2）：同一個瀏覽器的另一個分頁改登入 B 之後，A 在這個分頁還沒送出的 AI 金鑰或顯示名稱
// 不能用 B 的帳號存進去。這裡不 mock API client：真的 AuthProvider、真的 classroomClient，只換掉 fetch。
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { setCSRF } from '../contract/classroomClient'
import { resetSessionSwitched } from '../contract/sessionEvents'
import { AccountSettingsPage } from '../features/account/AccountSettingsPage'
import { AIConnectionPage } from '../features/ai-settings/AIConnectionPage'
import { AuthProvider } from '../features/auth/AuthContext'
import { SessionSwitchedBanner } from '../features/auth/SessionSwitchedBanner'
import { applyLocale } from '../i18n'

const A = {
  id: 'u-a', username: 'mei', display_name: '小美', email: 'mei@example.org', email_masked: 'm***@example.org', verified: true,
  authority_state: 'FULL_PRODUCT', csrf_token: 'csrf-a', points: 0, achievements: [], locale: 'zh-Hant', kind: 'registered',
  account_role: 'teacher', is_admin: false,
}
const B = { ...A, id: 'u-b', username: 'lin', display_name: '阿林', csrf_token: 'csrf-b' }
const BANNER = '這個瀏覽器在其他分頁登入、登出或換了帳號，這個分頁的登入狀態已過期，請重新整理頁面。還沒送出的內容請先複製起來。'

type Answer = { status: number; body: unknown }
let me: Answer
let routes: Record<string, (body: unknown) => Answer>
let sent: { key: string; csrf: string | undefined; body: unknown }[]

function answer(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, statusText: '', headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body }
}

beforeEach(async () => {
  await applyLocale('zh-Hant')
  resetSessionSwitched()
  setCSRF('')
  me = { status: 200, body: A }
  routes = {}
  sent = []
  globalThis.fetch = jest.fn(async (url: string, init: RequestInit & { headers: Record<string, string> }) => {
    const key = `${init.method} ${url}`
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    sent.push({ key, csrf: init.headers['X-CSRF-Token'], body })
    if (key === 'GET /api/v2/auth/me') return answer(me.status, me.body)
    const handler = routes[key]
    if (!handler) return answer(404, { detail: 'unexpected ' + key })
    const result = handler(body)
    return answer(result.status, result.body)
  }) as unknown as typeof fetch
})

function open(page: ReactNode) {
  return render(<MemoryRouter><AuthProvider><SessionSwitchedBanner />{page}</AuthProvider></MemoryRouter>)
}

/** 同一個瀏覽器的另一個分頁登入、登出或換帳號（jsdom 沒有 BroadcastChannel，走 storage 事件）。 */
async function otherTab(now: Answer) {
  me = now
  const reads = () => sent.filter(call => call.key === 'GET /api/v2/auth/me').length
  const before = reads()
  act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'socrates-session-changed', newValue: String(Math.random()) })) })
  await waitFor(() => expect(reads()).toBeGreaterThan(before))
}

const writes = () => sent.filter(call => !call.key.startsWith('GET '))

async function fillAIConnection(key: string) {
  routes['GET /api/v2/ai-settings/connection'] = () => ({ status: 200, body: { mode: 'system', system: { available: false, model: 'system-model' }, own: null } })
  routes['POST /api/v2/ai-settings/connection/models'] = () => ({ status: 200, body: { models: [{ id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google', free: false }] } })
  routes['PUT /api/v2/ai-settings/connection'] = body => ({ status: 200, body: { mode: 'own', system: { available: false, model: 'system-model' }, own: { adapter: 'openrouter', model: (body as { model: string }).model, base_url: null, name: 'OpenRouter', key_last4: key.slice(-4), enabled: true, key_usable: true } } })
  routes['GET /api/v2/ai-settings/connection/usage'] = () => ({ status: 200, body: { status: 'none', adapter: null, used: null, limit: null, remaining: null, limit_reset: null } })
  open(<AIConnectionPage />)
  await screen.findByRole('heading', { level: 1, name: 'AI 連線設定' })
  fireEvent.click(screen.getByLabelText('選擇服務'))
  fireEvent.click(screen.getByRole('option', { name: 'OpenRouter' }))
  fireEvent.change(screen.getByLabelText(/API 金鑰/), { target: { value: key } })
  await waitFor(() => expect(screen.getByLabelText('選擇模型')).toBeEnabled(), { timeout: 2000 })
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.change(screen.getByRole('combobox', { name: '搜尋模型名稱或供應商' }), { target: { value: 'google/gemini-2.5-flash' } })
  const model = await waitFor(() => {
    const found = screen.queryByRole('option', { name: '使用「google/gemini-2.5-flash」' }) ?? document.querySelector('[data-value="google/gemini-2.5-flash"]')
    expect(found).toBeTruthy()
    return found!
  })
  fireEvent.click(model)
  await waitFor(() => expect(screen.getByRole('button', { name: '套用' })).toBeEnabled())
}

// P1：AI 連線設定
test('an AI key typed by A is not applied to B after B signs in in another tab', async () => {
  await fillAIConnection('sk-or-key-of-A')
  await otherTab({ status: 200, body: B })
  expect(await screen.findByText(BANNER)).toBeInTheDocument()
  const before = writes().length
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '套用' })) })
  await act(async () => undefined)
  expect(writes().slice(before)).toEqual([])
  expect(sent.some(call => call.key === 'PUT /api/v2/ai-settings/connection')).toBe(false)
  expect(screen.getByLabelText(/API 金鑰/)).toHaveValue('sk-or-key-of-A') // 打好的金鑰還在，可以複製
  expect(screen.getByText(BANNER)).toBeInTheDocument()
})

test('the same account read back in the background still applies the AI key, with the new token', async () => {
  await fillAIConnection('sk-or-key-of-A')
  await otherTab({ status: 200, body: { ...A, csrf_token: 'csrf-a2' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '套用' })) })
  await waitFor(() => expect(sent.find(call => call.key === 'PUT /api/v2/ai-settings/connection')).toBeTruthy())
  expect(sent.find(call => call.key === 'PUT /api/v2/ai-settings/connection')!.csrf).toBe('csrf-a2')
  expect(screen.queryByText(BANNER)).toBeNull()
})

async function editDisplayName(name: string) {
  routes['PATCH /api/v2/account/profile'] = body => ({ status: 200, body: { ...A, display_name: (body as { display_name: string }).display_name } })
  open(<AccountSettingsPage />)
  fireEvent.click(await screen.findByRole('button', { name: '編輯個人檔案' }))
  fireEvent.change(screen.getByRole('textbox', { name: '顯示名稱' }), { target: { value: name } })
}

// P2：顯示名稱
test('a display name typed by A is not saved to B after B signs in in another tab', async () => {
  await editDisplayName('小美的新名字')
  await otherTab({ status: 200, body: B })
  expect(await screen.findByText(BANNER)).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await act(async () => undefined)
  expect(writes()).toEqual([])
  expect(screen.getByRole('textbox', { name: '顯示名稱' })).toHaveValue('小美的新名字')
  expect(screen.getByText('mei')).toBeInTheDocument() // 頁面仍是 A 的帳號，沒有在背景換成 B
  expect(screen.queryByText('lin')).toBeNull()
})

test('signing out, or signing in from signed out, in another tab is stopped too', async () => {
  await editDisplayName('小美的新名字')
  await otherTab({ status: 401, body: { detail: 'LOGIN_REQUIRED' } })
  expect(await screen.findByText(BANNER)).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await act(async () => undefined)
  expect(writes()).toEqual([])
  expect(screen.getByRole('textbox', { name: '顯示名稱' })).toHaveValue('小美的新名字')
})

test('a tab that was signed out does not quietly become B either', async () => {
  me = { status: 401, body: { detail: 'LOGIN_REQUIRED' } }
  routes['POST /api/v2/feedback'] = () => ({ status: 201, body: { id: 'f-1' } })
  open(<p>signed-out page</p>)
  await waitFor(() => expect(sent).toHaveLength(1))
  await otherTab({ status: 200, body: B })
  expect(await screen.findByText(BANNER)).toBeInTheDocument()
  const { api } = await import('../contract/classroomClient')
  await expect(api('/feedback', 'POST', { message: '匿名寫的' })).rejects.toMatchObject({ name: 'SessionChangedError', reason: 'switched' })
  expect(writes()).toEqual([])
})

test('the same account read back keeps the display name save working', async () => {
  await editDisplayName('小美的新名字')
  await otherTab({ status: 200, body: { ...A, csrf_token: 'csrf-a2' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await waitFor(() => expect(writes().map(call => call.key)).toEqual(['PATCH /api/v2/account/profile']))
  expect(writes()[0]).toMatchObject({ csrf: 'csrf-a2', body: { display_name: '小美的新名字' } })
  expect(screen.queryByText(BANNER)).toBeNull()
})

// 複審：別的分頁登出、再用同一個 A 登入。這個分頁不用重新整理（打好的內容會不見），提示收起、照常送出
test('signing out and back in as the same account elsewhere lets the display name save go through', async () => {
  await editDisplayName('小美的新名字')
  await otherTab({ status: 401, body: { detail: 'LOGIN_REQUIRED' } })
  expect(await screen.findByText(BANNER)).toBeInTheDocument()
  await otherTab({ status: 200, body: { ...A, csrf_token: 'csrf-a3' } })
  await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await waitFor(() => expect(writes().map(call => call.key)).toEqual(['PATCH /api/v2/account/profile']))
  expect(writes()[0]).toMatchObject({ csrf: 'csrf-a3', body: { display_name: '小美的新名字' } })
})

test('B signing out and A signing back in elsewhere unfreezes the tab only once A is back', async () => {
  await editDisplayName('小美的新名字')
  await otherTab({ status: 200, body: B })
  expect(await screen.findByText(BANNER)).toBeInTheDocument()
  await otherTab({ status: 401, body: { detail: 'LOGIN_REQUIRED' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await act(async () => undefined)
  expect(writes()).toEqual([])
  expect(screen.getByText(BANNER)).toBeInTheDocument()
  await otherTab({ status: 200, body: { ...A, csrf_token: 'csrf-a4' } })
  await waitFor(() => expect(screen.queryByText(BANNER)).toBeNull())
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  await waitFor(() => expect(writes().map(call => call.key)).toEqual(['PATCH /api/v2/account/profile']))
  expect(writes()[0]).toMatchObject({ csrf: 'csrf-a4', body: { display_name: '小美的新名字' } })
})
