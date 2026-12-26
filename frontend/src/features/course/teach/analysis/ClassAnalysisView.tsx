import { useT } from '../../../../i18n/useT'
import { ArgumentMap } from './ArgumentMap'
import { ConfirmedViewpoints } from './ConfirmedViewpoints'
import { WAITING, waitingKind, type Waiting } from './studentStatus'
import type { DecisionFactors, Progress, Stance } from './types'
import styles from './analysis.module.css'

/** 全班：只有一頁「論點分佈」。沒有設定立場的活動沒有角可以放，改列每位學生確認過的想法。 */
export function ClassAnalysisView({ factors, progress, stances, nameOf, onOpenStudent }: {
  factors: DecisionFactors; progress: Progress; stances: Stance[]; nameOf(enrollmentId: string): string; onOpenStudent(enrollmentId: string): void
}) {
  const { t } = useT('teach')
  if (stances.length === 0) return <section className={styles.card} aria-labelledby="argument-map-title">
    <h2 id="argument-map-title">{t('analysis.arguments.title')}</h2>
    <p className={styles.empty}>{t('analysis.arguments.noStances')}</p>
    <ConfirmedViewpoints activityId={progress.activity_id} onOpenStudent={onOpenStudent} />
  </section>
  return <ArgumentMap factors={factors} stances={stances} nameOf={nameOf} onOpenStudent={onOpenStudent} summary={<ClassSummary factors={factors} progress={progress} />} />
}

/** 已歸立場／未納入的比例條，加上未納入的人各在哪一步。 */
function ClassSummary({ factors, progress }: { factors: DecisionFactors; progress: Progress }) {
  const { t } = useT('teach')
  const first = new Map(factors.students.flatMap(student => {
    const scenario = student.scenarios.find(item => item.scenario_index === 0)
    return scenario ? [[student.enrollment_id, scenario] as const] : []
  }))
  const waiting = new Map<Waiting, number>()
  for (const student of progress.students) {
    const scenario = first.get(student.enrollment_id)
    if (scenario && scenario.stance_id !== null) continue
    const kind = waitingKind(student, scenario !== undefined)
    waiting.set(kind, (waiting.get(kind) ?? 0) + 1)
  }
  const notIn = [...waiting.values()].reduce((sum, count) => sum + count, 0)
  const placed = progress.students.length - notIn
  if (progress.students.length === 0) return null
  return <div className={styles.summary}>
    <div className={styles.share} role="img" aria-label={t('analysis.stances.splitLabel', { placed, notIn })}>
      {placed > 0 && <span className={styles.shareIn} style={{ flexGrow: placed }}>{t('analysis.stances.placed', { count: placed })}</span>}
      {notIn > 0 && <span className={styles.shareOut} style={{ flexGrow: notIn }}>{t('analysis.stances.notIn', { count: notIn })}</span>}
    </div>
    {notIn > 0 && <ul className={styles.waiting} aria-label={t('analysis.stances.waitingLabel')}>
      {WAITING.filter(key => waiting.has(key)).map(key => <li key={key} title={t(`analysis.waiting.${key}`)}>
        {t(`analysis.student.status.${key}`)} <strong>{t('analysis.people', { count: waiting.get(key) })}</strong>
      </li>)}
    </ul>}
  </div>
}
