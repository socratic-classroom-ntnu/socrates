import { useT } from '../../../i18n/useT'
import { ChevronRight } from './icons'
import type { SoloSearch } from './useSoloSearch'
import styles from './Materials.module.css'

/** 專家怎麼說: one card per person the web search found on this issue, side by side; each opens the
 * page it came from right here (FoundPage). Nobody is called right. */
export function ExpertCards({ found, onOpen }: { found: SoloSearch; onOpen(position: number): void }) {
  const { t } = useT('materials')
  return <div className={styles.experts}>
    <h4 className={styles.subhead}>{t('experts.title')}<span>{t('experts.hint')}</span></h4>
    {found.experts.map((expert, position) => <button key={`${expert.name} ${expert.url}`} type="button" data-expert={position} className={`${styles.source} ${styles.sourceButton}`} onClick={() => onOpen(position)}>
      <span className={styles.sourceMeta}>
        <span className={styles.identityTag}>{expert.identity}</span>
        <span className={styles.sourceOutlet}>{expert.outlet}</span>
        <span className={styles.sourceOpen}>{t('experts.open')}<ChevronRight /></span>
      </span>
      <strong className={styles.sourceTitle}>{expert.name}</strong>
      <span className={styles.sourceExcerpt}>{expert.view}</span>
    </button>)}
    <p className={styles.small}>{t('experts.note')}</p>
  </div>
}
