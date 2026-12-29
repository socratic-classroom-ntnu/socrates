import { useEffect, useRef, useState } from 'react'
import { RereadNotice } from '../../../../shared/RereadNotice'
import { Link, useParams } from 'react-router-dom'
import type { components } from '../../../../contract/classroomTypes'
import { useResource } from '../../../../contract/useResource'
import { formatDateTime } from '../../../../i18n/format'
import { useT } from '../../../../i18n/useT'
import { ButtonLink } from '../../../../ui'
import '../../../../styles/teach.css'
import '../../../../styles/teacher-live.css'
import '../../../../styles/teacher-transcript.css'
import { useLocalizedResource } from '../../../../shared/useLocalizedResource'
import { ActivityGone, isNotFound } from '../ActivityGone'
import { TranscriptChat, type ChatHandle } from './TranscriptChat'
import { TranscriptState } from './TranscriptStates'
import { TranscriptTrack } from './TranscriptTrack'
import { isStopped, isTalkingOn, stopKind, type Stop, type Transcript } from './transcriptModel'
import { studentName, type T } from './transcriptText'
import { anyPending, anyReady, Originals, readTranslatedScenario, studentLang, TranslationBar, TranslationContext, useShownName } from './translation'
import { markedMessages } from '../analysis/types'

const REFRESH_MS = 10_000

/** The course owner reads one student's whole conversation, read only. The student is never told, and never sees this. */
export function TeacherTranscriptPage() {
  const { activityId, enrollmentId } = useParams()
  const { t, locale } = useT('teach')
  const resource = useLocalizedResource<Transcript>(activityId && enrollmentId ? `/solo/activities/${activityId}/students/${enrollmentId}/attempt` : null, { keep: true })
  // 活動不在和學生不在課裡都是同一個 404：再讀一次老師自己的活動就分得出來
  const missing = isNotFound(resource.error)
  const activity = useResource<components['schemas']['ActivityTeacherView']>(missing && activityId ? `/activities/${activityId}` : null)
  const [retrying, setRetrying] = useState(false)
  const chat = useRef<ChatHandle>(null)
  // The stop the teacher is reading; until the chat reports one it is the student's own.
  const [viewing, setViewing] = useState<Stop | null>(null)
  // 看原文：這一頁的選擇，重新整理回到譯文
  const [original, setOriginal] = useState(false)
  const data = resource.data
  const path = `/solo/activities/${activityId}/students/${enrollmentId}/attempt`
  const stopped = data ? isStopped(data) : false
  // Its translation can still be on its way: written by another request, or waiting for the next hour.
  const words = data?.translation
  const translating = Boolean(words?.enabled && words.connected && (words.untranslated_count > 0 || anyPending(data?.translations ?? {})))
  const settled = stopped && !translating
  const backTo = activityId ? `/teach/activities/${activityId}` : '/'

  // Every 10 seconds, like the live page; a failed refresh keeps what is on screen and the next one tries again.
  useEffect(() => {
    if (settled) return
    const timer = window.setInterval(() => { void resource.reload() }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [resource.reload, settled])

  async function retry() {
    setRetrying(true)
    try { await resource.reload() } finally { setRetrying(false) }
  }

  if (missing && isNotFound(activity.error)) return <ActivityGone />
  const header = <Originals shown={original}><TranscriptHeader transcript={data} backTo={backTo} /></Originals>
  let body
  if (!data) {
    body = resource.error && !retrying && !activity.loading
      ? <TranscriptState kind={missing ? 'notFound' : 'failed'} backTo={backTo} onRetry={() => { void retry() }} />
      : <TranscriptState kind="loading" backTo={backTo} />
  } else if (data.attempt === null) {
    body = <TranscriptState kind="notStarted" backTo={backTo} />
  } else {
    const name = studentName(t as T, data.student)
    const stop = stopKind(data)
    const time = data.student.last_activity_at === null ? '—' : formatDateTime(data.student.last_activity_at, locale, 'time')
    const footer = t(`transcript.footer.${stop ?? 'running'}`, { time })
    const attempt = data.attempt
    const capped = attempt.state === 'confirming' && attempt.scenarios.find(scenario => scenario.index === attempt.scenario_index)?.status === 'capped'
    const own: Stop = attempt.review_status === 'not_started' ? attempt.scenario_index : 'review'
    const banner = stop === 'completed' ? 'completed' : stop === 'unconfirmed' ? 'unconfirmed' : capped ? 'capped' : stop === 'ended' ? 'ended' : isTalkingOn(attempt) ? 'afterSummary' : null
    const translations = data.translations ?? {}
    const toolbar = data.translation && <TranslationBar path={path} state={data.translation} translated={anyReady(translations) || readTranslatedScenario(attempt, data.translation.locale)} pending={anyPending(translations)} original={original} onOriginal={setOriginal} reload={resource.reload} />
    body = <Originals shown={original} lang={studentLang(attempt)}><TranslationContext.Provider value={data.translation && !original ? { items: translations, locale: data.translation.locale } : null}>
      {banner && <p className={`transcript-banner transcript-banner--${banner}`} role="status">{t(`transcript.banner.${banner === 'completed' && !stopped ? 'completedOpen' : banner}`)}</p>}
      <div className="transcript-body">
        <TranscriptChat ref={chat} attempt={attempt} studentName={name} footer={footer} onViewing={setViewing} marked={markedMessages(attempt)} toolbar={toolbar} />
        <TranscriptTrack attempt={attempt} name={name} viewing={viewing ?? own} onJump={target => chat.current?.jumpTo(target)} onJumpMessage={id => chat.current?.jumpToMessage(id)} />
      </div>
    </TranslationContext.Provider></Originals>
  }

  return <main className="teach-page transcript-page" data-testid="teacher-transcript-page">
    {header}
    {resource.stale && <RereadNotice error={resource.error} retry={resource.reload} />}
    {body}
  </main>
}

function TranscriptHeader({ transcript, backTo }: { transcript: Transcript | null; backTo: string }) {
  const { t } = useT('teach')
  const shownName = useShownName()
  const activity = transcript?.activity
  const title = activity && shownName(activity.title, activity.original_title)
  const course = activity && shownName(activity.course_name, activity.original_course_name)
  return <header className="teach-head transcript-head">
    <div className="teach-head__title">
      <nav className="teach-head__crumb" aria-label={t('transcript.crumbLabel')}>
        <Link to="/?tab=teach">{t('transcript.crumb.home')}</Link>
        {activity && title && course && <>
          <span aria-hidden="true"> / </span><Link to={`/teach/courses/${activity.course_id}`} lang={course.lang}>{course.text}</Link>
          <span aria-hidden="true"> / </span><Link to={backTo} lang={title.lang}>{title.text}</Link>
          <span aria-hidden="true"> / </span><span>{t('transcript.crumb.live')}</span>
        </>}
      </nav>
      <h1 lang={title?.lang}>{title?.text ?? t('transcript.title')}</h1>
    </div>
    <ButtonLink variant="outline" to={backTo}>{t('transcript.back')}</ButtonLink>
  </header>
}
