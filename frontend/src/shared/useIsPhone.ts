import { useEffect, useState } from 'react'

const PHONE = '(max-width: 767px)'
/** The main pointer is a mouse or trackpad. A computer zoomed to 200% is as narrow as a phone, but keeps this. */
const COMPUTER = '(hover: hover) and (pointer: fine)'

function matches(media: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(media).matches
}

function useMedia(media: string): boolean {
  const [on, setOn] = useState(() => matches(media))
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(media)
    const update = () => setOn(query.matches)
    update()
    query.addEventListener?.('change', update)
    return () => query.removeEventListener?.('change', update)
  }, [media])
  return on
}

/** Phone layout swaps the sidebar for a top bar; the breakpoint matches the CSS one. */
export function useIsPhone(): boolean {
  return useMedia(PHONE)
}

/** useNeedsComputer's answer outside a component. */
export function needsComputerNow(): boolean {
  return matches(PHONE) && !matches(COMPUTER)
}

/** For the pages that ask for a computer (老師的頁面、後台): narrow, and not a computer whose window
 * is only narrow or zoomed. */
export function useNeedsComputer(): boolean {
  const narrow = useMedia(PHONE)
  const computer = useMedia(COMPUTER)
  return narrow && !computer
}
