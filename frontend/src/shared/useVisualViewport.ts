import { useEffect, useState } from 'react'

export type VisibleArea = { top: number; height: number }

const NOT_TYPED = ['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']

/** Whether the focus is in something typed into, so an on-screen keyboard may be open. */
export function isEditing(): boolean {
  const element = document.activeElement
  if (element instanceof HTMLInputElement) return !NOT_TYPED.includes(element.type)
  return element instanceof HTMLTextAreaElement || (element instanceof HTMLElement && element.isContentEditable)
}

function read(): VisibleArea | null {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  return viewport && isEditing() ? { top: viewport.offsetTop, height: viewport.height } : null
}

/** A click follows its press at once; without one (the keyboard's Done), this long after the typing stopped. */
const SETTLE_MS = 300

/**
 * The part of the page the student can see. On iPhone Safari an open keyboard leaves the layout
 * viewport as it is and only shrinks (and may scroll) the visual viewport, so anything fixed to
 * the bottom of the page ends up behind the keyboard. null where the browser has no visualViewport,
 * and while nothing is being typed into: Safari can keep reporting the area above a keyboard that
 * has already closed (after signing in), until the page is scrolled.
 *
 * Pressing a button takes the focus out of the text box before the click arrives. The area is held
 * until the click is done, or the button would move away from under the finger. It never waits for
 * the viewport to report the keyboard closed: Safari may not.
 */
export function useVisualViewport(enabled = true): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(() => (enabled ? read() : null))
  useEffect(() => {
    const viewport = window.visualViewport
    if (!enabled || !viewport) return
    let pressed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      timer = undefined
      if (!pressed || isEditing()) setArea(read())
    }
    const settleIn = (ms: number) => {
      clearTimeout(timer)
      timer = setTimeout(settle, ms)
    }
    const update = () => {
      if (isEditing()) {
        clearTimeout(timer)
        settle()
      } else if (timer === undefined) settle()
    }
    const onFocusOut = () => settleIn(SETTLE_MS)
    const onPress = () => { pressed = true }
    const onRelease = () => {
      pressed = false
      if (!isEditing()) settleIn(SETTLE_MS)
    }
    // Captured on the way in; the timer runs once the button has had its click.
    const onClick = () => { if (!isEditing()) settleIn(0) }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', onFocusOut)
    window.addEventListener('pointerdown', onPress, true)
    window.addEventListener('pointerup', onRelease, true)
    window.addEventListener('pointercancel', onRelease, true)
    window.addEventListener('click', onClick, true)
    return () => {
      clearTimeout(timer)
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', onFocusOut)
      window.removeEventListener('pointerdown', onPress, true)
      window.removeEventListener('pointerup', onRelease, true)
      window.removeEventListener('pointercancel', onRelease, true)
      window.removeEventListener('click', onClick, true)
    }
  }, [enabled])
  return enabled ? area : null
}
