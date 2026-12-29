import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { ApiError, api, getPublicConfig } from '../contract/classroomClient'
import { TeacherShell } from '../features/authoring/TeacherDashboard'
import { AppShell } from './AppShell'
import { AuthProvider, useAuth } from '../features/auth/AuthContext'
import { PublicConfigProvider } from '../shared/publicConfig'
import { useHideShellNav, useShellActive, useShellBack } from '../shared/shellContext'
import { LanguageSwitcher } from '../features/auth/LanguageSwitcher'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), getPublicConfig: jest.fn() }
})

let serverLocale = 'zh-Hant'
// 帳號只有一個角色；大部分測試用老師（側欄項目最多），學生、訪客的測試自己設定
let serverAccount: Record<string, unknown> = {}
let auth: ReturnType<typeof useAuth>

function Where() {
  const { pathname, search } = useLocation()
  auth = useAuth()
  return <output data-testid="where">{pathname + search}</output>
}

// 多人模式預設關（正式預設）；'fetch' 表示真的去讀設定（測讀取中）
function open(url: string, page = <p>page-body</p>, features: { group_mode: boolean; desktop_pet?: boolean } | 'fetch' = { group_mode: false }) {
  const tree = <MemoryRouter initialEntries={[url]}>
    <AuthProvider>
      <Routes>
        <Route element={<AppShell />}><Route path="*" element={page} /></Route>
        <Route path="/login" element={<p>login-page</p>} />
      </Routes>
      <Where />
    </AuthProvider>
  </MemoryRouter>
  return render(features === 'fetch'
    ? <PublicConfigProvider>{tree}</PublicConfigProvider>
    : <PublicConfigProvider initial={features}>{tree}</PublicConfigProvider>)
}
const GROUP_MODE_ON = { group_mode: true }

function account() {
  return { id: 'u-1', username: 'Fizzy', email: 'fizzy@example.org', verified: true, csrf_token: 'c', locale: serverLocale, kind: 'registered', account_role: 'teacher', ...serverAccount }
}
const asStudent = () => { serverAccount = { account_role: 'student' } }
// 11/20 中午（UTC）到期：UTC−11 到 UTC+11 的瀏覽器都顯示 11/20，測試不受執行機器的時區影響
const GUEST_EXPIRES = Date.UTC(2026, 10, 20, 12, 0) / 1000
const asGuest = () => { serverAccount = { account_role: 'student', kind: 'guest', username: '好奇的海獺-1a2b3c4d', email: '', guest_expires_at: GUEST_EXPIRES } }

async function openAccountMenu(name = '帳號選單') {
  const trigger = await screen.findByRole('button', { name })
  await act(async () => { fireEvent.click(trigger) })
  return screen.getByRole('menu', { name })
}

async function chooseLanguage(name: string) {
  const menu = await openAccountMenu()
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: /^語言/ })) })
  await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name })) })
}

function phone() {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }) })
}

const desktopMatchMedia = window.matchMedia

beforeEach(() => {
  serverLocale = 'zh-Hant'
  serverAccount = {}
  jest.mocked(api).mockReset()
  jest.mocked(api).mockImplementation(async (url: string, method?: string, body?: Record<string, unknown>) => {
    if (url === '/auth/me') return account()
    if (url === '/account/locale' && method === 'PUT') { serverLocale = String(body.locale); return account() }
    if (url === '/auth/logout') return {}
    return []
  })
})

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: desktopMatchMedia })
})

test('marks current nav item', async () => {
  open('/teach/bank/store')
  const bank = await screen.findByRole('link', { name: '題庫' })
  expect(bank).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: '首頁' })).not.toHaveAttribute('aria-current')
})

// P22：側欄依帳號角色；兩邊都沒有「分組課」（路由不擋）
test('a teacher sidebar lists notifications after AI settings', async () => {
  open('/')
  const nav = await screen.findByRole('navigation', { name: '主選單' })
  expect(within(within(nav).getByRole('list')).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    ['首頁', '/'],
    ['題庫', '/teach/bank'],
    ['AI 連線設定', '/teach/ai-settings'],
    ['通知中心', '/notifications'],
  ])
})

test('a student sidebar lists notifications after my dialogues', async () => {
  asStudent()
  open('/')
  const nav = await screen.findByRole('navigation', { name: '主選單' })
  expect(within(within(nav).getByRole('list')).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    ['首頁', '/'],
    ['我的練習', '/my-dialogues'],
    ['通知中心', '/notifications'],
  ])
})

test('my dialogues is marked on its own page', async () => {
  asStudent()
  open('/my-dialogues')
  expect(await screen.findByRole('link', { name: '我的練習' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: '首頁' })).not.toHaveAttribute('aria-current')
})

// M20：私人活動頁（網址還是 /learn/activities/…）由頁面告訴外框它屬於「我的練習」
function PracticeActivity() {
  useShellActive('dialogues')
  return <p>practice-activity</p>
}

test('a page can mark my dialogues even under /learn', async () => {
  asStudent()
  open('/learn/activities/a-1', <PracticeActivity />)
  expect(await screen.findByRole('link', { name: '我的練習' })).toHaveAttribute('aria-current', 'page')
  expect(screen.getByRole('link', { name: '首頁' })).not.toHaveAttribute('aria-current')
})

// P23：側欄底部的帳號按鈕在名字旁標出角色
test.each([
  ['teacher', '老師'],
  ['student', '學生'],
])('the %s account button carries its role tag', async (role, tag) => {
  serverAccount = { account_role: role }
  open('/')
  const trigger = await screen.findByRole('button', { name: '帳號選單' })
  expect(within(trigger).getByText(tag)).toBeInTheDocument()
})

// 新路由器掛的頁面在路由器內切換：整頁重載會先露出深色底與載入畫面，看起來像黑屏閃一下
test.each([
  ['/teach/courses/c-1', '首頁', '/'],
  ['/teach/courses/c-1', '題庫', '/teach/bank'],
  ['/teach/bank/store', '首頁', '/'],
])('sidebar %s → %s switches without a page load', async (url, label, target) => {
  open(url)
  // 先在 act 外等到連結出現：act 裡面等不到 /auth/me 回來後的老師側欄
  const link = await screen.findByRole('link', { name: label })
  await act(async () => { fireEvent.click(link) })
  expect(screen.getByTestId('where').textContent).toBe(target)
})

test('brand link goes home without a page load', async () => {
  open('/groups')
  await screen.findByRole('navigation', { name: '主選單' })
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: 'Socrates Classroom' })) })
  expect(screen.getByTestId('where').textContent).toBe('/')
})

test.each([
  ['/', '首頁'],
  ['/learn/courses/c-1', '首頁'],
  ['/teach/activities/a-1/edit', '首頁'],
  // 題庫只有一個入口：兩個分頁、/teach/bank 本身都標它
  ['/teach/bank', '題庫'],
  ['/teach/bank/mine', '題庫'],
  ['/teach/bank/store/', '題庫'],
  ['/teach/bank/mine?item=b-1', '題庫'],
  ['/teach/bank/store?item=trolley', '題庫'],
  ['/teacher/home?view=settings', 'AI 連線設定'],
  ['/teach/ai-settings', 'AI 連線設定'],
])('%s highlights %s', async (url, label) => {
  open(url)
  expect(await screen.findByRole('link', { name: label })).toHaveAttribute('aria-current', 'page')
})

test('shows the signed-in user and the page body', async () => {
  open('/')
  const trigger = await screen.findByRole('button', { name: '帳號選單' })
  expect(trigger).toHaveTextContent('Fizzy')
  expect(trigger).toHaveTextContent('fizzy@example.org')
  expect(screen.getByText('page-body')).toBeInTheDocument()
})

// Fizzy 11/16：側欄底部的帳號選單往右邊（側欄外）展開，不往上疊在側欄裡；收合後的頭像也一樣
test('the sidebar account menu opens to the right of the sidebar', async () => {
  open('/')
  const menu = await openAccountMenu()
  expect(menu.closest('.menu')).toHaveClass('menu--right')
  expect(menu.closest('.menu')).not.toHaveClass('menu--above')
})

test('account menu switches language', async () => {
  open('/teacher/home')
  await chooseLanguage('English')
  expect(await screen.findByRole('link', { name: 'Question bank' })).toBeInTheDocument()
  await waitFor(() => expect(api).toHaveBeenCalledWith('/account/locale', 'PUT', { locale: 'en' }))
  await waitFor(() => expect(auth.account.locale).toBe('en'))
  const menu = await openAccountMenu('Account menu')
  fireEvent.click(within(menu).getByRole('menuitem', { name: /^Language/ }))
  expect(screen.getByRole('menuitemradio', { name: 'English' })).toHaveAttribute('aria-checked', 'true')
  expect(screen.getByRole('menuitemradio', { name: '繁體中文' })).toHaveAttribute('aria-checked', 'false')
})

// 登入、驗證頁用的語言下拉也要寫回帳號，外框跟著換語言
test('changing language saves it to the account', async () => {
  open('/teacher/home', <LanguageSwitcher />)
  fireEvent.change(await screen.findByLabelText('語言'), { target: { value: 'en' } })
  await waitFor(() => expect(api).toHaveBeenCalledWith('/account/locale', 'PUT', { locale: 'en' }))
  expect(await screen.findByRole('navigation', { name: 'Main menu' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Question bank' })).toBeInTheDocument()
  await waitFor(() => expect(auth.account.locale).toBe('en'))
})

test('failed account locale update restores the server locale and explains the failure', async () => {
  jest.mocked(api).mockImplementation(async (url: string, method?: string) => {
    if (url === '/auth/me') return account()
    if (url === '/account/locale' && method === 'PUT') throw new ApiError(500, 'LOCALE_SAVE_FAILED')
    return []
  })
  open('/teacher/home')

  await chooseLanguage('Español')

  expect(await screen.findByRole('alert')).toHaveTextContent('伺服器暫時無法處理，請稍後再試。')
  expect(document.documentElement.lang).toBe('zh-Hant')
  expect(localStorage.getItem('socrates.locale')).toBe('zh-Hant')
  expect(screen.getByRole('link', { name: '題庫' })).toBeInTheDocument()
  expect(auth.account.locale).toBe('zh-Hant')
})

test('refresh after switching does not revert locale', async () => {
  open('/teacher/home')
  await chooseLanguage('English')
  await waitFor(() => expect(auth.account.locale).toBe('en'))
  await act(async () => { await auth.refresh() })
  expect(document.documentElement.lang).toBe('en')
  expect(screen.getByRole('link', { name: 'Question bank' })).toBeInTheDocument()
})

test('account menu closes on Escape and returns focus', async () => {
  open('/')
  const menu = await openAccountMenu()
  fireEvent.keyDown(menu, { key: 'Escape' })
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByRole('button', { name: '帳號選單' })).toHaveFocus()
})

test('personal settings goes to the account placeholder', async () => {
  open('/')
  const menu = await openAccountMenu()
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '個人設定' })) })
  expect(screen.getByTestId('where')).toHaveTextContent('/account')
})

test('logout from account menu goes to login', async () => {
  open('/teacher/home')
  const menu = await openAccountMenu()
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '登出' })) })
  expect(api).toHaveBeenCalledWith('/auth/logout', 'POST')
  await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/login'))
})

test('collapse is remembered', async () => {
  const first = open('/')
  const collapse = await screen.findByRole('button', { name: '收合側邊欄' })
  await act(async () => { fireEvent.click(collapse) })
  expect(localStorage.getItem('socrates.shell.collapsed')).toBe('true')
  first.unmount()

  open('/')
  expect(await screen.findByRole('button', { name: '展開側邊欄' })).toBeInTheDocument()
  const bank = screen.getByRole('link', { name: '題庫' })
  expect(bank).toHaveAttribute('title', '題庫')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '展開側邊欄' })) })
  expect(localStorage.getItem('socrates.shell.collapsed')).toBe('false')
})

test('collapse survives broken storage', async () => {
  jest.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('blocked') })
  jest.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('blocked') })
  open('/')
  const collapse = await screen.findByRole('button', { name: '收合側邊欄' })
  await act(async () => { fireEvent.click(collapse) })
  expect(screen.getByRole('button', { name: '展開側邊欄' })).toBeInTheDocument()
})

// 多人模式開著時，老師側欄在首頁下面多「分組課」（Fizzy 11/18）；關著、讀取中、學生都沒有
test('with group mode on a teacher sidebar has group classes under home', async () => {
  open('/', undefined, GROUP_MODE_ON)
  const nav = await screen.findByRole('navigation', { name: '主選單' })
  expect(within(within(nav).getByRole('list')).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
    ['首頁', '/'],
    ['分組課', '/groups'],
    ['題庫', '/teach/bank'],
    ['AI 連線設定', '/teach/ai-settings'],
    ['通知中心', '/notifications'],
  ])
})

test('while the switch is still loading there is no group classes item', async () => {
  jest.mocked(getPublicConfig).mockReturnValue(new Promise(() => undefined))
  open('/', undefined, 'fetch')
  const nav = await screen.findByRole('navigation', { name: '主選單' })
  expect(within(nav).getByRole('link', { name: '首頁' })).toBeInTheDocument()
  expect(within(nav).queryByRole('link', { name: '分組課' })).toBeNull()
})

test('a student never gets group classes, even with group mode on', async () => {
  asStudent()
  open('/', undefined, GROUP_MODE_ON)
  const nav = await screen.findByRole('navigation', { name: '主選單' })
  expect(within(nav).getByRole('link', { name: '我的練習' })).toBeInTheDocument()
  expect(within(nav).queryByRole('link', { name: '分組課' })).toBeNull()
})

test.each(['/groups', '/teacher/courses/c-1', '/teacher/home'])('%s marks group classes', async (url) => {
  open(url, undefined, GROUP_MODE_ON)
  expect(await screen.findByRole('link', { name: '分組課' })).toHaveAttribute('aria-current', 'page')
})

test.each(['/groups', '/teacher/home'])('%s highlights nothing while group mode is off', async (url) => {
  open(url)
  const nav = await screen.findByRole('navigation', { name: '主選單' })
  expect(within(nav).queryAllByRole('link').filter(link => link.getAttribute('aria-current'))).toHaveLength(0)
})

// P29：老師手機不變：頂部列＋頭像選單，選單裡只有個人設定、語言、登出（畫布 RoleTeacherPhoneMenu）
test('a teacher phone keeps the top bar and avatar menu, with no nav items', async () => {
  phone()
  open('/')
  const menu = await openAccountMenu()
  expect(screen.queryByRole('navigation', { name: '主選單' })).toBeNull()
  expect(within(menu).getAllByRole('menuitem').map(item => item.textContent?.replace(/ — .*/, '')))
    .toEqual(['個人設定', '語言', '登出'])
})

function CoursePage() {
  useShellBack('/', '首頁')
  return <p>course-page</p>
}

function FlowPage() {
  useHideShellNav()
  return <p>flow-page</p>
}

// P24：學生手機：頂部列沒有頭像；最下方底部導覽「首頁」「我」
describe('student phone', () => {
  beforeEach(() => { phone(); asStudent() })

  test('home has the brand on top, no avatar, and the bottom nav', async () => {
    open('/')
    const nav = await screen.findByRole('navigation', { name: '主選單' })
    expect(within(nav).getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')])).toEqual([
      ['首頁', '/'],
      ['我的練習', '/my-dialogues'],
      ['通知', '/notifications'],
    ])
    expect(within(nav).getByRole('link', { name: '首頁' })).toHaveAttribute('aria-current', 'page')
    expect(within(nav).getByRole('button', { name: '我' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('link', { name: 'Socrates Classroom' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '帳號選單' })).toBeNull()
  })

  test('an inner page shows back and page name on top and keeps the bottom nav', async () => {
    open('/learn/courses/c-1', <CoursePage />)
    const links = await screen.findAllByRole('link', { name: '首頁' })
    const back = links.find(link => link.closest('header'))
    expect(back).toHaveAttribute('href', '/')
    const nav = screen.getByRole('navigation', { name: '主選單' })
    expect(within(nav).getByRole('link', { name: '首頁' })).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByRole('link', { name: 'Socrates Classroom' })).toBeNull()
  })

  test('a flow page (account settings M10) hides the bottom nav and keeps the brand on top', async () => {
    open('/account/password', <FlowPage />)
    await screen.findByText('flow-page')
    expect(screen.queryByRole('navigation', { name: '主選單' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Socrates Classroom' })).toBeInTheDocument()
  })

  test('我 opens the account sheet; Escape closes it and gives focus back', async () => {
    open('/')
    const me = await screen.findByRole('button', { name: '我' })
    await act(async () => { fireEvent.click(me) })
    const sheet = screen.getByRole('dialog', { name: '帳號' })
    expect(me).toHaveAttribute('aria-expanded', 'true')
    expect(within(sheet).getByText('Fizzy')).toBeInTheDocument()
    expect(within(sheet).getByText('學生')).toBeInTheDocument()
    expect(within(sheet).getByText('fizzy@example.org')).toBeInTheDocument()
    expect(within(sheet).getAllByRole('button').map(item => item.textContent?.replace(/繁體中文$/, '')))
      .toEqual(['個人設定', '語言', '登出'])
    fireEvent.keyDown(sheet, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(me).toHaveFocus()
  })

  test('the sheet goes to personal settings and logs out', async () => {
    open('/')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '我' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '個人設定' })) })
    expect(screen.getByTestId('where')).toHaveTextContent('/account')
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '我' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登出' })) })
    expect(api).toHaveBeenCalledWith('/auth/logout', 'POST')
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/login'))
  })

  // P25：頁面內的文字輸入框取得焦點時藏起底部導覽（Android 鍵盤會把固定在底部的元素頂上來）
  test('the bottom nav hides while a text field has focus', async () => {
    open('/', <><input aria-label="課程代碼" /><input type="checkbox" aria-label="勾選" /></>)
    await screen.findByRole('navigation', { name: '主選單' })
    act(() => { screen.getByLabelText('課程代碼').focus() })
    expect(screen.queryByRole('navigation', { name: '主選單' })).toBeNull()
    act(() => { screen.getByLabelText('課程代碼').blur() })
    expect(screen.getByRole('navigation', { name: '主選單' })).toBeInTheDocument()
    act(() => { screen.getByLabelText('勾選').focus() })
    expect(screen.getByRole('navigation', { name: '主選單' })).toBeInTheDocument()
  })

  test('the bottom nav comes back when the page with the focused field goes away', async () => {
    function Joining() {
      const navigate = useNavigate()
      const { pathname } = useLocation()
      return pathname === '/'
        ? <form onSubmit={event => { event.preventDefault(); navigate('/learn/courses/c-1') }}><input aria-label="課程代碼" /><button>加入</button></form>
        : <p>course</p>
    }
    open('/', <Joining />)
    await screen.findByRole('navigation', { name: '主選單' })
    act(() => { screen.getByLabelText('課程代碼').focus() })
    expect(screen.queryByRole('navigation', { name: '主選單' })).toBeNull()
    await act(async () => { fireEvent.submit(screen.getByLabelText('課程代碼').closest('form')!) })
    expect(await screen.findByText('course')).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '主選單' })).toBeInTheDocument()
  })

  test('the sheet switches language', async () => {
    open('/')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '我' })) })
    // 畫布 S2sm：語言列右邊「繁體中文 ›」，看得出可以展開；箭頭不進可及名稱
    const row = screen.getByRole('button', { name: /^語言/ })
    expect(row.querySelector('.account-sheet__chevron')).toHaveAttribute('aria-hidden', 'true')
    expect(row).toHaveAccessibleName('語言 繁體中文')
    await act(async () => { fireEvent.click(row) })
    expect(row).toHaveAttribute('aria-expanded', 'true')
    await act(async () => { fireEvent.click(screen.getByRole('menuitemradio', { name: 'English' })) })
    await waitFor(() => expect(api).toHaveBeenCalledWith('/account/locale', 'PUT', { locale: 'en' }))
    expect(await screen.findByRole('navigation', { name: 'Main menu' })).toBeInTheDocument()
  })
})

// P27、P34：訪客的帳號面板（手機 S2gm）與帳號選單（電腦 G14）：沒有個人設定，登出先確認（G15）。
// 電腦選單照 Ken 的 G14 只有「註冊以保留紀錄」；已有帳號的登入入口在首頁的訪客卡片與註冊頁
describe('guest account', () => {
  beforeEach(() => { asGuest() })

  test('the phone sheet shows the guest tag, the date, and the two entries', async () => {
    phone()
    open('/')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '我' })) })
    const sheet = screen.getByRole('dialog', { name: '帳號' })
    expect(within(sheet).getByText('訪客')).toBeInTheDocument()
    expect(within(sheet).getByText('保留到 11/20')).toBeInTheDocument()
    expect(within(sheet).getByText('訪客只在這個瀏覽器有效；換裝置或清除瀏覽器資料後，紀錄無法找回。')).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: '個人設定' })).toBeNull()
    expect(within(sheet).getByRole('link', { name: '註冊以保留紀錄' })).toHaveAttribute('href', '/guest/register')
    expect(within(sheet).getByRole('link', { name: '已有帳號？登入' })).toHaveAttribute('href', '/guest/login')
  })

  test('a guest without an expiry date shows no date line', async () => {
    phone()
    serverAccount = { ...serverAccount, guest_expires_at: null }
    open('/')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '我' })) })
    expect(within(screen.getByRole('dialog', { name: '帳號' })).queryByText(/保留到/)).toBeNull()
  })

  test('logging out asks first: cancel stays, register first goes to the register entry', async () => {
    phone()
    open('/')
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '我' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登出' })) })
    const confirm = screen.getByRole('dialog', { name: '要登出訪客身分嗎？' })
    // 照組員 Figma 的 G15：說明一句，先註冊在上、仍要登出在下
    expect(within(confirm).getByText('登出後，這個訪客身分與紀錄將無法找回。建議先註冊，保留課程和對話。')).toBeInTheDocument()
    expect(within(confirm).getAllByRole('button').map(button => button.textContent)).toEqual(['×', '先註冊', '仍要登出'])
    expect(api).not.toHaveBeenCalledWith('/auth/logout', 'POST')
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: '關閉' })) })
    expect(screen.queryByRole('dialog', { name: '要登出訪客身分嗎？' })).toBeNull()
    expect(screen.getByTestId('where')).toHaveTextContent('/')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '我' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '登出' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '先註冊' })) })
    expect(screen.getByTestId('where')).toHaveTextContent('/guest/register')
    expect(api).not.toHaveBeenCalledWith('/auth/logout', 'POST')
  })

  test('logging out anyway ends the guest session', async () => {
    open('/')
    const menu = await openAccountMenu()
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '登出' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '仍要登出' })) })
    expect(api).toHaveBeenCalledWith('/auth/logout', 'POST')
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/login'))
  })

  test('the desktop menu offers register instead of personal settings', async () => {
    open('/')
    const trigger = await screen.findByRole('button', { name: '帳號選單' })
    expect(within(trigger).getByText('訪客')).toBeInTheDocument()
    const menu = await openAccountMenu()
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent?.replace(/ — .*/, '')))
      .toEqual(['註冊以保留紀錄', '語言', '登出'])
    expect(screen.getAllByText('保留到 11/20').length).toBeGreaterThan(0)
    await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '註冊以保留紀錄' })) })
    expect(screen.getByTestId('where')).toHaveTextContent('/guest/register')
  })
})

test('legacy teacher page renders without its own sidebar', async () => {
  open('/teacher/home', <TeacherShell active="bank"><p>bank-body</p></TeacherShell>)
  expect(await screen.findByText('bank-body')).toBeInTheDocument()
  expect(document.querySelector('nav[aria-label="教師端"]')).toBeNull()
  expect(screen.getAllByRole('navigation')).toHaveLength(1)
})

test('a teacher page outside the shell keeps its own sidebar', () => {
  render(<MemoryRouter><TeacherShell active="bank"><p>bank-body</p></TeacherShell></MemoryRouter>)
  expect(document.querySelector('nav[aria-label="教師端"]')).not.toBeNull()
})

describe('the desktop pet follows the admin switch', () => {
  beforeEach(() => {
    localStorage.setItem('socrates.desktopPet.enabled:u-1', 'true')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('pointer: fine'), media: query, onchange: null, addListener() {}, removeListener() {},
        addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
      }),
    })
  })

  test('shows the pet when the admin has it on', async () => {
    open('/my-dialogues', undefined, { group_mode: false, desktop_pet: true })
    expect(await screen.findByRole('button', { name: /^桌寵/ })).toBeInTheDocument()
  })

  test('shows no pet when the admin has it off, even if the user turned it on', async () => {
    open('/my-dialogues', undefined, { group_mode: false, desktop_pet: false })
    expect(await screen.findByText('page-body')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^桌寵/ })).not.toBeInTheDocument()
  })
})

test('a teacher on a zoomed computer keeps the side nav, folded to icons without changing the saved choice', async () => {
  localStorage.removeItem('socrates.shell.collapsed')
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('max-width: 767px') || query === '(hover: hover) and (pointer: fine)', media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }) })
  const { container } = open('/')
  await waitFor(() => expect(container.querySelector('.app-shell__nav a[href="/teach/ai-settings"]')).toBeInTheDocument())
  expect(container.querySelector('.app-shell')).toHaveClass('app-shell--collapsed')
  fireEvent.click(container.querySelector('.app-shell__collapse') as HTMLElement)
  expect(container.querySelector('.app-shell')).not.toHaveClass('app-shell--collapsed')
  expect(localStorage.getItem('socrates.shell.collapsed')).toBeNull()
})
