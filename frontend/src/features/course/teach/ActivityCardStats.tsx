import type { components } from '../../../contract/classroomTypes'
import { useResource } from '../../../contract/useResource'
import { useT } from '../../../i18n/useT'

type CardStatus = components['schemas']['ActivityTeacherCard']['status']
type Progress = components['schemas']['SoloActivityProgressView']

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

export function ActivityCardStats({ activityId, status }: { activityId: string; status: CardStatus }) {
  const { t } = useT('teach')
  const readsProgress = status === 'open' || status === 'ended'
  const progress = useResource<Progress>(readsProgress ? `/solo/activities/${activityId}/progress` : null, { keep: true })

  if (!readsProgress || (!progress.data && progress.error)) return null

  // 數字還沒回來先佔好同樣高的位置，卡片不跳動
  const { enrolled, started, done } = progress.data?.summary ?? { enrolled: 0, started: 0, done: 0 }
  return <div className="activity-card-stats" style={progress.data ? undefined : { visibility: 'hidden' }}>
    <Stat label={t('cards.started', { started, enrolled })} value={started} total={enrolled} />
    <Stat label={t('cards.done', { done, enrolled })} value={done} total={enrolled} />
  </div>
}
