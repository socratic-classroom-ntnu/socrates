import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { useT } from '../../i18n/useT'

/** One width for the whole browser, not per account: it is about the screen, not the student. */
export const BOARD_WIDTH_KEY = 'solo:board-width'
const DEFAULT_PERCENT = 42
const MAX_PERCENT = 55
const MIN_PX = 300
const KEY_STEP = 2

function readSaved(): number | null {
  try {
    const raw = window.localStorage.getItem(BOARD_WIDTH_KEY)
    const value = raw ? Number(raw) : NaN
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

function save(percent: number | null) {
  try {
    if (percent === null) window.localStorage.removeItem(BOARD_WIDTH_KEY)
    else window.localStorage.setItem(BOARD_WIDTH_KEY, String(percent))
  } catch {
    // A width that cannot be remembered must never block the conversation.
  }
}

/** The same limits the CSS clamp() holds, so the line and aria-valuenow stay where the column is. */
function clampPercent(percent: number, width: number): number {
  const min = width > 0 ? (MIN_PX / width) * 100 : 0
  return Math.round(Math.min(MAX_PERCENT, Math.max(min, percent)) * 10) / 10
}

/**
 * The dialogue page's two columns on desktop, with a line the student can drag to give the
 * scenario or the conversation more room. On phone the columns stack and the line is hidden (CSS).
 */
export function SoloColumns({ board, children }: { board: ReactNode; children: ReactNode }) {
  const { t } = useT('solo')
  const columns = useRef<HTMLDivElement>(null)
  const [percent, setPercent] = useState<number | null>(() => {
    const saved = readSaved()
    return saved === null ? null : clampPercent(saved, 0)
  })
  const [dragging, setDragging] = useState(false)
  // The saved width is a preference; where the column really is depends on this screen's width
  // (300px may be more than the saved share on a narrower one), so the line and its value follow that.
  const [measured, setMeasured] = useState(0)
  const shown = clampPercent(percent ?? DEFAULT_PERCENT, measured)

  function width() {
    return columns.current?.getBoundingClientRect().width ?? 0
  }

  useLayoutEffect(() => {
    const update = () => setMeasured(columns.current?.getBoundingClientRect().width ?? 0)
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])

  function fromPointer(clientX: number) {
    const rect = columns.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return null
    return clampPercent(((clientX - rect.left) / rect.width) * 100, rect.width)
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setDragging(true)
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!dragging) return
    const next = fromPointer(event.clientX)
    if (next !== null) setPercent(next)
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!dragging) return
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    setDragging(false)
    if (percent !== null) save(percent)
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.key === 'ArrowRight' ? KEY_STEP : event.key === 'ArrowLeft' ? -KEY_STEP : 0
    if (!step) return
    event.preventDefault()
    const now = width()
    const next = clampPercent(clampPercent(percent ?? DEFAULT_PERCENT, now) + step, now)
    setPercent(next)
    save(next)
  }

  function reset() {
    setPercent(null)
    save(null)
  }

  const style = percent === null ? undefined : { '--solo-board-width': `${percent}%` } as CSSProperties
  return <div ref={columns} className={`solo-dialogue__columns${dragging ? ' solo-dialogue__columns--resizing' : ''}`} style={style}>
    {board}
    <div
      className="solo-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('dialogue.resize')}
      aria-valuenow={Math.round(shown)}
      aria-valuemax={MAX_PERCENT}
      title={t('dialogue.resizeHint')}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={reset}
      onKeyDown={onKeyDown}
    />
    {children}
  </div>
}
