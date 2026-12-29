// 登入表單出現後在背景依序下載：其餘的主程式／文字／樣式 → 首頁 → 其他頁面（只下載不執行）。
// 全是靜態檔；省流量模式或 2g 只到首頁。下載過的紀錄跟 preloadPages.ts 是同一份。
import { currentLocale } from '../i18n'
import { loadRest, restAssets } from './loadRest'
import { allPageFiles, download, HOME, preloadPage, savingData } from './preloadPages'

/**
 * 先用 fetch 抓其餘那份，抓到了才 import()：import() 失敗會整頁重新整理，不能在使用者打字或登入請求還在路上時發生。
 * 開發伺服器沒有檔案清單，直接 import。回傳有沒有載好。
 */
export async function loadRestWhenHere(priority: 'low' | 'auto'): Promise<boolean> {
  const assets = restAssets()
  if (assets) {
    const files = [...assets.js, assets.css, assets.locales[currentLocale()].rest]
    if ((await Promise.all(files.map(url => download(url, priority)))).includes(false)) return false
  }
  try {
    await loadRest()
    return true
  } catch {
    return false
  }
}

export async function downloadAfterForm(): Promise<void> {
  if (!await loadRestWhenHere('low') || !restAssets()) return
  await preloadPage(HOME, 'low')
  if (savingData()) return
  for (const url of allPageFiles()) await download(url, 'low')
}
