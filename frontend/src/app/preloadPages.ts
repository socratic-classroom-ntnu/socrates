// 按需載入頁面的預先下載：滑鼠移到或焦點到側欄項目時下載那一頁，畫面閒下來後再下載其他頁。
// 只用 fetch 把檔案放進瀏覽器的快取，不用 import()：import() 失敗會發 vite:preloadError（整頁重新整理），
// 瀏覽器和 React.lazy 也會記住失敗結果，之後真的點進去就載不到了。fetch 失敗什麼都不影響。
// 每一頁要哪些檔案由 build 寫進 index.html（vite.config.js 的 pageAssets）；開發伺服器沒有這份清單，什麼都不做。

import { downloadAsset } from '../contract/assetClient'
import { cancelPrefetch, prefetchPage } from '../contract/prefetch'
import { resourceOwner } from '../contract/resourceCache'
import { savingData, setPageCodeLoader } from '../shared/pageCode'

/** 頁面代號是它在 src/ 底下的模組路徑。 */
const HREF_PAGES: Record<string, string> = {
  '/my-dialogues': 'features/course/practice/MyDialoguesPage',
  '/groups': 'features/student-classroom/GroupsPage',
  '/teach/bank': 'features/course/bank/BankPage',
  '/teach/ai-settings': 'features/ai-settings/AIConnectionPage',
  '/notifications': 'features/notifications/NotificationsPage',
  '/admin': 'features/admin/AdminPage',
}

export const HOME = 'features/course/home/HomePage'

// 登入後常去的頁面：首頁、課程頁，以及從課程頁點進去的頁面
const COURSE_PAGES: Record<'student' | 'teacher', string[]> = {
  student: [
    HOME,
    'features/course/learn/StudentCoursePage',
    'features/solo-activity/SoloActivityPage',
    'features/solo-activity/SoloDialoguePage',
    'features/course/practice/MyDialoguesPage',
    'features/course/join/JoinActivityPage',
    'features/course/join/JoinCoursePage',
  ],
  teacher: [
    HOME,
    'features/course/teach/TeacherCoursePage',
    'features/course/teach/TeacherLivePage',
    'features/course/teach/editor/ActivityEditorPage',
    'features/course/teach/TeacherAnalysisPage',
    'features/course/teach/transcript/TeacherTranscriptPage',
  ],
}

/** 這麼久沒有任何下載完成，才當作目前頁面的資料抓完了。 */
export const QUIET_MS = 2000

const requested = new Map<string, Promise<boolean>>()
let cached: Record<string, string[]> | null = null

function manifest(): Record<string, string[]> {
  if (cached) return cached
  const text = document.getElementById('page-assets')?.textContent
  if (!text) return {}
  try { cached = JSON.parse(text) as Record<string, string[]> } catch { cached = {} }
  return cached
}

/** 測試之間清掉記住的狀態。 */
export function resetPreloads(): void {
  requested.clear()
  cached = null
}

/** 下載過（或正在下載）的檔案不再下載；回傳有沒有拿到。 */
export function download(url: string, priority: 'low' | 'auto'): Promise<boolean> {
  let done = requested.get(url)
  if (!done) {
    done = downloadAsset(url, priority).then(() => true, () => {
      requested.delete(url)
      return false
    })
    requested.set(url, done)
  }
  return done
}

export function preloadPage(page: string | undefined, priority: 'low' | 'auto'): Promise<boolean[]> {
  const files = (page && manifest()[page]) || []
  return Promise.all(files.map(url => download(url, priority)))
}

/** 全部按需載入頁面的檔案。 */
export const allPageFiles = () => [...new Set(Object.values(manifest()).flat())]

/** 使用者看起來要點這個連結了：馬上下載。 */
export function preloadHref(href: string): void {
  if (HREF_PAGES[href]) void preloadPage(HREF_PAGES[href], 'auto')
  else preloadPath(href)
}


// 直接打開某個網址時，那一頁的程式和登入狀態同時下載
const PATH_PAGES: [RegExp, string][] = [
  [/^\/$/, HOME],
  [/^\/my-dialogues$/, 'features/course/practice/MyDialoguesPage'],
  [/^\/learn\/courses\//, 'features/course/learn/StudentCoursePage'],
  [/^\/learn\/activities\/[^/]+\/dialogue$/, 'features/solo-activity/SoloDialoguePage'],
  [/^\/learn\/activities\/[^/]+$/, 'features/solo-activity/SoloActivityPage'],
  [/^\/teach\/courses\/[^/]+(\/students|\/settings)?$/, 'features/course/teach/TeacherCoursePage'],
]

export function preloadPath(pathname: string): void {
  void preloadPage(PATH_PAGES.find(([pattern]) => pattern.test(pathname))?.[1], 'auto')
}

export { savingData }

setPageCodeLoader(page => preloadPage(page, 'auto'))

/**
 * 老師剛登入：首頁先走。首頁的程式和課程清單到了（失敗也算到了），才抓題庫和 AI 設定的檔案與資料
 * （資料在 FRESH_MS 內開頁不再讀一次），否則在慢網路上和首頁搶頻寬。等的時候點了其中一頁，外框照常立刻抓。
 * 課程清單在這裡就送出，首頁開起來接手同一個請求；登入後去的不是首頁也不會一直等。
 * 省流量模式不抓。`withData` 為 false 時只抓檔案（只等首頁的程式）。
 */
export function preloadTeacherSidePages(withData = true): void {
  if (savingData()) return
  const owner = resourceOwner()
  void Promise.all([preloadPage(HOME, 'auto'), withData && prefetchPage('/', true)]).then(() => {
    if (resourceOwner() !== owner) return // 等的時候登出或換帳號了
    for (const href of ['/teach/bank', '/teach/ai-settings']) {
      void preloadPage(HREF_PAGES[href], 'auto')
      if (withData) void prefetchPage(href, true)
    }
  })
}

/**
 * 畫面閒下來後一頁一頁下載側欄頁與課程頁。回傳取消函式：換頁時呼叫，讓新頁面的資料先走。
 */
export function preloadWhenIdle(role: 'student' | 'teacher', hrefs: string[], withData = role === 'teacher'): () => void {
  if (savingData()) return () => {}
  // 首頁的程式在 COURSE_PAGES 裡，這裡是為了學生先抓它的資料
  const sides = hrefs.filter(href => HREF_PAGES[href] || (role === 'student' && href === '/'))
  let cancelled = false
  let timer = 0
  let observer: PerformanceObserver | undefined

  async function run() {
    observer?.disconnect()
    // 側欄頁：檔案和資料一頁一頁來，使用者最可能先點的是這些
    for (const href of sides) {
      if (cancelled) return
      await preloadPage(HREF_PAGES[href], 'low')
      if (cancelled) return
      if (withData) await prefetchPage(href)
    }
    for (const page of COURSE_PAGES[role]) {
      if (cancelled) return
      await preloadPage(page, 'low')
    }
  }
  function wait() {
    window.clearTimeout(timer)
    timer = window.setTimeout(() => { void run() }, QUIET_MS)
  }

  if (typeof PerformanceObserver !== 'undefined') {
    observer = new PerformanceObserver(wait)
    observer.observe({ entryTypes: ['resource'] })
  }
  wait()
  return () => {
    cancelled = true
    cancelPrefetch()
    observer?.disconnect()
    window.clearTimeout(timer)
  }
}
