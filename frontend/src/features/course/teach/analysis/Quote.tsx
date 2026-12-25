import { useT } from '../../../../i18n/useT'
import type { Focus } from './types'
import styles from './analysis.module.css'

/** 學生的原話，點了回到對話裡的那一句。 */
export function Quote({ source, onQuote }: { source: Focus & { quote: string }; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  return <button type="button" className={styles.quote} onClick={() => onQuote({ message_id: source.message_id, start: source.start, end: source.end })}>
    <span>{t('analysis.quote', { text: source.quote })}</span>
    <span className={styles.quoteJump}>{t('analysis.student.jump')} <span aria-hidden="true">→</span></span>
  </button>
}

/** 只有一行字的回到對話連結；沒有可以對回的句子就不顯示。 */
export function JumpLink({ source, label, onQuote }: { source: Focus | undefined; label: string; onQuote(focus: Focus): void }) {
  if (!source) return null
  return <button type="button" className={styles.link} onClick={() => onQuote({ message_id: source.message_id, start: source.start, end: source.end })}>{label} <span aria-hidden="true">→</span></button>
}
