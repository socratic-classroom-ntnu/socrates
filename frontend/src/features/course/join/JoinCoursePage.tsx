import { type FormEvent, useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError, api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useIsPhone } from '../../../shared/useIsPhone'
import { useAccountLocale, useLocalizedResource } from '../../../shared/useLocalizedResource'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink, CopyButton, Field, FieldError, FieldHint, FormError } from '../../../ui'
import { useAuth } from '../../auth/AuthContext'
import { GuestClosedCard } from '../../auth/GuestPanels'
import { ChalkCard, JoinLayout } from '../../auth/JoinLayout'

type Preview = components['schemas']['JoinPreview']
/** What the code form hands over so J1 does not ask for the same preview twice; `locale`: the account language it was read in. */
export type HandedPreview = Preview & { code: string; locale: string | null }

/** J1: confirm joining the course behind a course code; already-enrolled students skip it. */
export function JoinCoursePage() {
  const [params] = useSearchParams()
  const code = (params.get('code') ?? '').replace(/\s+/g, '').toUpperCase()
  if (!code) return <Navigate to="/" replace />
  return <JoinCourse code={code} />
}

function JoinCourse({ code }: { code: string }) {
  const { t } = useT('join')
  const phone = useIsPhone()
  const navigate = useNavigate()
  const { account } = useAuth()
  const handed = (useLocation().state as { preview?: HandedPreview } | null)?.preview
  const reused = handed?.code === code ? handed : null
  const locale = useAccountLocale()
  // Handed over in another language (switched here, or before a refresh, which keeps the history
  // state): read it again, and show the handed one until the answer comes.
  const fetched = useLocalizedResource<Preview>(reused && reused.locale === locale ? null : '/course-join/preview?code=' + encodeURIComponent(code))
  const preview = reused && !fetched.data ? { data: reused, loading: false, error: null } : fetched
  const [name, setName] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  const [missingName, setMissingName] = useState(false)
  const data = preview.data

  useEffect(() => {
    if (data?.already_enrolled) navigate(`/learn/courses/${data.course_id}`, { replace: true })
  }, [data, navigate])

  if (preview.loading && !data) return <JoinLayout><div aria-busy="true" /></JoinLayout>
  if (!data) {
    const notFound = preview.error instanceof ApiError && preview.error.status === 404
    return <JoinLayout><section className="join-message">
      <h1>{notFound ? t('course.notFoundTitle') : errorMessage(t, preview.error)}</h1>
      {notFound && <p>{t('course.notFoundBody')}</p>}
      <ButtonLink variant="outline" to="/">{t('course.home')}</ButtonLink>
    </section></JoinLayout>
  }
  if (data.already_enrolled) return null
  if (account?.kind === 'guest' && !data.allow_guest) {
    return <JoinLayout><GuestClosedCard kind="course" next={'/join?code=' + encodeURIComponent(code)} account={account} courseName={data.name} /></JoinLayout>
  }

  const displayName = name ?? data.default_display_name
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!displayName.trim()) return setMissingName(true)
    setBusy(true)
    setFailure(null)
    try {
      await api('/courses/join', 'POST', { code, display_name: displayName.trim() })
      navigate(`/learn/courses/${data!.course_id}`)
    } catch (error) {
      setFailure(error)
    } finally {
      setBusy(false)
    }
  }

  const nameField = <Field id="join-name" label={phone ? t('course.phoneName') : t('course.name')} invalid={missingName} className="join-field">
    <input id="join-name" value={displayName} maxLength={40} aria-invalid={missingName ? true : undefined}
      aria-describedby="join-name-hint" onChange={event => { setName(event.target.value); setMissingName(false) }} />
    {missingName ? <FieldError id="join-name-hint">{t('course.nameRequired')}</FieldError> : <FieldHint id="join-name-hint">{t('course.nameHint')}</FieldHint>}
  </Field>
  const footer = <>
    {failure && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
    <Link className="join-link" to="/">{t('course.notThis')}</Link>
  </>

  if (phone) return <JoinLayout>
    <form className="join-sheet" onSubmit={event => void submit(event)} noValidate>
      <h1>{t('course.phoneTitle')}</h1>
      <ChalkCard title={data.name} rows={[
        { label: t('course.teacherLabel'), value: data.teacher_name },
        { label: t('course.code'), value: <span className="chalk-card__code">{code}<CopyButton text={code} label={t('course.copyCode')} iconOnly unstyled className="chalk-card__copy" /></span> },
        ...(data.open_activity_title ? [{ label: t('course.now'), value: <span className="chalk-card__live">{t('course.liveShort', { title: data.open_activity_title })}</span> }] : []),
      ]} />
      {nameField}
      <Button type="submit" variant="primary" className="join-sheet__submit" disabled={busy}>{t('course.phoneEnter')}<span aria-hidden="true">→</span></Button>
      {footer}
    </form>
  </JoinLayout>

  return <JoinLayout scene>
    <form className="join-plaque" onSubmit={event => void submit(event)} noValidate>
      <div className="join-plaque__sign">
        <h1>{data.name}</h1>
        <span>{t('course.teacher', { name: data.teacher_name })}</span>
      </div>
      <dl className="join-plaque__rows">
        <div><dt>{t('course.host')}</dt><dd>{t('course.socrates')}</dd></div>
        <div><dt>{t('course.code')}</dt><dd className="join-plaque__code">{code}<CopyButton text={code} label={t('course.copyCode')} iconOnly tone="quiet" /></dd></div>
      </dl>
      {data.open_activity_title && <p className="join-plaque__live">{t('course.live', { title: data.open_activity_title })}</p>}
      {nameField}
      <Button type="submit" variant="dark" className="join-plaque__submit" disabled={busy}>{t('course.enter')}<span aria-hidden="true">→</span></Button>
      {footer}
    </form>
    <div className="join-door" aria-hidden="true"><span className="join-door__window" /><span className="join-door__handle" /><span className="join-door__panel" /><span className="join-door__panel" /></div>
  </JoinLayout>
}
