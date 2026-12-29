import { useEffect, useRef } from 'react'
import { forgetSoloSent, soloArrived } from './soloDraft'
import type { SoloAttemptView } from './soloView'

/** For every box the student writes to Socrates in. A message whose answer was lost stays in its
 * box; once `view` shows it stored after all, `letGo` gets its text, and the box must let go of it:
 * sent from there again, it would be a second message. Only that text: words written since stay. */
export function useSoloArrived(view: SoloAttemptView, pending: boolean, letGo: (text: string) => void) {
  const latest = useRef(letGo)
  latest.current = letGo
  useEffect(() => {
    const text = pending ? null : soloArrived(view)
    if (text === null) return
    forgetSoloSent(view)
    latest.current(text)
  }, [pending, view])
}
