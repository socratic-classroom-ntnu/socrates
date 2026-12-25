import type { components } from '../../../../contract/classroomTypes'
import type { Attempt } from '../transcript/transcriptModel'

export type Progress = components['schemas']['SoloActivityProgressView']
export type ProgressStudent = components['schemas']['SoloStudentProgressView']
export type Metrics = components['schemas']['SoloMetricsView']
export type Metric = components['schemas']['SoloMetricView']
export type DecisionFactors = components['schemas']['DecisionFactorsView']
export type FactorScenario = components['schemas']['FactorScenarioView']
export type FactorSource = components['schemas']['DecisionSourceView']
export type Activity = components['schemas']['ActivityTeacherView']
/** The stances the teacher set for the activity, in the teacher's order. */
export type Stance = Pick<NonNullable<Activity['expansion']>['stances'][number], 'id' | 'label'>
export type Mark = ProgressStudent['marks'][number]

/** Student messages the tutor marked (危險傾向／惡意離題), by message id: the transcript outlines them. */
export const markedMessages = (attempt: Attempt): Record<string, Mark[]> => Object.fromEntries(
  attempt.scenarios.flatMap(scenario => scenario.marked_messages).map(item => [item.message_id, item.marks]))

/** A place in the conversation to show: a message, and optionally the quoted part of it. */
export type Focus = { message_id: string; start?: number; end?: number }
