import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import { ApiError, api } from '../../contract/classroomClient'
import { reportSessionLost } from '../../contract/sessionEvents'
import { AppRoutes } from '../../app/routes'
import { applyLocale } from '../../i18n'
import { AuthProvider } from './AuthContext'
import { HOME_NOTICE_KEY } from './GuestPanels'
import { guestKeepUntil } from './guestExpiry'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('../classroom-stage/Arena', () => ({ Arena: () => null }))
jest.mock('../group-dialogue/GroupClassroom', () => ({ GroupClassroomGate: () => null }))
jest.mock('../ai-settings/ProviderSettings', () => ({ ProviderSettings: () => null }))
jest.mock('../course/learn/StudentCoursePage', () => ({ StudentCoursePage: () => <p>course-page</p> }))

const WEEK = 7 * 86400
// 首頁問候語跟著當下時間換（早安／午安／晚安），等首頁出現時三種都要接受，測試才不會隨 CI 的時間變紅。
const HOME_GREETING = /(早安|午安|晚安)，ming/
const now = () => Math.floor(Date.now() / 1000)
const guest = (extra: Record<string, unknown> = {}) => ({
  id: 'g-1', username: '小-明-1a2b3c4d', display_name: '小-明', email: '', email_masked: '',
  verified: false, authority_state: 'EMAIL_VERIFICATION', csrf_token: 'csrf', points: 0, achievements: [],
  locale: 'zh-Hant', kind: 'guest', account_role: 'student', guest_expires_at: now() + WEEK, ...extra,
})
const registered = {
  id: 'u-1', username: 'ming', display_name: 'ming', email: 'ming@example.org', email_masked: 'm***@example.org',
  verified: true, authority_state: 'FULL_PRODUCT', csrf_token: 'csrf', points: 0, achievements: [],
  locale: 'zh-Hant', kind: 'registered', account_role: 'student', guest_expires_at: null,
}
const lists = { teaching: [], learning: [] }

type Routes = Record<string, unknown | ((body: unknown) => unknown)>

function serve(me: unknown | (() => unknown), routes: Routes = {}) {
  const calls: { key: string; body: unknown }[] = []
  jest.mocked(api).mockImplementation(async (url: string, method = 'GET', body?: unknown) => {
    const key = `${method} ${url}`
    calls.push({ key, body })
    if (key === 'GET /auth/me') return typeof me === 'function' ? (me as () => unknown)() : me
    if (key === 'GET /courses' && !(key in routes)) return lists
    if (key === 'GET /public-config') return {}
    if (!(key in routes)) throw new Error('unexpected request ' + key)
    const handler = routes[key]
    return typeof handler === 'function' ? (handler as (b: unknown) => unknown)(body) : handler
  })
  return calls
}

function openApp(url: string) {
  window.history.replaceState({}, '', url)
  render(<BrowserRouter><AuthProvider><AppRoutes /></AuthProvider></BrowserRouter>)
}

const where = () => window.location.pathname + window.location.search

beforeEach(async () => {
  jest.mocked(api).mockReset()
  localStorage.clear()
  await applyLocale('zh-Hant')
})

// ---- the keep-until date ------------------------------------------------------------------

test('the keep-until date is the expiry day, and that day is the last day', () => {
  const expires = new Date(2026, 10, 21, 9, 30)
  const seconds = expires.getTime() / 1000
  const label = new Intl.DateTimeFormat('zh-Hant', { month: 'numeric', day: 'numeric' }).format(expires)
  expect(guestKeepUntil(seconds, 'zh-Hant', new Date(2026, 10, 20, 23, 59))).toEqual({ date: label, lastDay: false })
  expect(guestKeepUntil(seconds, 'zh-Hant', new Date(2026, 10, 21, 0, 1))).toEqual({ date: label, lastDay: true })
  expect(guestKeepUntil(seconds, 'zh-Hant', new Date(2026, 10, 21, 23, 59)).lastDay).toBe(true)
})

// ---- a guest using the site ---------------------------------------------------------------

test('a guest reaches pages that ask for a verified email, and home shows the reminder card', async () => {
  serve(guest())
  openApp('/')
  expect(await screen.findByRole('heading', { name: '你目前是訪客' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('小-明')
  expect(screen.getByRole('link', { name: '註冊以保留紀錄' })).toHaveAttribute('href', '/guest/register')
  expect(where()).toBe('/')
})

test('on the last day the card says so (G13)', async () => {
  const end = new Date()
  end.setHours(23, 59, 0, 0)
  serve(guest({ guest_expires_at: Math.floor(end.getTime() / 1000) }))
  openApp('/')
  expect(await screen.findByRole('heading', { name: '今天是訪客紀錄的最後 1 天' })).toBeInTheDocument()
})

test('the account menu shows the nickname and the keep-until date, with register instead of settings (G14)', async () => {
  serve(guest())
  openApp('/')
  fireEvent.click(await screen.findByRole('button', { name: '帳號選單' }))
  const menu = await screen.findByRole('menu', { name: '帳號選單' })
  // 名字旁是「訪客」角色標籤，第二行只寫保留日期
  expect(within(menu).getByText('訪客')).toBeInTheDocument()
  expect(within(menu).getByText(/^保留到 /)).toBeInTheDocument()
  expect(within(menu).getAllByText('小-明').length).toBeGreaterThan(0)
  expect(within(menu).queryByText('小-明-1a2b3c4d')).toBeNull()
  expect(within(menu).getByRole('menuitem', { name: '註冊以保留紀錄' })).toBeInTheDocument()
  expect(within(menu).queryByRole('menuitem', { name: '個人設定' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'AI 連線設定' })).toBeNull()
})

async function openLogout() {
  fireEvent.click(await screen.findByRole('button', { name: '帳號選單' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '登出' }))
  return screen.findByRole('dialog', { name: '要登出訪客身分嗎？' })
}

test('a guest confirms before logging out: × keeps them, 仍要登出 ends the guest (G15)', async () => {
  const calls = serve(guest(), { 'POST /auth/logout': null })
  openApp('/')
  const dialog = await openLogout()
  fireEvent.click(within(dialog).getByRole('button', { name: '關閉' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls.some(call => call.key === 'POST /auth/logout')).toBe(false)
  const again = await openLogout()
  await act(async () => { fireEvent.click(within(again).getByRole('button', { name: '仍要登出' })) })
  await waitFor(() => expect(where()).toBe('/login'))
})

test('先註冊 in the logout dialog goes to registering', async () => {
  serve(guest())
  openApp('/')
  const dialog = await openLogout()
  fireEvent.click(within(dialog).getByRole('button', { name: '先註冊' }))
  await waitFor(() => expect(where()).toBe('/guest/register'))
})

test('GUEST_EXPIRED on any request reads the account again and sends the guest to login with the page', async () => {
  let expired = false
  serve(() => { if (expired) throw new ApiError(401, 'GUEST_EXPIRED'); return guest() })
  openApp('/learn/courses/c-1')
  expect(await screen.findByText('course-page')).toBeInTheDocument()
  expired = true
  await act(async () => { reportSessionLost('GUEST_EXPIRED', '/api/v2/courses/c-1') })
  await waitFor(() => expect(where()).toBe('/login?next=' + encodeURIComponent('/learn/courses/c-1')))
})

test('LOGIN_REQUIRED does the same, and the /auth/me read itself does not loop', async () => {
  let gone = false
  const calls = serve(() => { if (gone) throw new ApiError(401, 'LOGIN_REQUIRED'); return registered })
  openApp('/learn/courses/c-1')
  await screen.findByText('course-page')
  gone = true
  await act(async () => { reportSessionLost('LOGIN_REQUIRED', '/api/v2/courses/c-1') })
  await waitFor(() => expect(where()).toContain('/login?next='))
  await act(async () => { reportSessionLost('LOGIN_REQUIRED', '/api/v2/auth/me') })
  expect(calls.filter(call => call.key === 'GET /auth/me').length).toBe(2)
})

// ---- registering (G16–G19) ----------------------------------------------------------------

async function fillRegister(email = 'ming@example.org') {
  fireEvent.change(await screen.findByLabelText('使用者名稱'), { target: { value: 'ming' } })
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } })
  fireEvent.change(screen.getByLabelText('密碼'), { target: { value: 'Socratic-123' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^註冊/ })) })
}

// 訪客的 account_role 一律是 student，側欄沿用學生的兩項；老師頁面會拒絕訪客，不能出現
test('a guest sees 首頁 and 我的練習 in the side navigation, and none of the teacher pages', async () => {
  serve(guest())
  openApp('/')
  await screen.findByText('你目前是訪客')
  const nav = screen.getAllByRole('navigation').find(item => within(item).queryByText('首頁')) as HTMLElement
  expect(within(nav).getByRole('link', { name: '首頁' })).toHaveAttribute('href', '/')
  expect(within(nav).getByRole('link', { name: '我的練習' })).toHaveAttribute('href', '/my-dialogues')
  expect(within(nav).queryByText('題庫')).toBeNull()
  expect(within(nav).queryByText('分組課')).toBeNull()
  expect(within(nav).queryByText('題庫商店')).toBeNull()
})

test('a guest opening 我的練習 gets the guest version, not the email verification page', async () => {
  const calls = serve(guest(), { 'GET /solo/practice/bank': [] })
  openApp('/my-dialogues')
  expect(await screen.findByText('註冊帳號，就能隨時跟蘇格拉底練習')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '註冊帳號' })).toHaveAttribute('href', '/guest/register')
  expect(where()).toBe('/my-dialogues')
  expect(calls.some(call => call.key === 'GET /solo/practice')).toBe(false)
})

test('the guest sign-up and sign-in pages use the join header with the 訪客 tag, not the old chalkboard', async () => {
  serve(guest())
  openApp('/guest/register')
  expect(await screen.findByRole('heading', { name: '註冊以保留紀錄' })).toBeInTheDocument()
  expect(screen.getByText('訪客')).toHaveClass('join-page__chip')
  expect(screen.getByText('3～32 字')).toBeInTheDocument()
  expect(screen.getByText('8～32 字')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '註冊並保留紀錄' })).toBeInTheDocument()
  expect(document.querySelector('.auth-scene')).toBeNull()
})

test('registering keeps the guest records and goes to email verification first', async () => {
  const calls = serve(guest(), { 'POST /auth/guest/upgrade': { ...registered, verified: false } })
  openApp('/guest/register')
  expect(await screen.findByText('註冊後需先驗證 Email，才能繼續使用。')).toBeInTheDocument()
  await fillRegister()
  await waitFor(() => expect(window.location.pathname).toBe('/verify'))
  expect(calls).toContainEqual({ key: 'POST /auth/guest/upgrade', body: { username: 'ming', email: 'ming@example.org', password: 'Socratic-123' } })
  expect(JSON.parse(localStorage.getItem(HOME_NOTICE_KEY) ?? 'null')).toEqual({ kind: 'upgraded', accountId: 'u-1' })
})

test('an email that is already registered shows only the G19 alert and the two ways out', async () => {
  serve(guest(), { 'POST /auth/guest/upgrade': () => { throw new ApiError(409, 'EMAIL_TAKEN') } })
  openApp('/guest/register')
  await fillRegister()
  expect(await screen.findByText('這個 Email 已註冊，登入即可保留紀錄')).toBeInTheDocument()
  expect(screen.queryByText('註冊後需先驗證 Email，才能繼續使用。')).toBeNull()
  expect(screen.getByRole('link', { name: '登入並保留訪客紀錄' })).toHaveAttribute('href', expect.stringContaining('/guest/login?email='))
  expect(screen.queryByRole('button', { name: '註冊並保留紀錄' })).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '改用其他 Email 註冊' })) })
  expect(screen.getByRole('button', { name: '註冊並保留紀錄' })).toBeInTheDocument()
})

test('a failed check shows the G17 alert on top and moves the verification note down', async () => {
  serve(guest())
  openApp('/guest/register')
  fireEvent.change(await screen.findByLabelText('使用者名稱'), { target: { value: 'm' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '註冊並保留紀錄' })) })
  expect(await screen.findByText('請檢查下方欄位，修改後再送出。')).toHaveAttribute('role', 'alert')
  expect(screen.getAllByText('註冊後需先驗證 Email，才能繼續使用。')).toHaveLength(1)
})

test('field errors stay on the form (G17)', async () => {
  serve(guest())
  openApp('/guest/register')
  fireEvent.change(await screen.findByLabelText('使用者名稱'), { target: { value: 'm' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^註冊/ })) })
  expect(screen.getByLabelText('使用者名稱')).toHaveAttribute('aria-invalid', 'true')
})

test('an email already registered offers logging in with it to keep the records (G19 → G21)', async () => {
  serve(guest(), { 'POST /auth/guest/upgrade': () => { throw new ApiError(409, 'EMAIL_TAKEN') } })
  openApp('/guest/register')
  await fillRegister('used@example.org')
  const link = await screen.findByRole('link', { name: '登入並保留訪客紀錄' })
  fireEvent.click(link)
  await waitFor(() => expect(window.location.pathname).toBe('/guest/login'))
  expect(screen.getByLabelText('使用者名稱或 Email')).toHaveValue('used@example.org')
})

test('after verifying, home says the guest records were kept (G26), once', async () => {
  localStorage.setItem(HOME_NOTICE_KEY, JSON.stringify({ kind: 'upgraded', accountId: 'u-1' }))
  serve(registered)
  openApp('/')
  expect(await screen.findByText('Email 驗證完成，訪客時的紀錄都保留下來了。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '知道了' }))
  expect(localStorage.getItem(HOME_NOTICE_KEY)).toBeNull()
})

test('a notice left for another account is not shown and is dropped', async () => {
  localStorage.setItem(HOME_NOTICE_KEY, JSON.stringify({ kind: 'upgraded', accountId: 'someone-else' }))
  serve(registered)
  openApp('/')
  expect(await screen.findByText(HOME_GREETING)).toBeInTheDocument()
  expect(screen.queryByText('Email 驗證完成，訪客時的紀錄都保留下來了。')).toBeNull()
  await waitFor(() => expect(localStorage.getItem(HOME_NOTICE_KEY)).toBeNull())
})

test('?merged=1 in the address (for example carried through a login next) shows nothing', async () => {
  serve(registered)
  openApp('/?merged=1')
  await screen.findByText(HOME_GREETING)
  expect(screen.queryByText('訪客的課程和對話已經併入你的帳號。')).toBeNull()
})

// ---- logging in to merge (G20–G25) --------------------------------------------------------

async function logIn(password = 'Socratic-123') {
  fireEvent.change(await screen.findByLabelText('使用者名稱或 Email'), { target: { value: 'ming' } })
  fireEvent.change(screen.getByLabelText('密碼'), { target: { value: password } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登入並保留紀錄' })) })
}

test('logging in moves the guest records and home says so only when the backend moved them (G25)', async () => {
  localStorage.setItem(HOME_NOTICE_KEY, JSON.stringify({ kind: 'upgraded', accountId: 'u-1' }))
  let me: unknown = guest()
  serve(() => me, { 'POST /auth/login': () => { me = registered; return { ...registered, guest_merge: 'MERGED' } } })
  openApp('/guest/login')
  await logIn()
  expect(await screen.findByText('訪客的課程和對話已經併入你的帳號。')).toBeInTheDocument()
  expect(where()).toBe('/')
  // One notice at a time: the merge replaces any notice still waiting.
  expect(document.querySelectorAll('.home-notice')).toHaveLength(1)
})

test('nothing was merged (expired guest, rolled back hook): login is plain, no G25', async () => {
  let me: unknown = guest()
  serve(() => me, { 'POST /auth/login': () => { me = registered; return { ...registered, guest_merge: 'NONE' } } })
  openApp('/guest/login')
  await logIn()
  await waitFor(() => expect(where()).toBe('/'))
  expect(screen.queryByText('訪客的課程和對話已經併入你的帳號。')).toBeNull()
})

test.each(['/guest/register', '/guest/login'])('%s: the eye button shows and hides the password', async url => {
  serve(guest())
  openApp(url)
  const field = await screen.findByLabelText('密碼')
  expect(field).toHaveAttribute('type', 'password')
  fireEvent.change(field, { target: { value: 'Socratic-123456' } })
  fireEvent.click(screen.getByRole('button', { name: '顯示密碼' }))
  expect(field).toHaveAttribute('type', 'text')
  fireEvent.click(screen.getByRole('button', { name: '隱藏密碼' }))
  expect(field).toHaveAttribute('type', 'password')
})

test('a wrong password says so and stays (G22)', async () => {
  serve(guest(), { 'POST /auth/login': () => { throw new ApiError(401, 'AUTH_INVALID_CREDENTIALS') } })
  openApp('/guest/login')
  await logIn('wrong')
  expect(await screen.findByRole('alert')).toHaveTextContent('使用者名稱、Email 或密碼不正確。')
  expect(window.location.pathname).toBe('/guest/login')
})

test('a teacher logs in, nothing is merged, and the panel says so (G24)', async () => {
  let me: unknown = guest()
  serve(() => me, { 'POST /auth/login': () => { me = registered; return { ...registered, guest_merge: 'REFUSED_TEACHER' } } })
  openApp('/guest/login')
  await logIn()
  expect(await screen.findByText('老師帳號不能併入訪客紀錄')).toBeInTheDocument()
  expect(screen.getByText('你已經登入。訪客身分的課程和對話不會併進老師帳號，會保留到訪客到期。')).toBeInTheDocument()
  expect(screen.queryByText('訪客的課程和對話已經併入你的帳號。')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: '繼續' }))
  await waitFor(() => expect(where()).toBe('/'))
})

// ---- a guest who forgot the password of an account they already have -----------------------

test('忘記密碼 shows a guest the form, with the email typed so far, instead of home', async () => {
  const calls = serve(guest(), { 'POST /auth/forgot-password': { status: 'REQUEST_RECORDED', message: '' } })
  openApp('/guest/login')
  fireEvent.change(await screen.findByLabelText('使用者名稱或 Email'), { target: { value: 'ming@example.org' } })
  fireEvent.click(screen.getByRole('link', { name: '忘記密碼' }))
  expect(await screen.findByRole('heading', { name: '重設密碼' })).toBeInTheDocument()
  expect(screen.getByLabelText('Email')).toHaveValue('ming@example.org')
  fireEvent.click(screen.getByRole('button', { name: /寄出重設信/ }))
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('如果這個 Email 有註冊過'))
  expect(calls).toContainEqual({ key: 'POST /auth/forgot-password', body: { email: 'ming@example.org' } })
})

test.each([
  ['回到登入', '/guest/login?next=%2Flearn%2Fcourses%2Fc-1', '登入並保留訪客紀錄'],
  ['註冊', '/guest/register?next=%2Flearn%2Fcourses%2Fc-1', '註冊以保留紀錄'],
])('from the forgot form %s takes a guest to the guest page, keeping the way back', async (button, url, title) => {
  serve(guest())
  openApp('/login?mode=forgot&next=%2Flearn%2Fcourses%2Fc-1')
  // The account is read after the first paint; only then is this visitor known to be a guest.
  await waitFor(() => expect(api).toHaveBeenCalledWith('/auth/me'))
  await act(async () => {})
  fireEvent.click(await screen.findByRole('button', { name: button }))
  expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument()
  expect(where()).toBe(url)
})

test('after resetting from the mail link a guest is back at the guest login, told to use the new password', async () => {
  const calls = serve(guest(), { 'POST /auth/reset-password': { status: 'PASSWORD_RESET' } })
  openApp('/?reset_token=tok-1')
  await act(async () => {})
  fireEvent.change(await screen.findByLabelText('新密碼'), { target: { value: 'Brand-new-pass-1' } })
  fireEvent.click(screen.getByRole('button', { name: /設定新密碼/ }))
  expect(await screen.findByRole('heading', { name: '登入並保留訪客紀錄' })).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('密碼已經更新，請用新密碼登入。')
  expect(where()).toBe('/guest/login')
  expect(calls).toContainEqual({ key: 'POST /auth/reset-password', body: { token: 'tok-1', password: 'Brand-new-pass-1' } })
})

test('a dead reset link leaves a guest a way to ask for a new mail', async () => {
  serve(guest(), { 'POST /auth/reset-password': () => { throw new ApiError(400, 'AUTH_TOKEN_INVALID') } })
  openApp('/login?mode=reset&token=old')
  await act(async () => {})
  fireEvent.change(await screen.findByLabelText('新密碼'), { target: { value: 'Brand-new-pass-1' } })
  fireEvent.click(screen.getByRole('button', { name: /設定新密碼/ }))
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('這個連結已經失效'))
  fireEvent.click(screen.getByRole('button', { name: '回到登入' }))
  expect(await screen.findByRole('heading', { name: '登入並保留訪客紀錄' })).toBeInTheDocument()
  expect(screen.queryByText('密碼已經更新，請用新密碼登入。')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: '忘記密碼' }))
  expect(await screen.findByRole('heading', { name: '重設密碼' })).toBeInTheDocument()
})

test('a guest opening the plain login page still goes on, as before', async () => {
  serve(guest())
  openApp('/login')
  await waitFor(() => expect(where()).toBe('/'))
})

// ---- a guest scanning a course that does not take guests (G27, G28) -----------------------

const coursePreview = { course_id: 'c-2', name: '哲學', teacher_name: '王', already_enrolled: false, default_display_name: '小-明', open_activity_title: null, allow_guest: false }

test('a guest scanning a closed course sees G27, and registering keeps the way back', async () => {
  serve(guest(), { 'GET /course-join/preview?code=AB12': coursePreview })
  openApp('/join?code=AB12')
  expect(await screen.findByRole('heading', { name: '這門課不開放訪客加入' })).toBeInTheDocument()
  expect(screen.getByText('你目前是訪客。請註冊或登入學生帳號，再加入「哲學」。')).toBeInTheDocument()
  expect(screen.getByText(/你目前的課程與對話仍保留到/)).toBeInTheDocument()
  expect(screen.getByText('正在加入：哲學')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '註冊並加入' })).toHaveAttribute('href', '/guest/register?next=' + encodeURIComponent('/join?code=AB12'))
  expect(screen.getByRole('link', { name: '已有帳號？登入並加入' })).toHaveAttribute('href', '/guest/login?next=' + encodeURIComponent('/join?code=AB12'))
  expect(screen.getByRole('link', { name: '回首頁' })).toHaveAttribute('href', '/')
  expect(screen.getByText('訪客身分：小-明')).toBeInTheDocument()
})

test('a guest already in that course goes straight in', async () => {
  serve(guest(), { 'GET /course-join/preview?code=AB12': { ...coursePreview, already_enrolled: true } })
  openApp('/join?code=AB12')
  await waitFor(() => expect(where()).toBe('/learn/courses/c-2'))
})

test('a guest scanning an activity of a closed course sees G28', async () => {
  serve(guest(), {
    'GET /activities/a-9/join-preview': {
      activity_id: 'a-9', title: '電車', course_id: 'c-2', course_name: '哲學', teacher_name: '王', status: 'open',
      starts_at: now() - 60, ends_at: now() + 3600, already_enrolled: false, default_display_name: '小-明', allow_guest: false,
    },
  })
  openApp('/activities/a-9/join')
  expect(await screen.findByRole('heading', { name: '這個活動需要學生帳號' })).toBeInTheDocument()
  expect(screen.getByText('電車')).toBeInTheDocument()
  expect(screen.getByText('所屬課程：哲學')).toBeInTheDocument()
  expect(screen.getByText('所屬課程「哲學」不接受訪客。請註冊或登入學生帳號，再加入活動。')).toBeInTheDocument()
})
