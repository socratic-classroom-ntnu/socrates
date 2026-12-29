// 登入頁以外的一切：loadRest.ts 動態載入。import 的順序決定樣式表的順序（styleOrder.test.ts）。
import { AppRoutes } from './routes'
import { SessionSwitchedBanner } from '../features/auth/SessionSwitchedBanner'
import { StaleLanguageBanner } from '../features/auth/StaleLanguageBanner'
import { FeedbackLayer } from '../features/feedback/FeedbackLayer'
import { DevConsole } from '../features/dev-console/DevConsole'

export { AppRoutes }

// 意見回饋按鈕掛在路由旁邊而不是 AppShell 裡：登入前的頁面也要有（意見回饋 spec P13）。
// 「身分已切換」的提示也掛在這裡：任何頁面（含登入頁）都可能遇到別的分頁換帳號。
// DevConsole 只在後端 debug_mode 為 true 時出現。
export function Extras() {
  return <>
    <FeedbackLayer />
    <SessionSwitchedBanner />
    <StaleLanguageBanner />
    <DevConsole />
  </>
}
