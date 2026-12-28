import type { Ref } from 'react'
import { useT } from '../../../i18n/useT'
import { ChevronLeft, ExternalIcon } from './icons'
import { lookupText } from './selectedWords'
import styles from './Materials.module.css'

// What 老師的資料 and a page found by 查一查 share when opened on the site: the row on top, the
// frame another site is shown in, YouTube's player and the text the server read.

type OpenHeadProps = { onBack(): void; title: string; back?: string; backRef?: Ref<HTMLButtonElement>; href?: string | null; label?: string }

/** One row: back (icon, named by `back`: 老師的資料), the title cut to fit, and the way out to the original. */
export function OpenHead({ onBack, title, back, backRef, href, label }: OpenHeadProps) {
  const { t } = useT('materials')
  const outside = label ?? t('open.original')
  const backLabel = back ?? t('open.back')
  return <div className={styles.openHead}>
    <button ref={backRef} type="button" className={styles.back} aria-label={backLabel} title={backLabel} onClick={onBack}><ChevronLeft /></button>
    <h3 className={styles.openTitle} title={title}>{title}</h3>
    {href && <a className={styles.outlineLink} href={href} target="_blank" rel="noopener noreferrer" title={outside}><ExternalIcon /><span className={styles.linkLabel}>{outside}</span></a>}
  </div>
}

export function VideoFrame({ videoId, title }: { videoId: string; title: string }) {
  const { t } = useT('materials')
  return <div className={styles.video}>
    <iframe
      src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}?rel=0`}
      title={t('open.videoTitle', { title })}
      allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
    />
  </div>
}

// Neither can move the page the student is on (no allow-top-navigation). allow-same-origin is the
// framed site's own origin, never ours: the server does not offer this site itself in a frame.
const SANDBOX = 'allow-scripts allow-same-origin allow-forms'
const SANDBOX_WITH_TABS = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms'

/** Another site's page. newTabs: its links may open new tabs (a page the teacher chose). */
export function PageFrame({ src, title, newTabs = false, onLoad }: { src: string; title: string; newTabs?: boolean; onLoad?(): void }) {
  const { t } = useT('materials')
  return <iframe
    src={src}
    title={t('open.embedTitle', { title })}
    sandbox={newTabs ? SANDBOX_WITH_TABS : SANDBOX}
    referrerPolicy="no-referrer"
    onLoad={onLoad}
  />
}

/** The page's words as the server read them: plain text, never the page's HTML. */
export function PageText({ paragraphs }: { paragraphs: string[] }) {
  return <div {...lookupText} className={styles.readerText}>{paragraphs.map((text, index) => <p key={index}>{text}</p>)}</div>
}
