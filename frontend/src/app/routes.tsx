import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
// 分組課的頁面先 import：它們帶進的全域樣式要排在外框與課程頁的 CSS 前面，後者才蓋得過。
// 下面課程頁的 import 照搬來之前的順序排，課程與外框的樣式表之間才會照原本的順序疊。順序由 app/styleOrder.test.ts 守住。
import {
  LegacyClassroomRoute,
  LegacyTeacherCourseRoute,
  LegacyTeacherRoute,
} from './legacyRoutes'
// 元件庫的樣式（CSS Modules，還沒進 @layer，D20）在所有課程頁之前載入一次，頁面傳進去的 className 才蓋得過；順序由 styleOrder.test.ts 守住
import '../ui'
import { NotFoundPage } from '../components/ComingSoonPage'
import '../styles/dialog.css'
import '../ui/Button/Button.module.css'
import '../ui/IconButton/IconButton.module.css'
import '../ui/Field/Field.module.css'
import '../ui/FormError/FormError.module.css'
import '../ui/StatusPill/StatusPill.module.css'
import '../ui/Chip/Chip.module.css'
import '../ui/CopyButton/CopyButton.module.css'
import '../ui/PasswordInput/PasswordInput.module.css'
import '../ui/Select/Select.module.css'
import '../ui/QrCode/QrCode.module.css'
import '../ui/BottomNav/BottomNav.module.css'
import '../ui/RadioCards/RadioCards.module.css'
import '../ui/VoiceConnectionFields/VoiceConnectionFields.module.css'
import '../styles/teach.css'
import '../features/course/scan/ScanButton.module.css'
import '../styles/home.css'
import '../styles/join.css'
import '../components/TranslatedText.module.css'
import '../styles/learn.css'
import '../styles/solo.css'
import '../features/solo-activity/ScenarioWait.module.css'
import '../features/solo-activity/ScenarioText.module.css'
import '../features/solo-activity/materials/Materials.module.css'
import '../styles/menu.css'
import '../features/course/translations/TranslationsCard.module.css'
import '../features/course/teach/CourseSettingsPanel.module.css'
import '../features/course/teach/CourseStudentsPanel.module.css'
import '../styles/teacher-live.css'
import '../features/course/practice/MyDialogues.module.css'
// 以下重型教師頁改為動態載入，但保留全域樣式表的靜態 import 順序，確保與 styleOrder.test.ts 一致。
import '../styles/teacher-analysis.css'
import '../styles/teacher-transcript.css'
import '../styles/date-time-field.css'
import '../styles/editor.css'
import { CreateCourseRedirect, TeacherDesktopOnly } from '../features/course/teach/TeacherDesktopOnly'
import { GuestJoinPage } from '../features/auth/GuestJoinPage'
import { GuestLoginPage, GuestUpgradePage } from '../features/auth/GuestAccountPages'
import { LoginPage } from '../features/auth/LoginPage'
import { VerifyPage } from '../features/auth/VerifyPage'
import { AppShell } from './AppShell'
import { ChunkErrorBoundary } from './ChunkErrorBoundary'
import { LoadingScreen, RequireAuth } from '../features/auth/RequireAuth'
import { DemoSurface } from './DemoSurface'
import { nextParam } from '../shared/next'
import { HomePage } from './homePage'
import { preloadHome } from './preloadPages'
import { RoleGate } from './RoleGate'
// 後台用 src/ui 元件：要在 import '../ui' 與課程頁之後（styleOrder.test.ts）
import { AdminGate } from '../features/admin/AdminGate'
import { GroupModeGate } from '../shared/GroupModeGate'
import { NotificationsProvider } from '../features/notifications/NotificationsProvider'

// 登入頁用不到的頁面採 React.lazy 拆包，縮減初始 JS bundle；樣式表仍在上面靜態 import（順序不變），登入後由 preloadPages.ts 先下載。
const JoinActivityPage = lazy(() =>
  import('../features/course/join/JoinActivityPage').then(m => ({ default: m.JoinActivityPage })),
)
const JoinCoursePage = lazy(() =>
  import('../features/course/join/JoinCoursePage').then(m => ({ default: m.JoinCoursePage })),
)
const StudentCoursePage = lazy(() =>
  import('../features/course/learn/StudentCoursePage').then(m => ({ default: m.StudentCoursePage })),
)
const SoloActivityPage = lazy(() =>
  import('../features/solo-activity/SoloActivityPage').then(m => ({ default: m.SoloActivityPage })),
)
const SoloDialoguePage = lazy(() =>
  import('../features/solo-activity/SoloDialoguePage').then(m => ({ default: m.SoloDialoguePage })),
)
const TeacherCoursePage = lazy(() =>
  import('../features/course/teach/TeacherCoursePage').then(m => ({ default: m.TeacherCoursePage })),
)
const MyDialoguesPage = lazy(() =>
  import('../features/course/practice/MyDialoguesPage').then(m => ({ default: m.MyDialoguesPage })),
)
const ActivityFormModal = lazy(() =>
  import('../features/authoring/activity-form/ActivityFormModal').then(m => ({ default: m.ActivityFormModal })),
)
const Danmaku = lazy(() => import('../features/danmaku/Danmaku'))
const GroupResult = lazy(() =>
  import('../features/group-dialogue/GroupResult').then(m => ({ default: m.GroupResult })),
)
const PollResult = lazy(() =>
  import('../features/group-dialogue/PollResult').then(m => ({ default: m.PollResult })),
)
const QuestionBank = lazy(() => import('../features/question-bank/QuestionBank'))
const WaitingRoom = lazy(() =>
  import('../features/student-classroom/WaitingRoom').then(m => ({ default: m.WaitingRoom })),
)
const GroupsPage = lazy(() =>
  import('../features/student-classroom/GroupsPage').then(m => ({ default: m.GroupsPage })),
)
const ScanPage = lazy(() =>
  import('../features/course/scan/ScanPage').then(m => ({ default: m.ScanPage })),
)
const TeacherAnalysisPage = lazy(() =>
  import('../features/course/teach/TeacherAnalysisPage').then(m => ({ default: m.TeacherAnalysisPage })),
)
const TeacherLivePage = lazy(() =>
  import('../features/course/teach/TeacherLivePage').then(m => ({ default: m.TeacherLivePage })),
)
const TeacherTranscriptPage = lazy(() =>
  import('../features/course/teach/transcript/TeacherTranscriptPage').then(m => ({ default: m.TeacherTranscriptPage })),
)
const ActivityEditorPage = lazy(() =>
  import('../features/course/teach/editor/ActivityEditorPage').then(m => ({ default: m.ActivityEditorPage })),
)
const ActivityProjectorPage = lazy(() =>
  import('../features/course/teach/ProjectorPages').then(m => ({ default: m.ActivityProjectorPage })),
)
const CourseProjectorPage = lazy(() =>
  import('../features/course/teach/ProjectorPages').then(m => ({ default: m.CourseProjectorPage })),
)
const AIConnectionPage = lazy(() =>
  import('../features/ai-settings/AIConnectionPage').then(m => ({ default: m.AIConnectionPage })),
)
const AdminPage = lazy(() =>
  import('../features/admin/AdminPage').then(m => ({ default: m.AdminPage })),
)
const AccountSettingsPage = lazy(() =>
  import('../features/account/AccountSettingsPage').then(m => ({ default: m.AccountSettingsPage })),
)
const AccountSubpage = lazy(() =>
  import('../features/account/AccountSubpage').then(m => ({ default: m.AccountSubpage })),
)
const NotificationsPage = lazy(() =>
  import('../features/notifications/NotificationsPage').then(m => ({ default: m.NotificationsPage })),
)
const BankPage = lazy(() =>
  import('../features/course/bank/BankPage').then(m => ({ default: m.BankPage })),
)
const BankIndexRedirect = lazy(() =>
  import('../features/course/bank/BankPage').then(m => ({ default: m.BankIndexRedirect })),
)
const TrialPage = lazy(() =>
  import('../features/course/bank/TrialPage').then(m => ({ default: m.TrialPage })),
)

// 舊網址上的一次性 token 先轉到專用頁，不放進一般的登入返回網址。
// 舊的 AI 連線設定入口（多連線頁）一律轉到新頁面：舊頁能改同一份設定，留著會讓新頁顯示的跟學生實際用的不一樣。
// 舊教師頁的個人題庫、題庫商店分頁轉到新頁（題庫 1/3）；舊頁程式留著，只是沒有入口。
function legacyRedirect(pathname: string, search: string): string | null {
  const params = new URLSearchParams(search)
  const verify = params.get('verify_token')
  if (verify) {
    // 驗證信記著學生註冊前要去的地方（掃的活動、課程邀請）
    const next = nextParam(params.get('next') ?? '')
    return '/verify?token=' + encodeURIComponent(verify) + (next && '&' + next)
  }
  const reset = params.get('reset_token')
  if (reset) return '/login?mode=reset&token=' + encodeURIComponent(reset)
  const view = params.get('view')
  if (view === 'providers' && (pathname === '/' || pathname === '/groups')) return '/teach/ai-settings'
  if (/^\/teacher\/home\/?$/.test(pathname)) {
    if (view === 'settings') return '/teach/ai-settings'
    if (view === 'bank') return '/teach/bank/mine'
    if (view === 'store') return '/teach/bank/store'
  }
  return null
}

export function AppRoutes() {
  const { pathname, search } = useLocation()
  const redirect = legacyRedirect(pathname, search)
  if (redirect) return <Navigate to={redirect} replace />
  // 外框（AppShell）裡的按需載入頁面由外框自己的 Suspense 接住，載入中只蓋內容區、側欄不消失；
  // 這一層只會接到不在外框裡的全螢幕頁面（/scan、投影、試答、分組教室、示範頁）。
  // 不靠 startTransition 保留舊畫面：原因見 routerOptions.ts。
  return <NotificationsProvider><ChunkErrorBoundary resetKey={pathname}><Suspense fallback={<LoadingScreen />}><Routes>
    <Route path="/login" element={<LoginPage onShown={preloadHome} onSubmitLogin={() => { void HomePage.preload() }} />} />
    <Route path="/verify" element={<VerifyPage />} />
    <Route path="/join/guest" element={<GuestJoinPage />} />
    {/* 回饋列表搬進後台（後台 spec P11）；後台不經登入守門，非管理員（含未登入）一律看到找不到頁面（P15） */}
    <Route path="/feedback" element={<Navigate to="/admin/feedback" replace />} />
    <Route element={<AdminGate />}>
      <Route element={<AppShell />}>
        <Route path="/admin" element={<AdminPage tab="toggles" />} />
        <Route path="/admin/system-ai" element={<AdminPage tab="systemAI" />} />
        <Route path="/admin/reports" element={<AdminPage tab="reports" />} />
        <Route path="/admin/feedback" element={<AdminPage tab="feedback" />} />
        <Route path="/admin/admins" element={<AdminPage tab="admins" />} />
        <Route path="/admin/announcements" element={<AdminPage tab="announcements" />} />
      </Route>
    </Route>
    <Route element={<RequireAuth />}>
      {/* 先登入、再驗證、再看帳號角色：角色不符的頁面換成說明頁（RoleGate），手機檢查在它裡面 */}
      <Route element={<RoleGate />}>
      {/* 分組教室維持全螢幕；分組課頁沿用舊首頁，舊首頁不要求驗證（加入時由後端擋） */}
      {/* 多人模式關閉時，分組課與它的示範頁都換成「多人模式目前沒有開放」（後台 spec P8、P19） */}
      <Route element={<GroupModeGate loading={<LoadingScreen />} />}>
      <Route path="/classrooms/:roomId" element={<LegacyClassroomRoute />} />
      {/* 寫死資料的示範頁：要登入才看得到，外框標明「示範資料」 */}
      <Route path="/question-bank" element={<DemoSurface title="教師題庫畫面"><QuestionBank /></DemoSurface>} />
      <Route path="/danmaku" element={<DemoSurface title="學生彈幕畫面"><Danmaku /></DemoSurface>} />
      <Route path="/waiting-room" element={<DemoSurface title="上課前等待室"><WaitingRoom /></DemoSurface>} />
      <Route path="/group-result" element={<DemoSurface title="分組結果"><GroupResult /></DemoSurface>} />
      <Route path="/poll-result" element={<DemoSurface title="選項占比"><PollResult /></DemoSurface>} />
      <Route path="/activity-form" element={<DemoSurface title="教師出題表單"><ActivityFormModal onClose={() => location.assign('/')} onSubmit={() => location.assign('/')} /></DemoSurface>} />
      </Route>
      <Route element={<AppShell />}>
        {/* 舊的 /groups?view=providers 已由 legacyRedirect 轉到 /teach/ai-settings */}
        <Route element={<GroupModeGate loading={<LoadingScreen />} />}>
          <Route path="/groups" element={<GroupsPage />} />
        </Route>
        <Route path="/account" element={<AccountSettingsPage />} />
        {/* 手機內頁（M02–M16）；電腦寬度回 /account，用對話框 */}
        <Route path="/account/avatar" element={<AccountSubpage kind="avatar" />} />
        <Route path="/account/password" element={<AccountSubpage kind="password" />} />
        <Route path="/account/delete" element={<AccountSubpage kind="delete" />} />
      </Route>
      </Route>
      {/* 訪客註冊升級（G16–G19）與登入併入（G20–G24） */}
      <Route path="/guest/register" element={<GuestUpgradePage />} />
      <Route path="/guest/login" element={<GuestLoginPage />} />
    </Route>
    <Route element={<RequireAuth verified />}>
      <Route element={<RoleGate />}>
      {/* 加入流程與投影是全螢幕，不包外框 */}
      <Route path="/join" element={<JoinCoursePage />} />
      <Route path="/scan" element={<ScanPage />} />
      <Route path="/activities/:activityId/join" element={<JoinActivityPage />} />
      <Route path="/learn/activities/:activityId/dialogue" element={<SoloDialoguePage />} />
      <Route element={<TeacherDesktopOnly />}>
        <Route path="/teach/courses/:courseId/projector" element={<CourseProjectorPage />} />
        <Route path="/teach/activities/:activityId/projector" element={<ActivityProjectorPage />} />
        {/* 老師的「先試一次」：全螢幕、沒有側欄，跟學生的對話頁一樣（題庫 3/3） */}
        <Route path="/teach/trials/:trialId" element={<TrialPage />} />
      </Route>
      <Route element={<AppShell />}>
        <Route path="/" element={<HomePage />} />
        {/* 學生「我的對話」：要求驗證；訪客由 RequireAuth 放行，頁面畫訪客版（註冊邀請＋鎖住的題目） */}
        <Route path="/my-dialogues" element={<MyDialoguesPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/learn/courses/:courseId" element={<StudentCoursePage />} />
        <Route path="/learn/activities/:activityId" element={<SoloActivityPage />} />
        {/* 教師端只做電腦版：手機寬度一律 S4m */}
        <Route element={<TeacherDesktopOnly />}>
          <Route path="/teach/create-course" element={<CreateCourseRedirect />} />
          <Route path="/teach/courses/:courseId" element={<TeacherCoursePage />} />
          <Route path="/teach/courses/:courseId/students" element={<TeacherCoursePage />} />
          <Route path="/teach/courses/:courseId/settings" element={<TeacherCoursePage />} />
          <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
          <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
          <Route path="/teach/activities/:activityId" element={<TeacherLivePage />} />
          <Route path="/teach/activities/:activityId/students/:enrollmentId" element={<TeacherTranscriptPage />} />
          <Route path="/teach/activities/:activityId/analysis" element={<TeacherAnalysisPage />} />
          <Route path="/teach/ai-settings" element={<AIConnectionPage />} />
          {/* 題庫一頁兩個分頁（mine、store）；/teach/bank 照「有自己的題目先開我的題目，沒有先開商店」轉過去 */}
          <Route path="/teach/bank" element={<BankIndexRedirect />} />
          <Route path="/teach/bank/:tab" element={<BankPage />} />
        </Route>
        <Route element={<TeacherDesktopOnly />}>
          {/* 舊教師頁：多人課程首頁與課程頁要多人模式（P8）；個人題庫、題庫商店、AI 連線設定的 ?view= 已由 legacyRedirect 轉走 */}
          <Route element={<GroupModeGate loading={<LoadingScreen />} />}>
            <Route path="/teacher/home" element={<LegacyTeacherRoute />} />
            <Route path="/teacher/courses/:courseId" element={<LegacyTeacherCourseRoute />} />
          </Route>
        </Route>
      </Route>
      </Route>
    </Route>
    <Route path="*" element={<NotFoundPage />} />
  </Routes></Suspense></ChunkErrorBoundary></NotificationsProvider>
}
