import { type ReactNode, type SyntheticEvent, Suspense, useEffect, useRef, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { useT } from '../i18n/useT'
import '../styles/app-shell.css'
import { useAuth } from '../features/auth/AuthContext'
import { Avatar } from '../components/Avatar'
import { BottomNav } from '../ui'
import { AccountMenu, type NavEntry } from './AccountMenu'
import { AccountSheet } from './AccountSheet'
import { useLogout } from './accountSummary'
import { InsideAppShell, ShellActiveContext, ShellBackContext, ShellNavHiddenContext, type ShellActive, type ShellBack } from '../shared/shellContext'
import { useFeatures } from '../shared/publicConfig'
import { useIsPhone, useNeedsComputer } from '../shared/useIsPhone'
import { avatarSrc } from '../contract/accountClient'
import { ChunkErrorBoundary } from './ChunkErrorBoundary'
import { NotificationBell } from '../features/notifications/NotificationBell'
import { NotificationLayer } from '../features/notifications/NotificationLayer'
import { useNotifications } from '../features/notifications/NotificationsProvider'
import { preloadHref, preloadWhenIdle, yieldToOpened } from './preloadPages'
import { prefetchCourse, prefetchPage } from '../contract/prefetch'

type NavKey = 'home' | 'dialogues' | 'groups' | 'bank' | 'settings' | 'notifications' | 'admin'

const icon = (path: ReactNode) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{path}</svg>

// 側欄只連新路由器的頁面，在路由器內切換；整頁重載會先露出深色底與載入畫面，看起來像黑屏閃一下。
const ITEMS: { key: NavKey; href: string; icon: ReactNode }[] = [
  { key: 'home', href: '/', icon: icon(<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />) },
  { key: 'dialogues', href: '/my-dialogues', icon: icon(<><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></>) },
  { key: 'groups', href: '/groups', icon: icon(<><circle cx="9" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M3 20a6 6 0 0 1 12 0M14 20a4.5 4.5 0 0 1 7-3.7" /></>) },
  // 題庫（我的題目＋題庫商店）只有一個入口：/teach/bank 依有沒有自己的題目決定先開哪個分頁
  { key: 'bank', href: '/teach/bank', icon: icon(<path d="M4 4v16M9 4v16M14 4l5 16" />) },
  { key: 'settings', href: '/teach/ai-settings', icon: icon(<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></>) },
  { key: 'notifications', href: '/notifications', icon: <NotificationBell /> },
]

// 帳號只有一個角色（P22）：側欄依角色。「分組課」只給老師，而且要多人模式開著（後台開關，Fizzy 11/18）；
// 開關還沒讀到或讀取失敗都不顯示，跟 GroupModeGate 一致。學生進分組教室靠加入碼或連結，沒有入口。
// 訪客的角色一律是學生，側欄跟學生一樣：「我的對話」點進去是註冊後才能使用的說明頁。
const NAV_BY_ROLE: Record<'student' | 'teacher', NavKey[]> = {
  student: ['home', 'dialogues', 'notifications'],
  teacher: ['home', 'groups', 'bank', 'settings', 'notifications'],
}

const ADMIN_ICON = icon(<><path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></>)

const COLLAPSED_KEY = 'socrates.shell.collapsed'

function readCollapsed(): boolean {
  try { return localStorage.getItem(COLLAPSED_KEY) === 'true' } catch { return false }
}

function writeCollapsed(value: boolean): void {
  try { localStorage.setItem(COLLAPSED_KEY, String(value)) } catch { /* per-viewer convenience only */ }
}

export function activeItem(pathname: string, search: string): NavKey | null {
  if (/^\/admin(\/|$)/.test(pathname)) return 'admin'
  if (/^\/my-dialogues\/?$/.test(pathname)) return 'dialogues'
  if (/^\/notifications\/?$/.test(pathname)) return 'notifications'
  if (/^\/teach\/ai-settings\/?$/.test(pathname)) return 'settings'
  // 題庫（兩個分頁都算）也在 /teach/ 底下：要在下一條「/teach/ 一律算首頁」之前認出來
  if (/^\/teach\/bank(\/(mine|store))?\/?$/.test(pathname)) return 'bank'
  if (pathname === '/' || pathname.startsWith('/learn/') || pathname.startsWith('/teach/')) return 'home'
  if (/^\/groups\/?$/.test(pathname) || pathname.startsWith('/teacher/courses/')) return 'groups'
  if (/^\/teacher\/home\/?$/.test(pathname)) {
    // 沒有 ?view= 的舊教師首頁就是多人課程首頁
    const view = new URLSearchParams(search).get('view')
    return view === 'settings' ? view : 'groups'
  }
  return null
}

/** children：不經路由、直接包一頁進外框（跨角色說明頁）；沒有就是路由的 Outlet。 */
export function AppShell({ children }: { children?: ReactNode } = {}) {
  const { t } = useT('shell')
  const { account } = useAuth()
  const hasUnread = useNotifications()?.hasUnread ?? false
  const { pathname, search } = useLocation()
  const narrow = useIsPhone()
  const needsComputer = useNeedsComputer()
  const [wideCollapsed, setCollapsed] = useState(readCollapsed)
  const [narrowOpen, setNarrowOpen] = useState(false)
  const [back, setBack] = useState<ShellBack>(null)
  const [navHidden, setNavHidden] = useState(false)
  // 直接包進來的一頁（跨角色說明頁）不屬於任何導覽項目，不標目前頁
  // 頁面宣告的優先（例如我的對話的私人活動頁），否則依網址
  const [declared, setDeclared] = useState<ShellActive>(null)
  const active = children ? null : declared ?? activeItem(pathname, search)
  const { status: featuresStatus, features } = useFeatures()
  const role = account?.account_role === 'teacher' ? 'teacher' : 'student'
  // 老師在放大或縮窄的電腦上照用側欄（頂部列沒有題庫、AI 設定），先收成一排圖示，把寬度留給內容
  const phone = role === 'teacher' ? needsComputer : narrow
  const collapsed = narrow ? !narrowOpen : wideCollapsed
  const groupsOpen = featuresStatus === 'ready' && features.group_mode
  const navItems: NavEntry[] = ITEMS
    .filter(item => NAV_BY_ROLE[role].includes(item.key) && (item.key !== 'groups' || groupsOpen))
    .map(item => ({ key: item.key, label: t(`nav.${item.key}`), href: item.href, icon: item.icon }))
  // 平台管理員（老師或學生都可能）在一般項目下方多一個「後台」（Figma AD1、AD2；手機不加，後台只做電腦版）
  if (account?.is_admin) navItems.push({ key: 'admin', label: t('nav.admin'), href: '/admin', icon: ADMIN_ICON, separated: true })

  // 換頁就重新等畫面閒下來，新頁面的資料先抓
  // 訪客的「我的練習」沒有清單可讀
  const guest = account?.kind === 'guest'
  const idleHrefs = navItems.map(item => item.href).filter(href => href !== '/admin' && !(guest && href === '/my-dialogues')).join(' ')
  // 老師手機版沒有側欄，不先抓資料
  const idleData = role === 'student' || !phone
  useEffect(() => yieldToOpened(pathname), [pathname])
  useEffect(() => preloadWhenIdle(role, idleHrefs.split(' '), idleData), [role, idleHrefs, idleData, pathname])

  function preload(href: string) {
    preloadHref(href)
    if (!(guest && href === '/my-dialogues')) void prefetchPage(href, true)
  }

  // 內容區裡通往某一門課的連結（首頁課程卡、麵包屑），學生還有活動卡和「我的練習」：滑到、聚焦或按下就先抓
  function aheadOfLink(event: SyntheticEvent) {
    const href = (event.target as Element).closest('a')?.getAttribute('href') ?? ''
    const course = (role === 'teacher' ? /^\/teach\/courses\/([^/?#]+)$/ : /^\/learn\/courses\/([^/?#]+)$/).exec(href)
    const activity = role === 'student' ? /^\/learn\/activities\/([^/?#]+)$/.exec(href) : null
    if (course) prefetchCourse(course[1], role)
    // 活動只抓頁面檔：GET /solo/activities/{id} 會寫入（情境換成學生的語言），沒打開不能讀
    else if (!activity && (role !== 'student' || href !== '/my-dialogues')) return
    preload(href)
  }

  function toggleCollapsed() {
    if (narrow) return setNarrowOpen(open => !open)
    setCollapsed(value => { writeCollapsed(!value); return !value })
  }

  const content = <div className="app-shell__content" id="app-content" onPointerOver={aheadOfLink} onPointerDown={aheadOfLink} onFocus={aheadOfLink}>
    <ShellActiveContext.Provider value={setDeclared}>
    <ShellBackContext.Provider value={setBack}>
    <ShellNavHiddenContext.Provider value={setNavHidden}>
      <InsideAppShell.Provider value={true}>
        {/* 按需載入的頁面第一次載入時只有內容區換成載入中，側欄、上方列留著（AppRoutes 外層的 Suspense 會把整個外框藏起來） */}
        <ChunkErrorBoundary resetKey={pathname}>
          <Suspense fallback={<ContentLoading />}>{children ?? <Outlet />}</Suspense>
        </ChunkErrorBoundary>
      </InsideAppShell.Provider>
    </ShellNavHiddenContext.Provider>
    </ShellBackContext.Provider>
    </ShellActiveContext.Provider>
    <NotificationLayer />
  </div>

  if (phone) {
    // 頂部列：內頁是「返回＋頁名」，其他頁是標誌（S5m）
    const top = back
      ? <Link className="app-shell__back" to={back.to}><span aria-hidden="true">‹</span>{back.label}</Link>
      : <Link className="app-shell__brand" to="/"><span className="app-shell__mark" aria-hidden="true">問</span>{t('common:brand')}</Link>
    // 老師手機不變（P29）：頂部列＋頭像選單；畫布 RoleTeacherPhoneMenu 的選單裡沒有導覽項目
    if (role === 'teacher') {
      return <div className="app-shell app-shell--phone">
        <a className="app-shell__skip" href="#app-content">{t('skip')}</a>
        <header className="app-shell__topbar">{top}<AccountMenu variant="topbar" /></header>
        {content}
      </div>
    }
    return (
      <StudentPhoneShell
        top={top}
        active={active}
        name={account?.display_name || account?.username || ''}
        avatarUrl={avatarSrc(account)}
        hasUnread={hasUnread}
        navHidden={navHidden}
        preload={preload}
      >
        {content}
      </StudentPhoneShell>
    )
  }

  return <div className={'app-shell' + (collapsed ? ' app-shell--collapsed' : '')}>
    <a className="app-shell__skip" href="#app-content">{t('skip')}</a>
    <nav className="app-shell__nav" aria-label={t('nav.label')}>
      <Link className="app-shell__brand" to="/" aria-label={collapsed ? t('common:brand') : undefined}>
        <span className="app-shell__mark" aria-hidden="true">問</span>
        {!collapsed && t('common:brand')}
      </Link>
      <ul className="app-shell__items">
        {navItems.map(item => {
          const unread = item.key === 'notifications' && hasUnread
          const props = {
            'aria-current': active === item.key ? 'page' as const : undefined,
            'aria-label': unread ? `${item.label} ${t('nav.unread')}` : collapsed ? item.label : undefined,
            title: collapsed ? item.label : undefined,
          }
          const body = <>{item.icon}{!collapsed && item.label}
            {unread && <span className="app-shell__unread" aria-hidden="true" />}
          </>
          return <li key={item.key} className={item.separated ? 'app-shell__separated' : undefined}>
            <Link to={item.href} {...props} onPointerEnter={() => preload(item.href)} onFocus={() => preload(item.href)} onPointerDown={() => preload(item.href)}>{body}</Link>
          </li>
        })}
      </ul>
      <div className="app-shell__footer">
        <AccountMenu variant={collapsed ? 'collapsed' : 'sidebar'} />
        <button
          type="button"
          className="app-shell__collapse"
          onClick={toggleCollapsed}
          aria-label={collapsed ? t('expand') : undefined}
          title={collapsed ? t('expand') : undefined}
        >
          {icon(collapsed ? <path d="M4 6h16M4 12h10M4 18h16M17 9l3 3-3 3" /> : <path d="M4 6h16M10 12h10M4 18h16M7 9l-3 3 3 3" />)}
          {!collapsed && t('collapse')}
        </button>
      </div>
    </nav>
    {content}
  </div>
}

function ContentLoading() {
  const { t } = useT('common')
  return <div className="app-shell__loading" aria-busy="true"><div className="app-shell__loading-pulse" /><span className="sr-only">{t('loading')}</span></div>
}

/**
 * 學生手機（P24–P26）：頂部列沒有頭像；最下方是首頁、我的對話、通知、我。
 * 頭像移到「我」，點了從下方滑出帳號面板。對話頁不在外框裡，所以沒有底部導覽。
 */
function StudentPhoneShell({
  top,
  active,
  name,
  avatarUrl,
  hasUnread,
  navHidden,
  preload,
  children,
}: {
  top: ReactNode
  active: NavKey | null
  name: string
  avatarUrl?: string
  hasUnread: boolean
  navHidden: boolean
  preload(href: string): void
  children: ReactNode
}) {
  const { t } = useT('shell')
  const [sheet, setSheet] = useState(false)
  const logout = useLogout()
  const typing = useTyping()
  const me = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  // 面板關掉後焦點回到「我」：Dialog 會還給打開它時的焦點，但 iOS Safari 點按鈕不會讓按鈕取得焦點
  useEffect(() => {
    if (wasOpen.current && !sheet && !logout.confirm) me.current?.focus()
    wasOpen.current = sheet
  }, [sheet, logout.confirm])
  return <div className={'app-shell app-shell--phone' + (navHidden ? '' : ' app-shell--bottom-nav')}>
    <a className="app-shell__skip" href="#app-content">{t('skip')}</a>
    <header className="app-shell__topbar">{top}</header>
    {children}
    {!typing && !navHidden && <BottomNav label={t('nav.label')} className="app-shell__bottom-nav" items={[
      { key: 'home', label: t('nav.home'), icon: ITEMS[0].icon, to: '/', current: active === 'home', onPreload: () => preload('/') },
      { key: 'dialogues', label: t('nav.dialogues'), icon: ITEMS[1].icon, to: '/my-dialogues', current: active === 'dialogues', onPreload: () => preload('/my-dialogues') },
      { key: 'notifications', label: t('nav.notificationsShort'), icon: <NotificationBell mobile />, to: '/notifications', current: active === 'notifications', onPreload: () => preload('/notifications'), dotLabel: hasUnread ? t('nav.unread') : undefined },
      { key: 'me', label: t('nav.me'), icon: <Avatar name={name} src={avatarUrl} />, onSelect: () => setSheet(open => !open), expanded: sheet, buttonRef: me },
    ]} />}
    {sheet && <AccountSheet onClose={() => setSheet(false)} onLogout={logout.request} />}
    {logout.confirm}
  </div>
}

const NOT_TYPED = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image'])

/** 頁面內的文字輸入框有焦點時為 true：底部導覽這時藏起來，Android 鍵盤會把固定在底部的元素頂上來（P25）。 */
function isText(target: EventTarget | null): boolean {
  return target instanceof HTMLTextAreaElement
    || (target instanceof HTMLInputElement && !NOT_TYPED.has(target.type))
    || (target instanceof HTMLElement && target.isContentEditable)
}

function useTyping(): boolean {
  const [typing, setTyping] = useState(false)
  const { pathname } = useLocation()
  // 換頁時聚焦中的欄位直接被移除，瀏覽器不一定會發 focusout：換頁後重新看一次焦點在哪
  useEffect(() => { setTyping(isText(document.activeElement)) }, [pathname])
  useEffect(() => {
    const onIn = (event: FocusEvent) => setTyping(isText(event.target))
    const onOut = () => setTyping(false)
    document.addEventListener('focusin', onIn)
    document.addEventListener('focusout', onOut)
    return () => {
      document.removeEventListener('focusin', onIn)
      document.removeEventListener('focusout', onOut)
    }
  }, [])
  return typing
}
