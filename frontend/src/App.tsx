import { BrowserRouter } from 'react-router-dom'
import { AppRoutes } from './app/routes'
import { DocumentTitle } from './app/documentTitle'
import { ROUTER_FUTURE } from './app/routerFuture'
import { SessionSwitchedBanner } from './features/auth/SessionSwitchedBanner'
import { DevConsole } from './features/dev-console/DevConsole'
import { AuthProvider } from './features/auth/AuthContext'
import { FeedbackLayer } from './features/feedback/FeedbackLayer'
import { PublicConfigProvider } from './shared/publicConfig'
import { StudentDesktopTour } from './app/StudentDesktopTour'
import { TeacherDesktopTour } from './app/TeacherDesktopTour'
import { StudentPhoneTour } from './app/StudentPhoneTour'

// 整個前端只有這一個路由器：課程頁、分組課與示範頁都掛在 src/app/routes.tsx。
// DevConsole 只在後端 debug_mode 為 true 時出現；它讀 PublicConfigProvider 的那一份，所以要放在 Provider 裡面。
// 意見回饋按鈕掛在路由旁邊而不是 AppShell 裡：登入前的頁面也要有（意見回饋 spec P13）。
// 「身分已切換」的提示也掛在這裡：任何頁面（含登入頁）都可能遇到別的分頁換帳號。
export default function App() {
  return <BrowserRouter future={ROUTER_FUTURE}>
    <DocumentTitle />
    <AuthProvider>
      <PublicConfigProvider>
        <AppRoutes />
        <StudentDesktopTour />
        <StudentPhoneTour />
        <TeacherDesktopTour />
        <FeedbackLayer />
        <SessionSwitchedBanner />
        <DevConsole />
      </PublicConfigProvider>
    </AuthProvider>
  </BrowserRouter>
}
