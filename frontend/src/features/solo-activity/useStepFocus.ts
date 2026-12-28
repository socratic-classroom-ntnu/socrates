import { useEffect, useRef } from 'react'
import { can, type SoloAttemptView } from './soloView'

/** The card that asks the student 對／不太對: a scenario's or the final one, never both. */
export const CARD_ID = 'solo-card'

/** The answer box, when there is one now. */
export function focusAnswer() {
  document.getElementById('solo-answer')?.focus()
}

/** What the student acts on now: a card (named by its summary) or this scenario's answer box. */
function stepOf(view: SoloAttemptView | null): string | null {
  if (!view) return null
  if (view.state === 'reflecting' && view.final_summary) return `card:${view.final_digest}`
  if (view.candidate_summary) return `card:${view.summary_digest}`
  return can(view, 'send_message') ? `answer:${view.scenario_index}` : null
}

/** A new step takes the place of the box or button the focus was in, which leaves a keyboard user
 * nowhere: put it on the card, or in the next answer box. Never on a first load, never away from
 * something the student is using, and never into the box on a touch screen (its keyboard would come
 * up). A card is focused as a whole, not its button, so a key still being pressed confirms nothing. */
export function useStepFocus(view: SoloAttemptView | null) {
  const step = stepOf(view)
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (step === null) return
    const before = last.current
    last.current = step
    if (before === null || before === step) return
    const active = document.activeElement
    if (active && active !== document.body && !active.matches(':disabled')) return
    if (step.startsWith('card:')) document.getElementById(CARD_ID)?.focus({ preventScroll: true })
    else if (window.matchMedia?.('(pointer: fine)').matches) focusAnswer()
  }, [step])
}
