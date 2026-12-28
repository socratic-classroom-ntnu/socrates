import { useT } from '../../../../i18n/useT'
import styles from './analysis.module.css'

/** 立場與理由的名字是機器翻譯時說一聲，展開看老師原本寫的字。 */
export function MachineLabels({ labels }: { labels: { key: string; original: string; text: string }[] }) {
  const { t } = useT('teach')
  if (labels.length === 0) return null
  return <details className={styles.machineLabels}>
    <summary>{t('analysis.machineLabels')}</summary>
    <ul>{labels.map(item => <li key={item.key}>{item.text} <span className={styles.muted}>{t('transcript.translation.original', { text: item.original })}</span></li>)}</ul>
  </details>
}
