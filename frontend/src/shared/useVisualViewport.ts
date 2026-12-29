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

/**
 * The part of the page the student can see. On iPhone Safari an open keyboard leaves the layout
 * viewport as it is and only shrinks (and may scroll) the visual viewport, so anything fixed to
 * the bottom of the page ends up behind the keyboard. null where the browser has no visualViewport,
 * and while nothing is being typed into: Safari can keep reporting the area above a keyboard that
 * has already closed (after signing in), until the page is scrolled.
 */
export function useVisualViewport(enabled = true): VisibleArea | null {
  const [area, setArea] = useState<VisibleArea | null>(() => (enabled ? read() : null))
  useEffect(() => {
    const viewport = window.visualViewport
    if (!enabled || !viewport) return
    const update = () => setArea(read())
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    document.addEventListener('focusin', update)
    document.addEventListener('focusout', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      document.removeEventListener('focusin', update)
      document.removeEventListener('focusout', update)
    }
  }, [enabled])
  return enabled ? area : null
}
