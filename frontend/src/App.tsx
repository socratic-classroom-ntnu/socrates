import { useEffect } from 'react'
import { BrowserRouter, useLocation } from 'react-router-dom'
// loadRest 要排在其他帶樣式的 import 前面：完整樣式表的順序照 import 走（styleOrder.test.ts）
import { loadRest, useRest } from './app/loadRest'
import { isLoginOnly } from './app/loginPath'
import { DocumentTitle } from './app/documentTitle'
import { ROUTER_OPTIONS } from './app/routerOptions'
import { AuthProvider } from './features/auth/AuthContext'
import { PublicConfigProvider } from './shared/publicConfig'
import { ChunkErrorBoundary } from './app/ChunkErrorBoundary'
import { LoginPage } from './features/auth/LoginPage'
import { LoadingScreen } from './features/auth/RequireAuth'
import { HomePage } from './app/homePage'
import { downloadAfterForm, loadRestWhenHere } from './app/downloadAfterForm'

const formShown = () => { void downloadAfterForm() }
// 其餘的那份要先掛上樣式表，再 import 首頁（首頁的 CSS 才會排在後面）
const loginSubmitted = () => {
  void loadRestWhenHere('auto').then(ready => ready ? HomePage.preload() : undefined)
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
      {login ? <LoginPage onShown={formShown} onSubmitLogin={loginSubmitted} /> : module ? <module.AppRoutes /> : waiting}
    </ChunkErrorBoundary>
    {module && <module.Extras />}
  </>
}

// 整個前端只有這一個路由器：課程頁、分組課與示範頁都掛在 src/app/routes.tsx。
export default function App() {
  return <BrowserRouter {...ROUTER_OPTIONS}>
    <DocumentTitle />
    <AuthProvider>
      <PublicConfigProvider>
        <Screens />
      </PublicConfigProvider>
    </AuthProvider>
  </BrowserRouter>
}
