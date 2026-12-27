// 換頁不用 React.startTransition（React Router 7 預設會用），維持升級前的行為：
// - 登出時 account 清空會比 navigate('/login') 先 render，RequireAuth 搶先導去 /login?next=<原頁>
//   （routes.test、GuestFlows.test 會抓到）。要改成 true 得先處理登出順序。
// - 頁面還沒載入完時會停在舊畫面，不顯示載入中。
// 測試裡的 MemoryRouter／BrowserRouter 由 setupTests.ts 預設套用同一組設定。
export const ROUTER_OPTIONS = { useTransitions: false } as const
