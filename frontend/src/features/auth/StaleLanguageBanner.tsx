import { retryStaleContent, useHasStaleContent } from '../../shared/staleContent'
import { useT } from '../../i18n/useT'
import { Button } from '../../ui'
import styles from './SessionSwitchedBanner.module.css'

/** 換了語言但內容重讀失敗：畫面上還是舊語言的內容，說出來並讓使用者重讀（不用整頁重新整理）。 */
export function StaleLanguageBanner() {
  const { t } = useT('common')
  if (!useHasStaleContent()) return null
  return <div className={styles.banner} role="alert">
    <p className={styles.message}>{t('staleLanguage.message')}</p>
    <Button variant="primary" onClick={retryStaleContent}>{t('staleLanguage.retry')}</Button>
  </div>
}
