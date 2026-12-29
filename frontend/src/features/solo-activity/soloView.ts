import { ApiError } from '../../contract/classroomClient'
import type { components } from '../../contract/classroomTypes'

export type SoloActivityView = components['schemas']['SoloActivityView']
export type SoloAttemptView = components['schemas']['SoloAttemptView']
export type SoloScenario = components['schemas']['SoloScenarioView']
export type SoloMessage = components['schemas']['SoloMessageView']
export type SoloSummary = components['schemas']['PersonalSummaryView']
export type SoloSendMessageBody = components['schemas']['SendMessageBody']
export type SoloAction = SoloAttemptView['available_actions'][number]

/** After the confirmed final summary the student may talk on (O10); the attempt is done. */
export const AFTER_SUMMARY_STATES: ReadonlyArray<SoloAttemptView['state']> = ['talking_after_summary', 'awaiting_after_summary', 'after_summary_unavailable']

/** States after the last scenario: the review and its final summary (O6) replace the composer. */
export const REVIEW_STATES: ReadonlyArray<SoloAttemptView['state']> = ['reviewing', 'awaiting_reflection_prompt', 'reflecting', 'completed', ...AFTER_SUMMARY_STATES]

/** Whether the review is on screen. While the next scenario is being written the attempt is already
 * `reviewing` on the server, but the dialogue goes on. */
export function inReview(view: Pick<SoloAttemptView, 'state' | 'writing_next_scenario'>): boolean {
  return !view.writing_next_scenario && REVIEW_STATES.includes(view.state)
}

export function isDeletedPracticeActivity(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.detail === 'PRACTICE_ACTIVITY_DELETED'
}

export function can(view: Pick<SoloAttemptView, 'available_actions'>, action: SoloAction): boolean {
  return view.available_actions.includes(action)
}

export function currentScenario(view: Pick<SoloAttemptView, 'scenarios' | 'scenario_index'>): SoloScenario | undefined {
  return view.scenarios.find(item => item.index === view.scenario_index)
}

/** Nothing said yet: the scenario still follows the interface language. */
export function unanswered(view: Pick<SoloAttemptView, 'state' | 'scenario_index'>): boolean {
  return view.state === 'answering' && view.scenario_index === 0
}

export function principleKey(value: SoloAttemptView['principle_hint']): 'consequentialism' | 'deontology' | 'mixed' | null {
  if (value === '後果主義') return 'consequentialism'
  if (value === '義務論') return 'deontology'
  if (value === '混合') return 'mixed'
  return null
}
