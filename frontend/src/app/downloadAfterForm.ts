// 登入表單出現後在背景依序下載：其餘的主程式／文字／樣式 → 首頁 → 其他頁面（只下載不執行）。
// 全是靜態檔；省流量模式或 2g 只到首頁。
import { currentLocale } from '../i18n'
import { loadRest, restAssets } from './loadRest'
import { savingData } from './preloadPages'

const HOME = 'features/course/home/HomePage'

async function download(url: string): Promise<void> {
  const response = await fetch(url, { priority: 'low' } as RequestInit)
  if (!response.ok) throw new Error(String(response.status))
  await response.arrayBuffer()
}

export async function downloadAfterForm(): Promise<void> {
  const assets = restAssets()
  if (!assets) return
  const pages = JSON.parse(document.getElementById('page-assets')?.textContent || '{}') as Record<string, string[]>
  try {
    await Promise.all([...assets.js, assets.css, assets.locales[currentLocale()].rest].map(download))
    // 抓到了才執行：import() 失敗會整頁重新整理，不能在使用者打字時發生
    await loadRest()
    await Promise.all((pages[HOME] ?? []).map(download))
    if (savingData()) return
    for (const url of new Set(Object.values(pages).flat())) await download(url)
  } catch {
    // 預先下載失敗沒有影響：真的要用時再載
  }
}
