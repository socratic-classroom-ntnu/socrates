import { preloadPage, savingData } from '../../../app/preloadPages'
import { prefetchActivityTabs } from '../../../contract/prefetch'

const PAGES = { live: 'features/course/teach/TeacherLivePage', analysis: 'features/course/teach/TeacherAnalysisPage' }

/** 滑到、聚焦或按下通往活動頁的地方：先抓程式和資料。省流量模式不抓。 */
export function prefetchActivityPage(activityId: string, tab: 'live' | 'analysis' = 'live') {
  if (savingData()) return
  void preloadPage(PAGES[tab], 'auto')
  prefetchActivityTabs(activityId, tab)
}
