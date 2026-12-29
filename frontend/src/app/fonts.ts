// Google 字型在第一個畫面出來、網路靜下來之後才載：字型樣式表有上千個 @font-face，跟主程式同時下載會讓慢網路晚好幾秒才看到畫面。
// 字型到之前、載不到、或畫面上出現別種語言的字時，用各字型清單後面的系統字型（ui/fonts.css）。
// 只載目前介面語言排在最前面的字族；換語言時補載還沒載過的。
import i18n, { currentLocale } from '../i18n'
import type { Locale } from '../i18n/locale'
import { savingData } from './preloadPages'

const SANS = ':wght@400;500;700'
const SERIF = ':wght@600;900'
const SHARED = ['JetBrains+Mono:wght@500;700', 'Arimo:wght@400;700']
// 文楷（對話、引文）連拉丁字母都用它，所以英文、西文也要；簡中用系統楷體
const KAI = 'LXGW+WenKai+TC:wght@400;700'
const LATIN = ['Noto+Sans' + SANS, 'Noto+Serif' + SERIF, KAI, ...SHARED]

export const FONT_FAMILIES: Record<Locale, string[]> = {
  'zh-Hant': ['Noto+Sans+TC' + SANS, 'Noto+Serif+TC' + SERIF, KAI, ...SHARED],
  'zh-Hans': ['Noto+Sans+SC' + SANS, 'Noto+Serif+SC' + SERIF, ...SHARED],
  en: LATIN,
  es: LATIN,
}

/** 這麼久沒有任何下載完成，才當作第一個畫面要的東西到齊了。 */
export const FONT_QUIET_MS = 800
/** 一直有下載（輪詢、大檔）時最晚也在這時候開始載字型。 */
export const FONT_DEADLINE_MS = 6000

function addStylesheet(families: string[], loaded: Set<string>): void {
  const missing = families.filter(family => !loaded.has(family))
  if (!missing.length) return
  missing.forEach(family => loaded.add(family))
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  // 先當列印用的樣式表：不擋畫面、下載順位最低；到了再套用
  link.media = 'print'
  link.onload = () => { link.media = 'all' }
  // 連不上就拿掉，下次換語言再試
  link.onerror = () => {
    link.remove()
    missing.forEach(family => loaded.delete(family))
  }
  link.href = `https://fonts.googleapis.com/css2?${missing.map(family => 'family=' + family).join('&')}&display=swap`
  document.head.append(link)
}

/** main.tsx 呼叫一次。回傳停止函式（測試用）。 */
export function startFonts(): () => void {
  if (savingData()) return () => {}
  const loaded = new Set<string>()
  let started = false
  let quiet = 0
  let observer: PerformanceObserver | undefined
  const load = () => addStylesheet(FONT_FAMILIES[currentLocale()], loaded)
  function stopWaiting() {
    observer?.disconnect()
    window.clearTimeout(quiet)
    window.clearTimeout(deadline)
  }
  function start() {
    stopWaiting()
    started = true
    load()
  }
  function wait() {
    window.clearTimeout(quiet)
    quiet = window.setTimeout(start, FONT_QUIET_MS)
  }
  const deadline = window.setTimeout(start, FONT_DEADLINE_MS)
  if (typeof PerformanceObserver !== 'undefined') {
    observer = new PerformanceObserver(wait)
    observer.observe({ entryTypes: ['resource'] })
  }
  wait()
  const onLanguage = () => { if (started) load() }
  i18n.on('languageChanged', onLanguage)
  return () => {
    stopWaiting()
    i18n.off('languageChanged', onLanguage)
  }
}
