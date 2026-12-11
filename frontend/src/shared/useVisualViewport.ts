import { useEffect, useState } from 'react'

export type VisibleArea = { top: number; height: number }

function read(): VisibleArea | null {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  return viewport ? { top: viewport.offsetTop, height: viewport.height } : null
}

/**
 * The part of the page the student can see. On iPhone Safari an open keyboard leaves the layout
 * viewport as it is and only shrinks (and may scroll) the visual viewport, so anything fixed to
 * the bottom of the page ends up behind the keyboard. null where the browser has no visualViewport.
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
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [enabled])
  return enabled ? area : null
}
