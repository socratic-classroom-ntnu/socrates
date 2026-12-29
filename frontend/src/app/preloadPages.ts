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
// 只有側欄頁預抓自己在等的下載可以中斷；別人也要了同一個檔，就從這裡拿掉
const droppable = new Map<string, AbortController>()
// 正在預抓的側欄頁
const sideRuns = new Set<{ href: string; stop: AbortController }>()
let yields = 0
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
  droppable.clear()
  sideRuns.clear()
  cached = null
}

/** 下載過（或正在下載）的檔案不再下載；回傳有沒有拿到。`drop` 中斷時，沒有別人要的下載跟著中斷。 */
export function download(url: string, priority: 'low' | 'auto', drop?: AbortSignal): Promise<boolean> {
  let done = requested.get(url)
  if (done) {
    droppable.delete(url)
    return done
  }
  const own = drop && new AbortController()
  if (own) {
    droppable.set(url, own)
    drop.addEventListener('abort', () => {
      if (droppable.get(url) !== own) return
      droppable.delete(url)
      requested.delete(url)
      own.abort()
    })
  }
  const settled = () => { if (droppable.get(url) === own) droppable.delete(url) }
  done = downloadAsset(url, priority, own?.signal).then(() => { settled(); return true }, () => {
    settled()
    // 中斷的那次已經拿掉了；同一個網址可能又開始抓了
    if (requested.get(url) === done) requested.delete(url)
    return false
  })
  requested.set(url, done)
  return done
}

export function preloadPage(page: string | undefined, priority: 'low' | 'auto', drop?: AbortSignal): Promise<boolean[]> {
  const files = (page && manifest()[page]) || []
  return Promise.all(files.map(url => download(url, priority, drop)))
}

/** 全部按需載入頁面的檔案。 */
export const allPageFiles = () => [...new Set(Object.values(manifest()).flat())]

/** 使用者看起來要點這個連結了：馬上下載。 */
export function preloadHref(href: string): void {
  if (HREF_PAGES[href]) void preloadPage(HREF_PAGES[href], 'auto')
  else preloadPath(href)
  // 先要這一頁的檔案，兩頁共用的才不會被中斷
  yieldTo(href)
}

/** 使用者指到或打開了 `href`：別的側欄頁還在路上的檔案和資料中斷，排在後面的不抓。中斷不算失敗，之後照常重抓。 */
function yieldTo(href: string): void {
  yields += 1
  for (const run of sideRuns) {
    if (run.href === href) continue
    sideRuns.delete(run)
    run.stop.abort()
  }
}

/** 沒經過連結就打開側欄頁（上一頁、程式導頁）也一樣讓路。 */
export function yieldToOpened(pathname: string): void {
  const href = Object.keys(HREF_PAGES).find(page => pathname === page || pathname.startsWith(`${page}/`))
  if (href) yieldTo(href)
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

/** 預抓一個側欄頁。`urgent` 時檔案和資料一起送，否則檔案到了才排資料。 */
async function prefetchSide(href: string, priority: 'low' | 'auto', withData: boolean, urgent: boolean): Promise<void> {
  const run = { href, stop: new AbortController() }
  const { signal } = run.stop
  sideRuns.add(run)
  const files = preloadPage(HREF_PAGES[href], priority, signal)
  if (!urgent) await files
  await Promise.all([files, withData && prefetchPage(href, urgent, signal)])
  sideRuns.delete(run)
}

/**
 * 老師剛登入：首頁先走。首頁的程式和課程清單到了（失敗也算到了），才抓題庫、再抓 AI 設定的檔案與資料
 * （資料在 FRESH_MS 內開頁不再讀一次），否則在慢網路上和首頁搶頻寬。一次只抓一頁；使用者指到或打開某一頁就停。
 * 課程清單在這裡就送出，首頁開起來接手同一個請求；登入後去的不是首頁也不會一直等。
 * 省流量模式不抓。`withData` 為 false 時只抓檔案（只等首頁的程式）。
 */
export function preloadTeacherSidePages(withData = true): void {
  if (savingData()) return
  const owner = resourceOwner()
  const turn = yields
  void Promise.all([preloadPage(HOME, 'auto'), withData && prefetchPage('/', true)]).then(async () => {
    for (const href of ['/teach/bank', '/teach/ai-settings']) {
      // 等的時候登出、換帳號或使用者已經要別頁了
      if (resourceOwner() !== owner || yields !== turn) return
      await prefetchSide(href, 'auto', withData, true)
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
    const turn = yields
    for (const href of sides) {
      if (cancelled) return
      await prefetchSide(href, 'low', withData, false)
      // 使用者要了某一頁：讓它先走，沒換頁的話等一下再接著抓
      if (yields !== turn) {
        if (!cancelled) wait()
        return
      }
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
