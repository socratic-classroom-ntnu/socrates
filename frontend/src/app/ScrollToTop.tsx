import { useEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { isEditing } from '../shared/useVisualViewport'

/** The iPhone keyboard slides away after the page has changed, and Safari may move the page while it does. */
const KEYBOARD_MS = 1000

/**
 * A new page starts at its top; the window otherwise keeps the scroll of the page before it (the
 * sign-in form, scrolled up by the keyboard). Back and forward are left to the browser, and so are
 * links to a part of a page (#…).
 */
export function ScrollToTop() {
  const { pathname, hash } = useLocation()
  const type = useNavigationType()
  const shown = useRef(pathname)
  // An effect may run twice for the same page (StrictMode): the page it belongs to is what counts.
  const fresh = useRef(false)
  useEffect(() => {
    if (shown.current !== pathname) {
      shown.current = pathname
      fresh.current = type !== 'POP' && !hash
    }
    if (!fresh.current) return
    const toTop = () => { if (!isEditing()) window.scrollTo(0, 0) }
    window.scrollTo(0, 0)
    const viewport = window.visualViewport
    const stop = () => {
      fresh.current = false
      clearTimeout(timer)
      viewport?.removeEventListener('resize', toTop)
      for (const name of ['touchstart', 'wheel', 'keydown']) window.removeEventListener(name, stop)
    }
    const timer = setTimeout(stop, KEYBOARD_MS)
    viewport?.addEventListener('resize', toTop)
    // The student has started to use the page: it stays where they put it.
    for (const name of ['touchstart', 'wheel', 'keydown']) window.addEventListener(name, stop, { passive: true })
    return () => {
      clearTimeout(timer)
      viewport?.removeEventListener('resize', toTop)
      for (const name of ['touchstart', 'wheel', 'keydown']) window.removeEventListener(name, stop)
    }
    // Only a change of page counts; ?tab= and #… on the same page keep the scroll.
  }, [pathname])
  return null
}
