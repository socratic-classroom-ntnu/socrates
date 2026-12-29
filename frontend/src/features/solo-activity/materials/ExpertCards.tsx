import { useT } from '../../../i18n/useT'
import { FoundCard } from './FoundCard'
import type { SoloSearch } from './useSoloSearch'
import styles from './Materials.module.css'

/** 專家怎麼說: one card per person the web search found on this issue, side by side; each opens the
 * page it came from (FoundCard). Nobody is called right. */
export function ExpertCards({ found, ended, onOpen }: { found: SoloSearch; ended: boolean; onOpen(position: number): void }) {
  const { t } = useT('materials')
  return <div className={styles.experts}>
    <h4 className={styles.subhead}>{t('experts.title')}<span>{t('experts.hint')}</span></h4>
    {found.experts.map((expert, position) => <FoundCard key={`${expert.name} ${expert.url}`} url={expert.url} position={position} ended={ended} onOpen={onOpen} meta={<>
      <span className={styles.identityTag}>{expert.identity}</span>
      <span className={styles.sourceOutlet}>{expert.outlet}</span>
    </>}>
      <strong className={styles.sourceTitle}>{expert.name}</strong>
      <span className={styles.sourceExcerpt}>{expert.view}</span>
    </FoundCard>)}
    <p className={styles.small}>{t('experts.note')}</p>
  </div>
}
