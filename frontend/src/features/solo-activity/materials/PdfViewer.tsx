import { useEffect, useRef, useState } from 'react'
import { activityMaterialFile } from '../../../contract/classroomClient'
import { useT } from '../../../i18n/useT'
import { ChevronLeft, ChevronRight, MinusIcon, PlusIcon } from './icons'
import { loadPdf, type PdfDocument } from './pdfLoader'
import styles from './Materials.module.css'

const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]

/** A teacher's PDF drawn on the page (pdf.js): one page at a time, fit to the column, with zoom. */
export function PdfViewer({ activityId, materialId, title }: { activityId: string; materialId: string; title: string }) {
  const { t } = useT('materials')
  const [doc, setDoc] = useState<PdfDocument | null>(null)
  const [failed, setFailed] = useState(false)
  const [page, setPage] = useState(1)
  const [zoom, setZoom] = useState(2) // index into ZOOMS: 100%
  const [width, setWidth] = useState(0)
  const frame = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    let loaded: PdfDocument | null = null
    let live = true
    setDoc(null)
    setFailed(false)
    setPage(1)
    activityMaterialFile(activityId, materialId, controller.signal)
      .then(loadPdf)
      .then(opened => {
        loaded = opened
        if (live) setDoc(opened)
        else void opened.destroy()
      })
      .catch(() => { if (live) setFailed(true) })
    return () => {
      live = false
      controller.abort()
      if (loaded) void loaded.destroy()
    }
  }, [activityId, materialId])

  useEffect(() => {
    const element = frame.current
    if (!element) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [doc])

  useEffect(() => {
    if (!doc || !canvas.current || width <= 0) return
    let cancelled = false
    let task: { promise: Promise<void>; cancel(): void } | null = null
    void doc.getPage(page).then(pdfPage => {
      if (cancelled || !canvas.current) return
      const natural = pdfPage.getViewport({ scale: 1 })
      // 100% fits the page to the column (less the frame's padding); zoom goes from there.
      const fit = Math.max(0.1, (width - 24) / natural.width)
      const viewport = pdfPage.getViewport({ scale: fit * ZOOMS[zoom] })
      const ratio = window.devicePixelRatio || 1
      const element = canvas.current
      element.width = Math.floor(viewport.width * ratio)
      element.height = Math.floor(viewport.height * ratio)
      element.style.width = `${Math.floor(viewport.width)}px`
      element.style.height = `${Math.floor(viewport.height)}px`
      const context = element.getContext('2d')
      if (!context) return
      task = pdfPage.render({ canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] })
      task.promise.catch(() => undefined)
    })
    return () => { cancelled = true; task?.cancel() }
  }, [doc, page, zoom, width])

  const total = doc?.numPages ?? 0
  return <div className={styles.pdf}>
    <div role="toolbar" aria-label={t('pdf.toolbar')} className={styles.pdfTools}>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.prev')} title={t('pdf.prev')} disabled={!doc || page <= 1} onClick={() => setPage(value => value - 1)}><ChevronLeft /></button>
      <span aria-live="polite" className={styles.pdfPosition}>{doc ? t('pdf.position', { current: page, total }) : '…'}</span>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.next')} title={t('pdf.next')} disabled={!doc || page >= total} onClick={() => setPage(value => value + 1)}><ChevronRight /></button>
      <span className={styles.spacer} />
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.zoomOut')} title={t('pdf.zoomOut')} disabled={!doc || zoom <= 0} onClick={() => setZoom(value => value - 1)}><MinusIcon /></button>
      <span className={styles.pdfZoom}>{Math.round(ZOOMS[zoom] * 100)}%</span>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.zoomIn')} title={t('pdf.zoomIn')} disabled={!doc || zoom >= ZOOMS.length - 1} onClick={() => setZoom(value => value + 1)}><PlusIcon /></button>
    </div>
    <div ref={frame} className={styles.pdfFrame}>
      {failed
        ? <p role="alert" className={styles.notice}>{t('open.failed')}</p>
        : !doc
          ? <p role="status" className={styles.notice}>{t('open.loading')}</p>
          : <canvas ref={canvas} className={styles.pdfCanvas} role="img" aria-label={`${title} · ${t('pdf.page', { number: page })}`} />}
    </div>
  </div>
}
