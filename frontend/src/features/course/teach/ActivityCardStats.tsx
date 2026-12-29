import type { components } from '../../../contract/classroomTypes'
import { useT } from '../../../i18n/useT'

type Card = components['schemas']['ActivityTeacherCard']

function percent(value: number, total: number) {
  if (total <= 0) return 0
  return Math.min(100, Math.round((value / total) * 100))
}

function Stat({ label, value, total }: { label: string; value: number; total: number }) {
  return <span className="activity-card-stat">
    <span className="activity-card-stat__text">{label}</span>
    <span className="activity-card-stat__track" aria-hidden="true">
      <span className="activity-card-stat__fill" style={{ width: `${percent(value, total)}%` }} />
    </span>
  </span>
}

/** The numbers come with the activity list; only open and ended activities have them. */
export function ActivityCardStats({ enrolled, started, done }: Pick<Card, 'enrolled' | 'started' | 'done'>) {
  const { t } = useT('teach')
  if (enrolled == null || started == null || done == null) return null
  return <div className="activity-card-stats">
    <Stat label={t('cards.started', { started, enrolled })} value={started} total={enrolled} />
    <Stat label={t('cards.done', { done, enrolled })} value={done} total={enrolled} />
  </div>
}
