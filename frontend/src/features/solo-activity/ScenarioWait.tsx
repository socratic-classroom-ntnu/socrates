import { useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../contract/classroomClient'
import type { components } from '../../contract/classroomTypes'
import { useT } from '../../i18n/useT'
import styles from './ScenarioWait.module.css'

/** The longest a start is held back; after it the student starts with the original. */
export const SCENARIO_WAIT_MS = 30_000
const CHECK_EVERY_MS = 1500

type Check = components['schemas']['ScenarioTranslationView']

/** `asked`, or null once `ms` have passed without an answer. */
async function within<T>(asked: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), ms) })
  try {
    return await Promise.race([asked, late])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Before a new attempt: while the scenario is still being translated for this student, look again
 * every few moments. `ready` resolves true when it is time to start, and false when the student has
 * left the page, which then starts nothing.
 */
export function useScenarioWait(activityId: string) {
  const [waiting, setWaiting] = useState(false)
  const visit = useRef(0)
  useEffect(() => () => { visit.current += 1 }, [activityId])

  async function ready(): Promise<boolean> {
    const mine = visit.current
    const here = () => visit.current === mine
    const deadline = Date.now() + SCENARIO_WAIT_MS
    let held = false
    while (here() && Date.now() < deadline) {
      try {
        const asked: Promise<Check> = api(`/solo/activities/${activityId}/scenario-translation`)
        const check = await within(asked, deadline - Date.now())
        if (!check?.translating) break
      } catch (error) {
        // Before any waiting, or when the server refuses: starting says what is wrong. A lost
        // connection in the middle of the wait is tried again.
        if (!held || (error instanceof ApiError && error.status < 500)) break
      }
      if (!here()) break
      held = true
      setWaiting(true)
      await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(CHECK_EVERY_MS, deadline - Date.now()))))
    }
    if (here()) setWaiting(false)
    return here()
  }

  return { waiting, ready }
}

/** Always on the page, so a screen reader hears the words when they appear. */
export function ScenarioWaitStatus({ waiting }: { waiting: boolean }) {
  const { t } = useT('solo')
  return <p className={styles.waiting} role="status">{waiting ? t('activity.preparing') : ''}</p>
}
