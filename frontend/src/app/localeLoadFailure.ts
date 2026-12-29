import type { Locale } from '../i18n/locale'
import { fullPage } from './chunkLoad'

// 語言檔下載失敗時還沒有任何翻譯可用，文字只能寫在這裡。瀏覽器會記住失敗的 import()，重試要整頁重新整理。
const TEXT: Record<Locale, [message: string, retry: string]> = {
  'zh-Hant': ['網頁沒有載入完成，請檢查網路後再試一次。', '重新載入'],
  'zh-Hans': ['网页没有加载完成，请检查网络后再试一次。', '重新加载'],
  en: ['The page did not finish loading. Check your connection and try again.', 'Reload'],
  es: ['La página no terminó de cargarse. Revisa tu conexión e inténtalo de nuevo.', 'Recargar'],
}

export function showLocaleLoadFailure(root: HTMLElement, locale: Locale): void {
  const box = document.createElement('main')
  box.className = 'placeholder-page'
  box.setAttribute('role', 'alert')
  const message = document.createElement('p')
  message.textContent = TEXT[locale][0]
  const retry = document.createElement('button')
  retry.type = 'button'
  retry.textContent = TEXT[locale][1]
  retry.addEventListener('click', () => fullPage.reload())
  box.append(message, retry)
  root.replaceChildren(box)
}
