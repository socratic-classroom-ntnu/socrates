import { useSyncExternalStore } from 'react'
import { isSessionSwitched, onSessionSwitched } from '../../contract/sessionEvents'
import { useT } from '../../i18n/useT'
import { Button } from '../../ui'
import styles from './SessionSwitchedBanner.module.css'

/**
 * 別的分頁登入、登出或換了帳號後，這個分頁的寫入全部擋下（contract/sessionEvents）。
 * 只是一條固定在頁首的提示，不蓋住、不清掉頁面：還沒送出的內容可以先複製再重新整理（fb011）。
 */
export function SessionSwitchedBanner() {
  const { t } = useT('common')
  const switched = useSyncExternalStore(onSessionSwitched, isSessionSwitched)
  if (!switched) return null
  return <div className={styles.banner} role="alert">
    <p className={styles.message}>{t('sessionSwitched.message')}</p>
    <Button variant="primary" onClick={() => window.location.reload()}>{t('sessionSwitched.reload')}</Button>
  </div>
}
