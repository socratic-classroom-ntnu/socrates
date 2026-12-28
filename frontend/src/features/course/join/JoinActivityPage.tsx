import { type FormEvent, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ApiError, api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { formatDateTime } from '../../../i18n/format'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink, Field, FormError } from '../../../ui'
import { useAuth } from '../../auth/AuthContext'
import { GuestClosedCard } from '../../auth/GuestPanels'
import { ChalkCard, JoinLayout } from '../../auth/JoinLayout'

type Preview = components['schemas']['ActivityJoinPreview']
/** What the button says to a student already in the course, by how far they got. */
const ACTION = { not_started: 'activity.start', in_progress: 'activity.continue', completed: 'activity.view' } as const

/** J2m／J2m-s: an activity QR. Joining the activity also enrolls in its course. */
export function JoinActivityPage() {
  const { t, locale } = useT('join')
  const { activityId = '' } = useParams()
  const navigate = useNavigate()
  const { account } = useAuth()
  const preview = useLocalizedResource<Preview>(`/activities/${activityId}/join-preview`)
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [endedNow, setEndedNow] = useState(false)
  const data = preview.data

  if (preview.loading && !data) return <JoinLayout><div aria-busy="true" /></JoinLayout>
  if (!data) {
    const notFound = preview.error instanceof ApiError && preview.error.status === 404
    return <JoinLayout><section className="join-message">
      <h1>{notFound ? t('activity.notFoundTitle') : errorMessage(t, preview.error)}</h1>
      {notFound && <p>{t('activity.notFoundBody')}</p>}
      <ButtonLink variant="outline" to="/">{t('activity.home')}</ButtonLink>
    </section></JoinLayout>
  }

  // 已經在那門課的訪客照常進課；還沒加入的訪客掃到不開放訪客的課，先看到 G28
  if (account?.kind === 'guest' && !data.allow_guest && !data.already_enrolled) {
    return <JoinLayout><GuestClosedCard kind="activity" next={`/activities/${data.activity_id}/join`} account={account} courseName={data.course_name} activityTitle={data.title} /></JoinLayout>
  }
  const status = endedNow ? 'ended' : data.status
  const enrolled = data.already_enrolled
  const displayName = name ?? data.default_display_name
  const date = (seconds: number) => formatDateTime(seconds, locale, 'weekdayDateTime')

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!displayName.trim()) return
    setBusy(true)
    setFailure(null)
    try {
      await api(`/activities/${data!.activity_id}/join`, 'POST', { display_name: displayName.trim() })
      navigate(status === 'open' ? `/learn/activities/${data!.activity_id}` : `/learn/courses/${data!.course_id}`)
    } catch (error) {
      if (errorCode(error) === 'ACTIVITY_ENDED') setEndedNow(true)
      else setFailure(error)
    } finally {
      setBusy(false)
    }
  }

  const title = status === 'open' ? t('activity.inviteTitle') : status === 'scheduled' ? t('activity.scheduledTitle') : t('activity.endedTitle')
  const windowRow = status === 'open'
    ? { label: t('activity.openUntil'), value: <span className="chalk-card__live">{date(data.ends_at)}</span> }
    : status === 'scheduled'
      ? { label: t('activity.opens'), value: <span className="chalk-card__soon">{t('activity.opensAt', { start: date(data.starts_at) })}</span> }
      : { label: t('activity.ended'), value: date(data.ends_at) }
  const note = status === 'ended' ? t('activity.endedNote')
    : enrolled ? null
    : status === 'open' ? t('activity.notStudent', { course: data.course_name }) : t('activity.scheduledNote', { course: data.course_name })
  const canJoin = status === 'open' || (status === 'scheduled' && !enrolled)

  return <JoinLayout>
    <form className="join-sheet" onSubmit={event => void submit(event)} noValidate>
      <h1>{title}</h1>
      <ChalkCard
        eyebrow={t('activity.byline', { course: data.course_name, teacher: data.teacher_name })}
        title={data.title}
        rows={[windowRow]}
      />
      {note && <p className="join-note"><span aria-hidden="true">ⓘ</span>{note}</p>}
      {canJoin && !enrolled && <Field id="join-activity-name" label={t('activity.name')} className="join-field">
        <input id="join-activity-name" value={displayName} maxLength={40} onChange={event => setName(event.target.value)} />
      </Field>}
      {canJoin
        ? <Button type="submit" variant="primary" className="join-sheet__submit" disabled={busy || !displayName.trim()}>
            {status === 'open' ? (enrolled ? t(ACTION[data.progress]) : t('activity.joinAndStart')) : t('activity.joinCourse')}<span aria-hidden="true">→</span>
          </Button>
        : <ButtonLink variant="primary" className="join-sheet__submit" to={enrolled ? `/learn/courses/${data.course_id}` : '/'}>
            {enrolled ? t('activity.toCourse') : t('activity.home')}
          </ButtonLink>}
      {failure && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
      {canJoin && <Link className="join-link" to="/">{t('activity.notThis')}</Link>}
    </form>
  </JoinLayout>
}
