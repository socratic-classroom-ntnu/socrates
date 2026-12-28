import { useEffect, useState } from 'react'
import { api, type ActivityMaterial, type ActivityMaterialReader } from '../../../contract/classroomClient'
import { useT } from '../../../i18n/useT'
import { ChevronRight, ExternalIcon, InfoIcon, materialIcon } from './icons'
import { OpenHead, PageFrame, PageText, VideoFrame } from './OpenPage'
import { PdfViewer } from './PdfViewer'
import styles from './Materials.module.css'

type Props = {
  activityId: string
  items: ActivityMaterial[] | null
  failed: boolean
  onRetry(): void
  ended: boolean
  opened: string | null
  onOpen(id: string | null): void
  /** What the empty state offers instead (查一查), when there is somewhere else to go */
  emptyAction?: React.ReactNode
}

/** 老師的資料: the teacher's PDFs and links, opened on the site (V1-02 to V1-04, V1-13). */
export function MaterialsPanel({ activityId, items, failed, onRetry, ended, opened, onOpen, emptyAction }: Props) {
  const { t } = useT('materials')
  // The materials are deleted the moment the activity ends (an open one too): say so, never
  // "the teacher added none".
  if (ended) return <div className={styles.list}><div role="note" className={styles.endedNote}><InfoIcon />{t('list.ended')}</div></div>
  const current = items?.find(item => item.id === opened) ?? null
  if (current) return <MaterialView activityId={activityId} material={current} onBack={() => onOpen(null)} />
  if (failed) {
    return <div className={styles.empty} role="alert">
      <p>{t('list.failed')}</p>
      <button type="button" className={styles.outline} onClick={onRetry}>{t('list.retry')}</button>
    </div>
  }
  if (!items) return <p role="status" className={styles.notice}>{t('list.loading')}</p>
  return <div className={styles.list}>
    {items.length === 0
      ? <div className={styles.empty}>
        <span className={styles.emptyIcon}>{materialIcon('pdf')}</span>
        <strong>{t('list.emptyTitle')}</strong>
        <p>{t('list.emptyBody')}</p>
        {emptyAction}
      </div>
      : <>
        <div className={styles.listHead}><h3>{t('list.title')}</h3><span>{t('list.hint')}</span></div>
        {items.map(item => <button key={item.id} type="button" className={styles.item} onClick={() => onOpen(item.id)}>
          <span className={styles.itemIcon}>{materialIcon(item.display)}</span>
          <span className={styles.itemText}>
            <strong>{item.title}</strong>
            <span className={styles.itemMeta}>
              <span className={styles.kind}>{t(item.display === 'pdf' ? 'list.kindPdf' : item.display === 'youtube' ? 'list.kindVideo' : 'list.kindPage')}</span>
              {item.display === 'pdf' ? t('list.pdfMeta', { count: item.page_count ?? 0 }) : item.source}
            </span>
          </span>
          <span className={styles.itemChevron}><ChevronRight /></span>
        </button>)}
      </>}
  </div>
}

function MaterialView({ activityId, material, onBack }: { activityId: string; material: ActivityMaterial; onBack(): void }) {
  const { t } = useT('materials')
  if (material.display === 'pdf') {
    return <div className={styles.open}>
      <OpenHead onBack={onBack} title={material.title} href={material.url} />
      <PdfViewer activityId={activityId} materialId={material.id} title={material.title} />
    </div>
  }
  if (material.display === 'youtube' && material.video_id) {
    return <div className={styles.open}>
      <OpenHead onBack={onBack} title={material.title} href={material.url} label={t('open.youtube')} />
      <VideoFrame videoId={material.video_id} title={material.title} />
    </div>
  }
  if (material.display === 'embed' && material.url) {
    return <div className={styles.open}>
      <OpenHead onBack={onBack} title={material.title} />
      <div className={styles.embed}>
        <div className={styles.embedBar}>
          <span className={styles.embedUrl}>{material.url.replace(/^https?:\/\//, '')}</span>
          <a className={styles.embedOpen} href={material.url} target="_blank" rel="noopener noreferrer"><ExternalIcon />{t('open.original')}</a>
        </div>
        <PageFrame src={material.url} title={material.title} newTabs />
      </div>
    </div>
  }
  return <ReaderView activityId={activityId} material={material} onBack={onBack} />
}

function ReaderView({ activityId, material, onBack }: { activityId: string; material: ActivityMaterial; onBack(): void }) {
  const { t } = useT('materials')
  const [page, setPage] = useState<ActivityMaterialReader | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    setPage(null)
    setFailed(false)
    const path = `/activities/${encodeURIComponent(activityId)}/materials/${encodeURIComponent(material.id)}/reader`
    ;(api(path) as Promise<ActivityMaterialReader>).then(
      found => { if (live) setPage(found) },
      () => { if (live) setFailed(true) },
    )
    return () => { live = false }
  }, [activityId, material.id])
  return <div className={styles.open}>
    <OpenHead onBack={onBack} title={material.title} href={material.url} />
    <div className={styles.reader}>
      {failed && <p role="alert" className={styles.notice}>{t('open.failed')}</p>}
      {!failed && !page && <p role="status" className={styles.notice}>{t('open.loading')}</p>}
      {page && (page.paragraphs.length
        ? <PageText paragraphs={page.paragraphs} />
        : <p className={styles.notice}>{t('open.readerEmpty')}</p>)}
    </div>
    {page && page.paragraphs.length > 0 && <p className={styles.small}>{t('open.readerNote')}</p>}
  </div>
}
