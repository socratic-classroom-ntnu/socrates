import type { ReactNode } from 'react'
import { useT } from '../../../i18n/useT'
import { ChevronRight, ExternalIcon } from './icons'
import styles from './Materials.module.css'

type Props = {
  url: string
  position: number
  /** The activity ended: the server reads no more pages, so the card links to the original */
  ended: boolean
  onOpen(position: number): void
  /** The first line, before what the card does: where it is from */
  meta: ReactNode
  children: ReactNode
}

/** One result of 查一查. It opens right here (FoundPage) while the activity is open, and is a link
 * to the original in a new tab once it ended. */
export function FoundCard({ url, position, ended, onOpen, meta, children }: Props) {
  const { t } = useT('materials')
  const inside = <>
    <span className={styles.sourceMeta}>
      {meta}
      <span className={styles.sourceOpen}>{ended ? <>{t('open.original')}<ExternalIcon /></> : <>{t('experts.open')}<ChevronRight /></>}</span>
    </span>
    {children}
  </>
  return ended
    ? <a data-found={position} className={styles.source} href={url} target="_blank" rel="noopener noreferrer">{inside}</a>
    : <button type="button" data-found={position} className={`${styles.source} ${styles.sourceButton}`} onClick={() => onOpen(position)}>{inside}</button>
}
