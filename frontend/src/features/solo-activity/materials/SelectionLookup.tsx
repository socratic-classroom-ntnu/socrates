import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../../i18n/useT'
import { Button } from '../../../ui'
import { SearchIcon } from './icons'
import { selectedWords, shortWords, spotFor, stillGood, type SelectedWords, type Spot } from './selectedWords'
import { SEARCH_QUERY_LIMIT } from './useSoloSearch'
import styles from './Materials.module.css'

/** Wait this long after the selection last changed, so the button does not chase it (ms). */
const SETTLE = 200
/** A tap on the button clears the selection on a phone before its click arrives (ms). */
const TAP = 500

/** Before anything is touched: whether this device is used with a finger. */
const byFinger = () => typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches

const typing = (element: Element | null) => element instanceof HTMLElement && element.matches('input, textarea, select, [contenteditable="true"]')

type Props = {
  /** Never looked up, whole or in part: it is in what Socrates says to the student */
  studentName?: string
  onLookUp(words: string): void
}

/** 查「…」 beside the words a student selected. Selecting sends nothing; only pressing it searches,
 * once. The page shows it only while 查一查 can take a search. Tab goes to it, Esc puts it away and
 * leaves the selection as it is. */
export function SelectionLookup({ studentName, onLookUp }: Props) {
  const { t } = useT('materials')
  const [found, setFound] = useState<SelectedWords | null>(null)
  const [spot, setSpot] = useState<Spot | null>(null)
  const button = useRef<HTMLElement | null>(null)
  const touch = useRef(byFinger())
  const sent = useRef(false)
  const before = useRef<HTMLElement | null>(null)

  const place = useCallback(() => {
    if (!found) return
    if (!stillGood(found, studentName)) {
      setFound(null)
      return
    }
    const size = { width: button.current?.offsetWidth ?? 0, height: button.current?.offsetHeight ?? 0 }
    const next = spotFor(found, size, touch.current)
    setSpot(now => now && next && now.left === next.left && now.top === next.top ? now : next)
  }, [found, studentName])

  // After every render: first with the button's real size, then whenever the page changes under it
  // (a new message, another scenario, another tab).
  useLayoutEffect(place)

  useEffect(() => {
    let timer = 0
    let dragging = false
    let pressing = false
    const settle = (delay = SETTLE) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        pressing = false
        const next = selectedWords(SEARCH_QUERY_LIMIT, studentName)
        if (next) sent.current = false
        setFound(next)
      }, delay)
    }
    const onSelection = () => {
      if (pressing || dragging) return
      if (window.getSelection()?.isCollapsed !== false) setFound(null)
      settle()
    }
    const onDown = (event: PointerEvent) => {
      if (event.target instanceof Node && button.current?.contains(event.target)) {
        pressing = true
        window.clearTimeout(timer)
        return
      }
      touch.current = event.pointerType === 'touch'
      // A right click opens the copy menu: the button stays where it is.
      if (event.pointerType !== 'mouse' || event.button !== 0) return
      dragging = true
      window.clearTimeout(timer)
      setFound(null)
    }
    const onUp = () => {
      if (pressing) settle(TAP)
      else if (dragging) {
        dragging = false
        settle()
      }
    }
    document.addEventListener('selectionchange', onSelection)
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onUp, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('selectionchange', onSelection)
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onUp, true)
    }
  }, [studentName])

  // It follows the words when they scroll, and goes away with them.
  useEffect(() => {
    if (!found) return
    let frame = 0
    const follow = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => { frame = 0; place() })
    }
    window.addEventListener('scroll', follow, { capture: true, passive: true })
    window.addEventListener('resize', follow)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('scroll', follow, { capture: true })
      window.removeEventListener('resize', follow)
    }
  }, [found, place])

  const shown = found !== null && spot !== null
  useEffect(() => {
    if (!shown) return
    // Ahead of the page's own keys: Esc puts this away first, not the sheet behind it.
    function onKey(event: KeyboardEvent) {
      const onButton = document.activeElement === button.current
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (onButton) before.current?.focus({ preventScroll: true })
        setFound(null)
      } else if (event.key === 'Tab' && onButton) {
        // On from where the student was, not from the end of the page.
        event.stopPropagation()
        before.current?.focus({ preventScroll: true })
        setFound(null)
      } else if (event.key === 'Tab' && !event.shiftKey && !typing(document.activeElement)) {
        event.preventDefault()
        event.stopPropagation()
        before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
        button.current?.focus({ preventScroll: true })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])

  if (!found) return null
  // In the phone's sheet the button belongs to the sheet: everything outside it is out of reach.
  const host = found.region.closest<HTMLElement>('[role="dialog"]') ?? document.body
  return createPortal(<span ref={element => { button.current = element?.querySelector('button') ?? null }}>
    <Button
      variant="outline"
      className={styles.lookup}
      style={spot ?? { visibility: 'hidden', left: 0, top: 0 }}
      aria-label={t('search.lookUp', { words: found.words })}
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        if (sent.current) return
        sent.current = true
        const good = stillGood(found, studentName)
        window.getSelection()?.removeAllRanges()
        setFound(null)
        if (good) onLookUp(found.words)
      }}
    ><SearchIcon />{t('search.lookUp', { words: shortWords(found.words) })}</Button>
  </span>, host)
}
