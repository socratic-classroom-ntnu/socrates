import { useT } from '../../../i18n/useT'
import { ExternalIcon } from './icons'
import type { SoloSearch } from './useSoloSearch'
import styles from './Materials.module.css'

/** 專家怎麼說: one card per person the web search found on this issue, side by side; each opens the
 * page it came from. Nobody is called right. */
export function ExpertCards({ found }: { found: SoloSearch }) {
  const { t } = useT('materials')
  return <div className={styles.experts}>
    <h4 className={styles.subhead}>{t('experts.title')}<span>{t('experts.hint')}</span></h4>
    {found.experts.map(expert => <a key={`${expert.name} ${expert.url}`} className={styles.source} href={expert.url} target="_blank" rel="noopener noreferrer">
      <span className={styles.sourceMeta}>
        <span className={styles.identityTag}>{expert.identity}</span>
        <span className={styles.sourceOutlet}>{expert.outlet}</span>
        <span className={styles.sourceOpen}>{t('experts.original')}<ExternalIcon /></span>
      </span>
      <strong className={styles.sourceTitle}>{expert.name}</strong>
      <span className={styles.sourceExcerpt}>{expert.view}</span>
    </a>)}
    <p className={styles.small}>{t('experts.note')}</p>
  </div>
}
