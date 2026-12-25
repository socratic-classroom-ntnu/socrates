import type { Attempt } from '../transcript/transcriptModel'

type Step = NonNullable<Attempt['final_summary']>['trajectory'][number]

/**
 * 最終統整的思路，每個情境一步。契約沒有 scenario_index，步數和情境數一樣時才能確定哪一步是哪個情境；
 * 不一樣就回傳 null，畫面不硬配。
 */
export function stepsByScenario(attempt: Attempt): Step[] | null {
  const steps = attempt.final_summary?.trajectory ?? []
  return steps.length > 0 && steps.length === attempt.scenarios.length ? steps : null
}

export type NodeKind = 'first' | 'turn' | 'test' | 'current'

/** 節點的名稱：轉折只看後端給的 shift_reason；其他只是情境的先後（第一個、中間、最後一個）。 */
export function nodeKind(attempt: Attempt, index: number): NodeKind {
  if (index > 0 && stepsByScenario(attempt)?.[index].shift_reason.trim()) return 'turn'
  if (index === 0) return 'first'
  return index === attempt.scenarios.length - 1 ? 'current' : 'test'
}
