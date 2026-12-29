import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../../i18n/useT'
import styles from './Materials.module.css'

export type DrawerHeight = 'half' | 'full'

type Props = {
  height: DrawerHeight
  onHeight(height: DrawerHeight): void
  onClose(): void
  /** Where focus goes back on close (Safari does not focus a tapped button) */
  opener?: HTMLElement | null
  children: ReactNode
}

const DRAG = 40
const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'

/** On a phone, 老師的資料 and 查一查 open in a sheet from the bottom (V1-14b to V1-14e): half the
 * screen, or all of it; drag or tap the handle to change, Esc or the backdrop to close. Focus
 * stays inside while it is open and goes back where it was when it closes. */
export function SideDrawer({ height, onHeight, onClose, opener, children }: Props) {
  const { t } = useT('materials')
  const sheet = useRef<HTMLElement>(null)
  const start = useRef<number | null>(null)
  // A drag already changed the height: the click that follows it does not change it back.
  const dragged = useRef(false)

  const back = useRef(opener)
  useEffect(() => {
    const before = back.current ?? document.activeElement
    const first = sheet.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? sheet.current
    first?.focus()
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = overflow
      if (before instanceof HTMLElement) before.focus()
    }
  }, [])

  // Esc closes it wherever focus is (an opened item can leave focus on the page behind).
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close.current()
    }
    document.addEventListener('keydown', onEscape)
    return () => document.removeEventListener('keydown', onEscape)
  }, [])

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'Tab' || !sheet.current) return
    const items = [...sheet.current.querySelectorAll<HTMLElement>(FOCUSABLE)]
    if (!items.length) return
    const [first, last] = [items[0], items[items.length - 1]]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    start.current = event.clientY
  }
  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    if (start.current === null) return
    const moved = event.clientY - start.current
    start.current = null
    dragged.current = Math.abs(moved) > DRAG
    if (moved < -DRAG) onHeight('full')
    else if (moved > DRAG) {
      if (height === 'full') onHeight('half')
      else onClose()
    }
  }

  return createPortal(<>
    <div className={styles.drawerBackdrop} aria-hidden="true" onClick={onClose} />
    <section
      ref={sheet}
      role="dialog"
      aria-modal="true"
      aria-label={t('drawer.label')}
      tabIndex={-1}
      className={height === 'full' ? `${styles.drawer} ${styles.drawerFull}` : styles.drawer}
      onKeyDown={onKeyDown}
    >
      <div className={styles.drawerHead}>
        <button
          type="button"
          className={styles.drawerHandle}
          aria-label={t(height === 'full' ? 'drawer.lower' : 'drawer.raise')}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onClick={() => {
            if (dragged.current) dragged.current = false
            else onHeight(height === 'full' ? 'half' : 'full')
          }}
        ><span /></button>
        <button type="button" className={styles.drawerClose} aria-label={t('drawer.close')} onClick={onClose}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      {children}
    </section>
  </>, document.body)
}
