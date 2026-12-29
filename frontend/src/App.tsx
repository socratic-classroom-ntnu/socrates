import { useEffect } from 'react'
import { BrowserRouter, useLocation } from 'react-router-dom'
// loadRest 要排在其他帶樣式的 import 前面：完整樣式表的順序照 import 走（styleOrder.test.ts）
import { loadRest, useRest } from './app/loadRest'
import { isLoginOnly } from './app/loginPath'
import { DocumentTitle } from './app/documentTitle'
import { ScrollToTop } from './app/ScrollToTop'
import { ROUTER_OPTIONS } from './app/routerOptions'
import { AuthProvider } from './features/auth/AuthContext'
import { PublicConfigProvider } from './shared/publicConfig'
import { ChunkErrorBoundary } from './app/ChunkErrorBoundary'
import { LoginPage } from './features/auth/LoginPage'
import { LoadingScreen } from './features/auth/RequireAuth'
import { HomePage } from './app/homePage'
import { downloadAfterForm, loadRestWhenHere } from './app/downloadAfterForm'
import { HOME, preloadPage, preloadTeacherSidePages } from './app/preloadPages'
import { needsComputerNow } from './shared/useIsPhone'

const formShown = () => { void downloadAfterForm() }
// 其餘的那份要先掛上樣式表，再 import 首頁（首頁的 CSS 才會排在後面）。首頁檔也先用 fetch 抓到了才 import()，
// 理由同 loadRestWhenHere：抓不到時 import() 會整頁重新整理，清掉打好的帳號密碼
const loginSubmitted = () => {
  void Promise.all([loadRestWhenHere('auto'), preloadPage(HOME, 'auto')])
    .then(([ready, files]) => ready && !files.includes(false) ? HomePage.preload() : undefined)
}
// 老師常一進首頁就點題庫或 AI 設定：首頁一到就抓，不等畫面閒下來。手機版沒有側欄，不抓。
// 帳號還沒有語言偏好時只抓檔案：緊接著寫入語言會清掉快取，寫入前讀到的文字也可能不是那個語言
const signedIn = (account: { account_role?: string; verified?: boolean; locale?: string | null }) => {
  if (account.account_role === 'teacher' && account.verified && !needsComputerNow()) preloadTeacherSidePages(Boolean(account.locale))
}

function Failed({ error }: { error: unknown }): never {
  throw error
}

// 登入頁只用第一包；其他網址等 app/rest.tsx（整個路由表）。登入頁上的 LoginPage 在其餘的到了之後不重新掛載。
function Screens() {
  const { pathname, search } = useLocation()
  const login = isLoginOnly(pathname, search)
  const { module, error } = useRest()
  useEffect(() => {
    if (!login) void loadRest().catch(() => undefined)
  }, [login])
  const waiting = error ? <Failed error={error} /> : <LoadingScreen />
  return <>
    <ChunkErrorBoundary resetKey={pathname}>
      {login ? <LoginPage onShown={formShown} onSubmitLogin={loginSubmitted} onSignedIn={signedIn} /> : module ? <module.AppRoutes /> : waiting}
    </ChunkErrorBoundary>
    {module && <module.Extras />}
  </>
}

// 整個前端只有這一個路由器：課程頁、分組課與示範頁都掛在 src/app/routes.tsx。
export default function App() {
  return <BrowserRouter {...ROUTER_OPTIONS}>
    <DocumentTitle />
    <ScrollToTop />
    <AuthProvider>
      <PublicConfigProvider>
        <Screens />
      </PublicConfigProvider>
    </AuthProvider>
  </BrowserRouter>
}
