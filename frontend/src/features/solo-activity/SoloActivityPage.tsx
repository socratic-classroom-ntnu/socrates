import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError, api } from '../../contract/classroomClient'
import { useShellActive, useShellBack } from '../../shared/shellContext'
import { useLocalizedResource } from '../../shared/useLocalizedResource'
import { RereadNotice } from '../../shared/RereadNotice'
import { useReloadAt } from '../../shared/useReloadAt'
import { errorMessage } from '../../i18n/errors'
import { formatDateTime } from '../../i18n/format'
import { useT } from '../../i18n/useT'
import { ButtonLink } from '../../ui'
import '../../styles/solo.css'
import { ScenarioWaitStatus, useScenarioWait } from './ScenarioWait'
import { isDeletedPracticeActivity, type SoloActivityView, type SoloAttemptView } from './soloView'

/** While waiting for the start, look this often: the teacher may open it early or move the time. */
const WAITING_CHECK_MS = 30_000

const SCENARIO_NOTE = { confirmed: 'confirmed', capped: 'capped', in_dialogue: 'inDialogue' } as const

export function SoloActivityPage() {
  const { t, locale } = useT('solo')
  const { activityId = '' } = useParams()
  const navigate = useNavigate()
  const activity = useLocalizedResource<SoloActivityView>(`/solo/activities/${activityId}`, { keep: true })
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState<unknown>(null)
  const scenarioWait = useScenarioWait(activityId)
  // The page opens, or closes, on its own when the time comes.
  const scheduled = activity.data?.status === 'scheduled'
  useReloadAt(scheduled ? activity.data?.starts_at ?? null : activity.data?.status === 'open' ? activity.data.ends_at : null, activity.reload, scheduled ? WAITING_CHECK_MS : undefined)
  // 我的對話的私人活動（spec §10 M16、M20）：沒有課程頁可回，所有返回都回「我的對話」，導覽也亮它
  const deletedPractice = isDeletedPracticeActivity(activity.error)
  const practice = deletedPractice || activity.data?.practice === true
  useShellBack(
    practice ? '/my-dialogues' : activity.data ? `/learn/courses/${activity.data.course_id}` : '/',
    practice ? t('shell:nav.dialogues') : t('activity.back'),
  )
  useShellActive(practice ? 'dialogues' : null)

  if (deletedPractice) return <main className="solo-activity solo-activity--message">
    <h1>{t('practiceUnavailable')}</h1>
    <ButtonLink variant="outline" to="/my-dialogues">{t('dialogue.backToPractice')}</ButtonLink>
  </main>
  if (activity.loading && !activity.data) return <main className="solo-activity" aria-busy="true" />
  if (!activity.data) {
    const notFound = activity.error instanceof ApiError && activity.error.status === 404
    return <main className="solo-activity solo-activity--message">
      <h1>{notFound ? t('activity.notFound') : errorMessage(t, activity.error)}</h1>
      <ButtonLink variant="outline" to="/">{t('activity.home')}</ButtonLink>
    </main>
  }

  const data = activity.data
  const brief = data.attempt
  const rows = brief
    ? brief.progress.map(scenario => ({
      status: scenario.status,
      label: t('activity.scenarioNumber', { number: scenario.index + 1 }),
      note: t(`activity.${SCENARIO_NOTE[scenario.status]}`),
    }))
    : [{
      status: 'not_started' as const,
      label: t('activity.scenarioNumber', { number: 1 }),
      note: t('activity.notStarted'),
    }]
  const reviewing = brief?.review_status === 'in_progress'
  const completed = brief?.review_status === 'completed'

  async function start() {
    if (data.attempt) {
      navigate(`/learn/activities/${activityId}/dialogue`, {
        state: { attemptId: data.attempt.id },
      })
      return
    }
    setStarting(true)
    setStartError(null)
    try {
      if (!await scenarioWait.ready()) return
      const created = await api(`/solo/activities/${activityId}/attempt`, 'POST') as SoloAttemptView | null
      navigate(`/learn/activities/${activityId}/dialogue`, {
        // 只帶 id：history state 在重新整理、上一頁後原封不動回來，POST 當下的 attempt 那時已經舊了。
        state: created?.id ? { attemptId: created.id } : undefined,
      })
    } catch (error) {
      setStartError(error)
    } finally {
      setStarting(false)
    }
  }

  return <main className="solo-activity">
    <header className="solo-activity__head">
      <nav className="solo-activity__crumb" aria-label={t('activity.breadcrumbLabel')}>
        {practice
          ? <Link to="/my-dialogues">{t('shell:nav.dialogues')}</Link>
          : <><Link to="/?tab=learn">{t('activity.back')}</Link><span aria-hidden="true">/</span>
            <Link to={`/learn/courses/${data.course_id}`}>{data.course_name}</Link></>}
      </nav>
      <div className="solo-activity__title">
        <Link className="solo-activity__back" to={practice ? '/my-dialogues' : `/learn/courses/${data.course_id}`} aria-label={t(practice ? 'dialogue.backToPractice' : 'activity.backToCourse')} title={t(practice ? 'dialogue.backToPractice' : 'activity.backToCourse')}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
        </Link>
        <h1>{data.title}</h1>
      </div>
    </header>
    <div className="solo-activity__panel">
      <div className="solo-activity__main">
        <dl className="solo-activity__facts">
          <div><dt>{t('activity.status')}</dt><dd><span className={`solo-activity__status solo-activity__status--${data.status}`}>{t(`activity.statuses.${data.status}`)}</span></dd></div>
          {scheduled && data.starts_at !== null && <div><dt>{t('activity.opensAt')}</dt><dd>{formatDateTime(data.starts_at, locale, 'weekdayDateTime')}</dd></div>}
          {!practice && <div><dt>{t(data.status === 'ended' ? 'activity.endedAt' : 'activity.openUntil')}</dt><dd>{formatDateTime(data.ends_at, locale, 'weekdayDateTime')}</dd></div>}
        </dl>
        <section className="solo-activity__progress" aria-labelledby="solo-activity-progress">
          <h2 id="solo-activity-progress">{t('activity.progress')}</h2>
          <ol>
            {rows.map((row, index) => <li key={index} className={`solo-activity__step solo-activity__step--${row.status}`}>
              <span className="solo-activity__number" aria-hidden="true">{index + 1}</span>
              <span className="solo-activity__step-label">{row.label}</span>
              <span className="solo-activity__step-note">{row.note}</span>
            </li>)}
            <li className={`solo-activity__step solo-activity__step--${completed ? 'confirmed' : reviewing ? 'in_dialogue' : 'not_started'}`}>
              <span className="solo-activity__number" aria-hidden="true">{rows.length + 1}</span>
              <span className="solo-activity__step-label">{t('activity.review')}</span>
              <span className="solo-activity__step-note">{completed ? t('activity.completed') : reviewing ? t('activity.inProgress') : t('activity.notStarted')}</span>
            </li>
          </ol>
        </section>
      </div>
      <aside className="solo-activity__card">
        {!brief && <>
          <span className="solo-activity__card-label">{t('activity.notStarted')}</span>
          <b>{t('activity.startTitle')}</b>
          <p>{t('activity.startBody')}</p>
        </>}
        {brief && (completed
          ? <b>{t('activity.completedNext')}</b>
          : reviewing
          ? <b>{t('activity.reviewNext')}</b>
          : <>
            <span className="solo-activity__card-label">{t('activity.lastStop')}</span>
            {/* current_turn is the scenario's turn_index, and the first answer is turn 0. */}
            <b>{t('activity.resumeAt', { number: brief.scenario_index + 1, turn: brief.current_turn + 1 })}</b>
          </>)}
        {/* C7: an ended activity takes no more answers; the dialogue page only shows the record. */}
        {brief && !completed && data.status === 'ended' && <p className="solo-activity__closed">{t('activity.endedReadOnly')}</p>}
        {(brief || data.status === 'open')
          ? <button className="solo-activity__cta" type="button" disabled={starting || activity.stale} onClick={start}>
            {brief ? t(completed || data.status === 'ended' ? 'activity.viewRecord' : 'activity.continue') : t('activity.start')}
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </button>
          : <p className="solo-activity__closed">{t(scheduled ? 'activity.opensByItself' : 'activity.closed')}</p>}
        {/* 上次讀到的狀態：活動可能剛開始、結束或被刪，新的回來前不能開始 */}
        {activity.stale && <RereadNotice error={activity.error} retry={activity.reload} />}
        <ScenarioWaitStatus waiting={scenarioWait.waiting} />
        {startError && <p role="alert">{errorMessage(t, startError, 'solo')}</p>}
        <small>{t('activity.saved')}</small>
      </aside>
    </div>
  </main>
}
