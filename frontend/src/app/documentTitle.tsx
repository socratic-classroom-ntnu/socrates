import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { useT } from '../i18n/useT'

// 瀏覽器分頁標題：「<頁名> · Socrates Classroom」。開了好幾個分頁、或從瀏覽紀錄找回某一頁時，
// 原本每個分頁都叫 Socrates Classroom，分不出哪個是哪個。
// 頁名依網址決定，對照 routes.tsx 的每一條路由；對話頁、登入頁、404 不在 AppShell 裡，所以掛在路由器旁邊而不是外框。
// 頁名只說這是哪一種頁面，不放課程名或活動名：那要等各頁的資料讀到，標題會在讀取中跳動。

type Rule = [RegExp, string]

const RULES: Rule[] = [
  [/^\/$/, 'nav.home'],
  [/^\/my-dialogues$/, 'nav.dialogues'],
  [/^\/notifications$/, 'nav.notifications'],
  [/^\/groups$/, 'nav.groups'],
  [/^\/classrooms\/[^/]+$/, 'nav.groups'],
  [/^\/teacher\/courses\/[^/]+$/, 'nav.groups'],
  [/^\/teach\/ai-settings$/, 'nav.settings'],
  // 題庫一頁兩個分頁（/teach/bank/:tab；不認得的分頁會轉回 /teach/bank）
  [/^\/teach\/bank(\/[^/]+)?$/, 'nav.bank'],
  [/^\/teach\/trials\/[^/]+$/, 'pageTitle.trial'],
  [/^\/(admin(\/[^/]+)?|feedback)$/, 'nav.admin'],
  [/^\/account(\/(avatar|password|delete))?$/, 'pageTitle.account'],
  [/^\/(login|guest\/login)$/, 'pageTitle.login'],
  [/^\/guest\/register$/, 'pageTitle.register'],
  [/^\/verify$/, 'pageTitle.verify'],
  [/^\/join\/guest$/, 'pageTitle.guestJoin'],
  [/^\/join$/, 'pageTitle.joinCourse'],
  [/^\/activities\/[^/]+\/join$/, 'pageTitle.joinActivity'],
  [/^\/scan$/, 'pageTitle.scan'],
  [/^\/learn\/activities\/[^/]+\/dialogue$/, 'pageTitle.dialogue'],
  [/^\/learn\/activities\/[^/]+$/, 'pageTitle.activity'],
  [/^\/learn\/courses\/[^/]+$/, 'pageTitle.course'],
  [/^\/teach\/(courses|activities)\/[^/]+\/projector$/, 'pageTitle.projector'],
  [/^\/teach\/create-course$/, 'pageTitle.course'],
  [/^\/teach\/courses\/[^/]+(\/(students|settings))?$/, 'pageTitle.course'],
  [/^\/teach\/(courses\/[^/]+\/activities\/new|activities\/[^/]+\/edit)$/, 'pageTitle.editor'],
  [/^\/teach\/activities\/[^/]+\/students\/[^/]+$/, 'pageTitle.transcript'],
  [/^\/teach\/activities\/[^/]+\/analysis(\/ai)?$/, 'pageTitle.analysis'],
  [/^\/teach\/activities\/[^/]+$/, 'pageTitle.activity'],
  [/^\/(question-bank|danmaku|waiting-room|group-result|poll-result|activity-form)$/, 'pageTitle.demo'],
]

/** 目前網址的頁名在 shell 翻譯裡的 key；對不上任何路由就是找不到頁面。 */
export function pageTitleKey(pathname: string, search: string): string {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (path === '/teacher/home') {
    // 舊教師頁用 ?view= 決定畫面，沒有 view 的就是多人課程首頁（跟 AppShell 的 activeItem 一致）
    const view = new URLSearchParams(search).get('view')
    return view === 'settings' ? 'nav.settings' : 'nav.groups'
  }
  return RULES.find(([pattern]) => pattern.test(path))?.[1] ?? 'pageTitle.notFound'
}

/** 掛在路由器裡；不畫任何東西，只同步 document.title（換語言也會跟著換）。 */
export function DocumentTitle() {
  const { t } = useT('shell')
  const { pathname, search } = useLocation()
  const title = `${t(pageTitleKey(pathname, search))} · ${t('common:brand')}`
  useEffect(() => { document.title = title }, [title])
  return null
}
