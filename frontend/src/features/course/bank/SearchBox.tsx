import { useT } from '../../../i18n/useT'
import styles from './BankPage.module.css'

/** 題庫頁上方的搜尋框（題庫商店、個人題庫共用）：比對題目名稱和情境描述 */
export function SearchBox({ value, onChange }: { value: string; onChange(value: string): void }) {
  const { t } = useT('teacherBank')
  return <span className={styles.searchBox}>
    <svg className={styles.searchIcon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" />
    </svg>
    <input type="search" className={styles.search} aria-label={t('searchLabel')} placeholder={t('searchPlaceholder')}
      maxLength={200} value={value} onChange={event => onChange(event.target.value)} />
  </span>
}
