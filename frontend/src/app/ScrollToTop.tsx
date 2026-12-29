import { useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigationType } from 'react-router-dom'
import { isEditing } from '../shared/useVisualViewport'

/** The iPhone keyboard slides away after the page has changed, and Safari may move the page while it does. */
const KEYBOARD_MS = 1000
const USED = ['touchstart', 'mousedown', 'wheel', 'keydown']

/** Calls `stop` once the student starts to use the page: from then on it stays where they put it. */
function whenUsed(stop: () => void): () => void {
  for (const name of USED) window.addEventListener(name, stop, { passive: true })
  return () => { for (const name of USED) window.removeEventListener(name, stop) }
}

/** A page just opened stays at its top while the keyboard of the page before it slides away. */
function holdTop(): () => void {
  const toTop = () => { if (!isEditing()) window.scrollTo(0, 0) }
  window.scrollTo(0, 0)
  const viewport = window.visualViewport
  const stop = () => {
    clearTimeout(timer)
    viewport?.removeEventListener('resize', toTop)
    forget()
  }
  const timer = setTimeout(stop, KEYBOARD_MS)
  viewport?.addEventListener('resize', toTop)
  const forget = whenUsed(stop)
  return stop
}

/** Goes back to `top` as soon as the page is long enough again; what it shows may still be loading. */
function returnTo(top: number): () => void {
  let stop = () => {}
  const tryIt = () => {
    if (document.documentElement.scrollHeight - window.innerHeight < top) return
    if (window.scrollY < top) window.scrollTo(0, top)
    stop()
  }
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(tryIt) : null
  const forget = whenUsed(() => stop())
  stop = () => { observer?.disconnect(); forget() }
  observer?.observe(document.body)
  return stop
}

/**
 * A new page starts at its top; the window otherwise keeps the scroll of the page before it (the
 * sign-in form, scrolled up by the keyboard). Back and forward are the browser's, but it gives up
 * when the page is still short because its data is being read again: then this finishes the job.
 * Links to a part of a page (#…) are left alone.
 */
export function ScrollToTop() {
  const { pathname, hash, key } = useLocation()
  const type = useNavigationType()
  const shown = useRef(pathname)
  // An effect may run twice for the same page (StrictMode): the page it belongs to is what counts.
  const arrived = useRef<'new' | 'back' | null>(null)
  const tops = useRef(new Map<string, number>())
  const entry = useRef(key)
  useLayoutEffect(() => { entry.current = key }, [key])
  useEffect(() => {
    const remember = () => { tops.current.set(entry.current, window.scrollY) }
    // Going back, the browser may scroll before the page has changed: not where this page was left.
    const leave = () => { entry.current = '' }
    window.addEventListener('scroll', remember, { passive: true })
    window.addEventListener('popstate', leave, true)
    return () => {
      window.removeEventListener('scroll', remember)
      window.removeEventListener('popstate', leave, true)
    }
  }, [])
  // Read before the browser reports the scroll of the page now being shown.
  const top = useRef(0)
  useLayoutEffect(() => {
    if (shown.current !== pathname) {
      shown.current = pathname
      arrived.current = hash ? null : type === 'POP' ? 'back' : 'new'
      top.current = tops.current.get(key) ?? 0
    }
    if (arrived.current === 'new') return holdTop()
    if (arrived.current === 'back' && top.current > 0) return returnTo(top.current)
    // Only a change of page counts; ?tab= and #… on the same page keep the scroll.
  }, [pathname])
  return null
}
