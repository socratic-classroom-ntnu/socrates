import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { activityMaterialFile } from '../../../contract/classroomClient'
import { useT } from '../../../i18n/useT'
import { ChevronLeft, ChevronRight, FitWidthIcon, MinusIcon, PlusIcon } from './icons'
import { loadPdf, type PdfDocument, type PdfPage } from './pdfLoader'
import styles from './Materials.module.css'

/** The zoom buttons step through these; a pinch or Ctrl+wheel can land anywhere between the ends. */
const STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]
const MIN_ZOOM = STEPS[0]
const MAX_ZOOM = STEPS[STEPS.length - 1]
/** The frame's padding and the gap between pages (px), as in Materials.module.css. */
const PAD = 12
const GAP = 12
/** Pages within this many screens above or below the view are drawn; the rest are blank boxes. */
const NEAR = 1
/** Wait this long after the last zoom change before drawing again at the new resolution (ms). */
const SETTLE = 160
/** iOS Safari refuses canvases larger than about 16.7M pixels. */
const MAX_PIXELS = 16_000_000

type Size = { width: number; height: number }
/** A document point: which page, how far across and down it (0–1), and where it should sit in the frame. */
type Anchor = { index: number; x: number; y: number; screenX: number; screenY: number }

const clampZoom = (value: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value))

/**
 * A teacher's PDF drawn on the page (pdf.js), like any PDF reader: the pages run on one below the
 * other and scroll; only those near the view are drawn. Zoom with the buttons, two fingers (phone,
 * trackpad) or Ctrl+wheel, around the point under the fingers or pointer; the zoom stays inside the
 * PDF, never the whole site, and pages are drawn again at the new size so the text stays sharp.
 */
export function PdfViewer({ activityId, materialId, title }: { activityId: string; materialId: string; title: string }) {
  const { t } = useT('materials')
  const [doc, setDoc] = useState<PdfDocument | null>(null)
  const [failed, setFailed] = useState(false)
  const [current, setCurrent] = useState(1)
  const [zoom, setZoom] = useState(1) // 1 fits the page to the column
  const [drawnZoom, setDrawnZoom] = useState(1) // the zoom the pages were last drawn at
  const [moved, setMoved] = useState(0) // bumped when a pinch pans without changing the zoom
  const [width, setWidth] = useState(0)
  const [sizes, setSizes] = useState<Record<number, Size>>({}) // each page's size at scale 1, once known
  const [near, setNear] = useState<Set<number>>(() => new Set([1]))
  const frame = useRef<HTMLDivElement>(null)
  const pages = useRef<(HTMLDivElement | null)[]>([])
  const anchor = useRef<Anchor | null>(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  useEffect(() => {
    const controller = new AbortController()
    let loaded: PdfDocument | null = null
    let live = true
    setDoc(null)
    setFailed(false)
    setCurrent(1)
    setSizes({})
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

  // The first page's size stands in for pages not opened yet (most PDFs keep one page size).
  useEffect(() => {
    if (!doc) return
    let live = true
    void doc.getPage(1).then(page => {
      const { width: w, height: h } = page.getViewport({ scale: 1 })
      if (live) setSizes(known => known[1] ? known : { ...known, 1: { width: w, height: h } })
    }).catch(() => undefined)
    return () => { live = false }
  }, [doc])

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

  // Draw again at the new resolution once the zoom stops changing; until then the pages stretch.
  useEffect(() => {
    if (drawnZoom === zoom) return
    const timer = window.setTimeout(() => setDrawnZoom(zoom), SETTLE)
    return () => window.clearTimeout(timer)
  }, [zoom, drawnZoom])

  const total = doc?.numPages ?? 0
  const base = sizes[1]
  // 100% fits the first page to the column (less the frame's padding); zoom goes from there.
  const fit = base && width > 0 ? Math.max(0.1, (width - PAD * 2) / base.width) : 0
  const sizeOf = (number: number): Size | null => {
    const natural = sizes[number] ?? base
    return natural && fit ? { width: natural.width * fit * zoom, height: natural.height * fit * zoom } : null
  }

  /** Which pages are near the view, and which one the reader is on (the one across the upper third). */
  const look = useCallback(() => {
    const element = frame.current
    if (!element || !total) return
    const top = element.scrollTop
    const view = element.clientHeight
    const margin = view * NEAR
    const probe = top + view / 3
    const nearby = new Set<number>()
    let on = 0
    pages.current.slice(0, total).forEach((page, index) => {
      if (!page) return
      const start = page.offsetTop
      const end = start + page.offsetHeight
      if (start <= top + view + margin && end >= top - margin) nearby.add(index + 1)
      if (!on && end > probe) on = index + 1
    })
    setNear(previous => previous.size === nearby.size && [...nearby].every(number => previous.has(number)) ? previous : nearby)
    if (on) setCurrent(on)
  }, [total])

  useEffect(() => {
    const element = frame.current
    if (!element) return
    let pending = 0
    const onScroll = () => {
      if (pending) return
      pending = window.requestAnimationFrame(() => { pending = 0; look() })
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    return () => { element.removeEventListener('scroll', onScroll); if (pending) window.cancelAnimationFrame(pending) }
  }, [look])

  // Laid out again after a zoom: scroll so the anchored point sits under the fingers or pointer.
  useLayoutEffect(() => {
    const element = frame.current
    const held = anchor.current
    anchor.current = null
    if (element && held) {
      const page = pages.current[held.index]
      if (page) {
        element.scrollLeft = page.offsetLeft + held.x * page.offsetWidth - held.screenX
        element.scrollTop = page.offsetTop + held.y * page.offsetHeight - held.screenY
      }
    }
    look()
  }, [zoom, moved, fit, sizes, look])

  /** The document point now at (screenX, screenY), measured from the frame's inner corner. */
  const pin = useCallback((screenX: number, screenY: number): Anchor | null => {
    const element = frame.current
    if (!element) return null
    const x = element.scrollLeft + screenX
    const y = element.scrollTop + screenY
    const list = pages.current.slice(0, total)
    let index = list.findIndex(page => page && y < page.offsetTop + page.offsetHeight + GAP / 2)
    if (index < 0) index = list.length - 1
    const page = list[index]
    if (!page || !page.offsetWidth || !page.offsetHeight) return null
    return { index, x: (x - page.offsetLeft) / page.offsetWidth, y: (y - page.offsetTop) / page.offsetHeight, screenX, screenY }
  }, [total])

  const zoomAround = useCallback((next: number, screenX: number, screenY: number) => {
    anchor.current = pin(screenX, screenY)
    setZoom(clampZoom(next))
  }, [pin])

  /** The buttons zoom around the middle of the view. */
  const zoomFromButton = (next: number) => {
    const element = frame.current
    zoomAround(next, (element?.clientWidth ?? 0) / 2, (element?.clientHeight ?? 0) / 2)
  }

  // Two fingers, Ctrl+wheel (also how a trackpad pinch arrives in Chrome, Edge and Firefox) and
  // Safari's gesture events. The listeners are not passive, so the browser never zooms the whole site.
  useEffect(() => {
    const element = frame.current
    if (!element || !doc) return
    const local = (clientX: number, clientY: number) => {
      const box = element.getBoundingClientRect()
      return { x: clientX - box.left - element.clientLeft, y: clientY - box.top - element.clientTop }
    }
    let pinch: { distance: number; zoom: number; anchor: Anchor } | null = null
    const fingers = (touches: TouchList) => {
      const [a, b] = [touches[0], touches[1]]
      const middle = local((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2)
      return { distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), ...middle }
    }
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 2) { pinch = null; return }
      const now = fingers(event.touches)
      const held = pin(now.x, now.y)
      pinch = held && now.distance > 0 ? { distance: now.distance, zoom: zoomRef.current, anchor: held } : null
    }
    const onTouchMove = (event: TouchEvent) => {
      if (!pinch || event.touches.length !== 2) return
      event.preventDefault()
      const now = fingers(event.touches)
      // The pinched point follows the fingers: spreading them zooms, moving both pans.
      anchor.current = { ...pinch.anchor, screenX: now.x, screenY: now.y }
      setZoom(clampZoom(pinch.zoom * now.distance / pinch.distance))
      setMoved(count => count + 1)
    }
    const onTouchEnd = (event: TouchEvent) => { if (event.touches.length < 2) pinch = null }
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      const step = Math.max(-25, Math.min(25, event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY))
      const at = local(event.clientX, event.clientY)
      zoomAround(zoomRef.current * Math.exp(-step * 0.01), at.x, at.y)
    }
    type Gesture = Event & { scale: number; clientX: number; clientY: number }
    let gesture: { zoom: number; anchor: Anchor } | null = null
    const onGestureStart = (event: Event) => {
      event.preventDefault()
      const at = local((event as Gesture).clientX, (event as Gesture).clientY)
      const held = pin(at.x, at.y)
      gesture = held ? { zoom: zoomRef.current, anchor: held } : null
    }
    const onGestureChange = (event: Event) => {
      event.preventDefault()
      if (!gesture) return
      anchor.current = gesture.anchor
      setZoom(clampZoom(gesture.zoom * (event as Gesture).scale))
    }
    const onGestureEnd = (event: Event) => { event.preventDefault(); gesture = null }
    element.addEventListener('touchstart', onTouchStart, { passive: true })
    element.addEventListener('touchmove', onTouchMove, { passive: false })
    element.addEventListener('touchend', onTouchEnd, { passive: true })
    element.addEventListener('touchcancel', onTouchEnd, { passive: true })
    element.addEventListener('wheel', onWheel, { passive: false })
    element.addEventListener('gesturestart', onGestureStart)
    element.addEventListener('gesturechange', onGestureChange)
    element.addEventListener('gestureend', onGestureEnd)
    return () => {
      element.removeEventListener('touchstart', onTouchStart)
      element.removeEventListener('touchmove', onTouchMove)
      element.removeEventListener('touchend', onTouchEnd)
      element.removeEventListener('touchcancel', onTouchEnd)
      element.removeEventListener('wheel', onWheel)
      element.removeEventListener('gesturestart', onGestureStart)
      element.removeEventListener('gesturechange', onGestureChange)
      element.removeEventListener('gestureend', onGestureEnd)
    }
  }, [doc, pin, zoomAround])

  /** The page buttons jump to the top of that page. */
  const goTo = (number: number) => {
    const target = Math.min(total, Math.max(1, number))
    setCurrent(target)
    const element = frame.current
    const page = pages.current[target - 1]
    if (element && page) element.scrollTop = page.offsetTop - PAD
  }

  const onPageSize = useCallback((number: number, size: Size) => {
    setSizes(known => {
      const had = known[number]
      return had && had.width === size.width && had.height === size.height ? known : { ...known, [number]: size }
    })
  }, [])

  const nextStep = STEPS.find(step => step > zoom + 0.001)
  const previousStep = [...STEPS].reverse().find(step => step < zoom - 0.001)
  return <div className={styles.pdf}>
    <div role="toolbar" aria-label={t('pdf.toolbar')} className={styles.pdfTools}>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.prev')} title={t('pdf.prev')} disabled={!doc || current <= 1} onClick={() => goTo(current - 1)}><ChevronLeft /></button>
      <span aria-live="polite" className={styles.pdfPosition}>{doc ? t('pdf.position', { current, total }) : '…'}</span>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.next')} title={t('pdf.next')} disabled={!doc || current >= total} onClick={() => goTo(current + 1)}><ChevronRight /></button>
      <span className={styles.spacer} />
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.zoomOut')} title={t('pdf.zoomOut')} disabled={!doc || previousStep === undefined} onClick={() => { if (previousStep !== undefined) zoomFromButton(previousStep) }}><MinusIcon /></button>
      <span className={styles.pdfZoom}>{Math.round(zoom * 100)}%</span>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.zoomIn')} title={t('pdf.zoomIn')} disabled={!doc || nextStep === undefined} onClick={() => { if (nextStep !== undefined) zoomFromButton(nextStep) }}><PlusIcon /></button>
      <button type="button" className={styles.toolSquare} aria-label={t('pdf.fitWidth')} title={t('pdf.fitWidth')} disabled={!doc || Math.abs(zoom - 1) < 0.001} onClick={() => zoomFromButton(1)}><FitWidthIcon /></button>
    </div>
    <div ref={frame} className={styles.pdfFrame} tabIndex={doc ? 0 : undefined} role={doc ? 'region' : undefined} aria-label={doc ? t('pdf.pages', { title }) : undefined}>
      {failed
        ? <p role="alert" className={styles.notice}>{t('open.failed')}</p>
        : !doc
          ? <p role="status" className={styles.notice}>{t('open.loading')}</p>
          : <div className={styles.pdfStack}>
            {Array.from({ length: total }, (_, index) => {
              const number = index + 1
              const size = sizeOf(number)
              return <div
                key={number}
                ref={element => { pages.current[index] = element }}
                className={styles.pdfPage}
                style={size ? { width: `${size.width}px`, height: `${size.height}px` } : undefined}
                role="img"
                aria-label={`${title} · ${t('pdf.page', { number })}`}
              >
                {size && near.has(number) && <PageCanvas doc={doc} number={number} scale={fit * drawnZoom} onSize={onPageSize} />}
              </div>
            })}
          </div>}
    </div>
  </div>
}

/**
 * One page, drawn at `scale` into a fresh canvas that takes the old one's place only once it is
 * done, so a zoom never flashes white. The canvas fills its page box, so between draws it stretches.
 */
function PageCanvas({ doc, number, scale, onSize }: { doc: PdfDocument; number: number; scale: number; onSize(number: number, size: Size): void }) {
  const holder = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let cancelled = false
    let task: { promise: Promise<void>; cancel(): void } | null = null
    void doc.getPage(number).then((page: PdfPage) => {
      if (cancelled || !holder.current) return
      const natural = page.getViewport({ scale: 1 })
      onSize(number, { width: natural.width, height: natural.height })
      const viewport = page.getViewport({ scale })
      let ratio = window.devicePixelRatio || 1
      const pixels = viewport.width * viewport.height * ratio * ratio
      if (pixels > MAX_PIXELS) ratio *= Math.sqrt(MAX_PIXELS / pixels)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.floor(viewport.width * ratio))
      canvas.height = Math.max(1, Math.floor(viewport.height * ratio))
      canvas.className = styles.pdfCanvas
      const context = canvas.getContext('2d')
      if (!context) return
      task = page.render({ canvasContext: context, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] })
      task.promise.then(() => {
        if (!cancelled && holder.current) holder.current.replaceChildren(canvas)
      }, () => undefined)
    }).catch(() => undefined)
    return () => { cancelled = true; task?.cancel() }
  }, [doc, number, scale, onSize])
  return <div ref={holder} className={styles.pdfCanvasHolder} />
}
