import { useEffect, useState, type Ref } from 'react'
import type { components } from '../../../contract/classroomTypes'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { ApiError } from '../../../contract/classroomClient'
import { ExternalIcon } from './icons'
import { OpenHead, PageFrame, PageText, VideoFrame } from './OpenPage'
import { useBackCloses } from './useBackCloses'
import styles from './Materials.module.css'

export type FoundPageRead = components['schemas']['SoloSearchPageView']

export type FoundPageLink = {
  url: string
  title: string
  outlet: string
  /** Asks the server to read it and say how it can be shown */
  load(signal: AbortSignal): Promise<FoundPageRead>
}

/** A page a search found, read in the same column or sheet: in a frame when the site allows it,
 * as plain text when it does not, and otherwise only the way out to the original. Not tied to
 * 專家怎麼說: any found page with a `load` can be shown. */
export function FoundPage({ page, back, backRef, onBack }: { page: FoundPageLink; back: string; backRef?: Ref<HTMLButtonElement>; onBack(): void }) {
  const { t } = useT('materials')
  useBackCloses(onBack)
  const [read, setRead] = useState<FoundPageRead | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  const [asText, setAsText] = useState(false)
  const [framed, setFramed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setRead(null)
    setFailure(null)
    setFramed(false)
    page.load(controller.signal).then(
      found => { if (!controller.signal.aborted) setRead(found) },
      error => { if (!controller.signal.aborted) setFailure(error ?? new Error('failed')) },
    )
    return () => controller.abort()
  }, [page, attempt])

  const inFrame = read?.display === 'embed' && read.frame_url !== null
  const hasText = read !== null && read.paragraphs.length > 0
  const text = hasText && (read.display === 'reader' || (inFrame && asText))
  return <div className={styles.open}>
    <OpenHead onBack={onBack} title={page.title} back={back} backRef={backRef} />
    <div className={styles.embed}>
      <div className={styles.embedBar}>
        <span className={styles.embedUrl}>{page.outlet}</span>
        {inFrame && hasText && <button type="button" className={styles.embedOpen} onClick={() => { setFramed(false); setAsText(shown => !shown) }}>{t(asText ? 'page.asPage' : 'page.asText')}</button>}
        <a className={styles.embedOpen} href={page.url} target="_blank" rel="noopener noreferrer"><ExternalIcon />{t('open.original')}</a>
      </div>
      {failure !== null
        ? <div className={styles.pageNotice} role="alert">
          <p>{failureText(t, failure)}</p>
          {/* Trying again cannot help once the activity ended */}
          {errorCode(failure) !== 'ACTIVITY_ENDED' && <button type="button" className={styles.outline} onClick={() => setAttempt(count => count + 1)}>{t('list.retry')}</button>}
        </div>
        : read === null
          ? <div className={styles.pageNotice} role="status"><span className={styles.spinner} aria-hidden="true" /><p>{t('page.loading')}</p></div>
          : text
            ? <div className={styles.pageText} role="region" aria-label={t('page.asText')} tabIndex={0}>
              <PageText paragraphs={read.paragraphs} />
              <p className={styles.small}>{t('open.readerNote')}</p>
            </div>
            : inFrame && read.frame_url
              ? <div className={styles.pageFrame}>
                {/* Under the frame: covered as soon as the page paints */}
                {!framed && <div className={styles.pageNotice} role="status"><span className={styles.spinner} aria-hidden="true" /><p>{t('page.loading')}</p></div>}
                <PageFrame src={read.frame_url} title={page.title} onLoad={() => setFramed(true)} />
              </div>
              : read.display === 'youtube' && read.video_id
                ? <VideoFrame videoId={read.video_id} title={page.title} />
                : <div className={styles.pageNotice} role="status">
                  <strong>{t('page.blockedTitle')}</strong>
                  <p>{t('page.blockedBody')}</p>
                  {/* The site may only have been slow: the server cannot always tell */}
                  <button type="button" className={styles.outline} onClick={() => setAttempt(count => count + 1)}>{t('list.retry')}</button>
                </div>}
    </div>
    {/* A browser never says a frame was refused: it stays blank or shows the browser's own broken page. */}
    {inFrame && hasText && !asText && <p className={styles.small}>{t('page.blank')}</p>}
  </div>
}

function failureText(t: ReturnType<typeof useT>['t'], error: unknown): string {
  const code = errorCode(error)
  if (code === 'ACTIVITY_ENDED') return t('search.ended')
  if (code === 'MATERIAL_BUSY' || (error instanceof ApiError && error.status === 429)) return errorMessage(t, error, 'materials')
  return t('page.failed')
}
