import type { ProgressStudent } from './types'

/** 還沒納入立場統計的人，依畫面上的順序。 */
export const WAITING = ['confirming', 'undecided', 'capped', 'talking', 'notStarted'] as const
export type Waiting = typeof WAITING[number]

/**
 * 第一個情境還沒有立場的學生在哪一步。只把後端給的狀態換成分組，不另外判斷：
 * undecided 是第一個情境已確認、但後端沒有給立場（stance_id 是 null）。
 */
export function waitingKind(student: ProgressStudent, confirmedFirst: boolean): Waiting {
  if (student.overall === 'not_started') return 'notStarted'
  if (confirmedFirst) return 'undecided'
  const first = student.cells[0]?.status
  if (first === 'confirming' || first === 'capped') return first
  return first === 'confirmed' ? 'undecided' : 'talking'
}
