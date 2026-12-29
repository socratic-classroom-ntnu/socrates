import { useState } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useShellBack } from '../../../shared/shellContext'
import { useNeedsComputer } from '../../../shared/useIsPhone'
import { useT } from '../../../i18n/useT'
import { ComingSoonPage } from '../../../components/ComingSoonPage'

// 教師端不做手機版（Fizzy 決定）：手機上所有 /teach/... 都換成 S4m，頁面本身不 render、不發請求。
// 用滑鼠的電腦不算手機，放大到 200% 或視窗縮窄都照常顯示。平板轉向時已經開著的那一頁只藏起來，
// 轉回來就原樣回來，正在編輯的內容不會不見。
export function TeacherDesktopOnly() {
  const phone = useNeedsComputer()
  const { pathname } = useLocation()
  // 最後一次在電腦寬度顯示的頁；手機寬度下換到別頁就不算開過，照樣不 render
  const [opened, setOpened] = useState(phone ? null : pathname)
  if (!phone && opened !== pathname) setOpened(pathname)
  return <>
    {phone && <TeacherPhoneUnsupported />}
    {(!phone || opened === pathname) && <div style={{ display: phone ? 'none' : 'contents' }}><Outlet /></div>}
  </>
}

function TeacherPhoneUnsupported() {
  const { t } = useT('teach')
  // 頂部列回首頁：這一頁不載入課程資料，首頁也已經沒有「我教的課」分頁
  useShellBack('/', t('shell:nav.home'))
  return <ComingSoonPage
    illustration="desktopOnly"
    title={t('phone.title')}
    body={t('phone.body')}
    backTo="/"
    backLabel={t('phone.back')}
  />
}

/** /teach/create-course: computers open the T1 drawer on the home page; phones never get here (S4m). */
export function CreateCourseRedirect() {
  return <Navigate to="/?tab=teach&create=1" replace />
}
