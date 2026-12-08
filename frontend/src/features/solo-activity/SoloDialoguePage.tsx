import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../../contract/classroomClient'
import { useResource } from '../../contract/useResource'
import { errorMessage } from '../../i18n/errors'
import { useT } from '../../i18n/useT'
import { ButtonLink } from '../../ui'
import '../../styles/solo.css'
import { FinalReview, showsFinalCard } from './FinalReview'
import { ScenarioBoard } from './ScenarioBoard'
import { SoloColumns } from './SoloColumns'
import { SoloComposer } from './SoloComposer'
import { SoloProgress } from './SoloProgress'
import { SoloTimeline } from './SoloTimeline'
import { can, currentScenario, isDeletedPracticeActivity, REVIEW_STATES, type SoloAction, type SoloActivityView, type SoloAttemptView, type SoloSendMessageBody } from './soloView'
import { ViewpointCard } from './ViewpointCard'
import type { VoiceSaid } from './voice/useSoloVoice'
import { VoiceMode } from './voice/VoiceMode'

const SAVE_CHECK_MS = 1000
// setTimeout holds a signed 32-bit delay; a later end time is checked again when the page reloads.
const MAX_TIMER_MS = 2 ** 31 - 1

/** A removed course attempt or a soft-deleted private practice. */
function attemptGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.detail === 'SOLO_ATTEMPT_NOT_FOUND'
}

export function SoloDialoguePage() {
  const { t } = useT('solo')
  // fb023: 從挑題視窗開始，但這題還有沒聊完的對話，後端把學生帶回那一段（resumed）。
  // 學生送出訊息後就拿掉：連同瀏覽紀錄裡的 state 一起清掉，重新整理也不會再出現。
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = location.state as {
    resumed?: boolean
    attemptId?: string
    initialAttempt?: SoloAttemptView
  } | null
  const resumed = routeState?.resumed === true
  const { activityId = '' } = useParams()
  const initialAttempt = routeState?.initialAttempt
    && routeState.initialAttempt.activity_id === activityId
    && Array.isArray(routeState.initialAttempt.scenarios)
    ? routeState.initialAttempt
    : null
  const activity = useResource<SoloActivityView>(`/solo/activities/${activityId}`)
  const attemptId = activity.data?.attempt?.id ?? initialAttempt?.id ?? routeState?.attemptId ?? null
  const attempt = useResource<SoloAttemptView>(
    attemptId ? `/solo/attempts/${attemptId}` : null,
    attemptId && initialAttempt?.id === attemptId ? initialAttempt : null,
  )
  const [view, setView] = useState<SoloAttemptView | null>(initialAttempt)
  const [actionError, setActionError] = useState<unknown>(null)
  const [pendingStudent, setPendingStudent] = useState<{ text: string; first: boolean } | null>(null)
  const [pendingAction, setPendingAction] = useState<SoloAction | null>(null)
  const [voiceSlot, setVoiceSlot] = useState<HTMLDivElement | null>(null)
  // Voice mode: what was said since the last view, shown in the chat before the tutor's analysis is stored.
  const [voiceSaid, setVoiceSaid] = useState<VoiceSaid>([])
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  // Set once a read shows the sent message already stored, while the reply is still pending.
  const [savedEarly, setSavedEarly] = useState(false)
  const sendInFlight = useRef(false)
  // A send can outlive the page; its saved check must not read the attempt after the student left.
  const saveCheck = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(saveCheck.current), [])
  useEffect(() => { if (attempt.data) setView(attempt.data) }, [attempt.data])
  // C7: the moment the activity ends, read both again so the page turns read-only on its own.
  const endsAt = activity.data?.status === 'open' ? activity.data.ends_at : null
  const reloadActivity = activity.reload
  const reloadAttempt = attempt.reload
  useEffect(() => {
    if (endsAt == null) return
    // A clock already past the end while the server still says open: a refused send updates the page.
    const delay = endsAt * 1000 - Date.now() + 500
    if (delay <= 500 || delay > MAX_TIMER_MS) return
    const timer = window.setTimeout(() => { void reloadActivity(); void reloadAttempt() }, delay)
    return () => window.clearTimeout(timer)
  }, [endsAt, reloadActivity, reloadAttempt])
  useEffect(() => {
    if (!view || !(view.state === 'awaiting_tutor' || view.state === 'awaiting_reflection_prompt') || pendingAction) return
    const timer = window.setInterval(() => { void attempt.reload() }, 3000)
    return () => window.clearInterval(timer)
  }, [attempt, pendingAction, view])

  const missingAttempt = attemptGone(attempt.error) || attemptGone(actionError)
  if (isDeletedPracticeActivity(activity.error) || (missingAttempt && activity.data?.practice)) {
    return <main className="solo-dialogue solo-dialogue--message">
      <h1>{t('practiceUnavailable')}</h1>
      <ButtonLink variant="outline" to="/my-dialogues">{t('dialogue.backToPractice')}</ButtonLink>
    </main>
  }
  if (missingAttempt) return <Navigate to="/" replace />
  if (activity.loading && !activity.data) return <main className="solo-dialogue" aria-busy="true" />
  if (!activity.data) {
    const notFound = activity.error instanceof ApiError && activity.error.status === 404
    return <main className="solo-dialogue solo-dialogue--message">
      <h1>{notFound ? t('activity.notFound') : errorMessage(t, activity.error)}</h1>
      <ButtonLink variant="outline" to="/">{t('activity.home')}</ButtonLink>
    </main>
  }
  if (!activity.data.attempt) return <Navigate to={`/learn/activities/${activityId}`} replace />
  if (attempt.loading && !view) return <main className="solo-dialogue" aria-busy="true" />
  if (!view) return <main className="solo-dialogue solo-dialogue--message"><p>{errorMessage(t, attempt.error, 'solo')}</p></main>

  const scenario = currentScenario(view)
  if (!scenario) return <main className="solo-dialogue solo-dialogue--message"><p>{t('scenarioUnavailable')}</p></main>

  async function perform(action: SoloAction, body?: Record<string, unknown>) {
    setActionError(null)
    setStatusMessage(null)
    setPendingAction(action)
    try {
      const next = await api(`/solo/attempts/${view!.id}/${action}`, 'POST', body) as SoloAttemptView
      setView(next)
      return true
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.detail === 'ACTIVITY_ENDED') {
        // The activity ended while the page was open: what is offered now is read again, and
        // the ended notice below takes over from the error.
        await Promise.all([activity.reload(), attempt.reload()])
      } else if (error instanceof ApiError && error.status === 409 && error.detail === 'SOLO_ACTION_UNAVAILABLE') {
        await attempt.reload()
        setStatusMessage(t('statusUpdated'))
      } else if (!(error instanceof ApiError) || error.status === 0) {
        setActionError(error)
        await attempt.reload()
        setStatusMessage(t('statusUpdated'))
      } else {
        setActionError(error)
      }
      return false
    } finally {
      setPendingAction(null)
    }
  }

  /** The backend stores the student's message before it calls the tutor, in the same request.
   * Read the attempt once while that request is still open: if the message is there, show it
   * as saved (A1w) instead of "sending". */
  async function confirmSaved(before: number) {
    try {
      const current = await api(`/solo/attempts/${view!.id}`) as SoloAttemptView
      if (!sendInFlight.current) return
      if (current.state === 'awaiting_tutor' && current.messages.length > before) {
        setView(current)
        setPendingStudent(null)
        setSavedEarly(true)
      }
    } catch {
      // The send itself reports what went wrong.
    }
  }

  async function sendWithSaveCheck(action: SoloAction, body: Record<string, unknown>, pending: { text: string; first: boolean }) {
    setPendingStudent(pending)
    sendInFlight.current = true
    saveCheck.current = window.setTimeout(() => { void confirmSaved(view!.messages.length) }, SAVE_CHECK_MS)
    try {
      return await perform(action, body)
    } finally {
      window.clearTimeout(saveCheck.current)
      sendInFlight.current = false
      setSavedEarly(false)
      setPendingStudent(null)
    }
  }

  /** The first message of a scenario is the student's own answer; the same action carries it. */
  async function sendMessage(body: SoloSendMessageBody) {
    if (resumed) navigate(location.pathname + location.search, { replace: true, state: null })
    return sendWithSaveCheck('send_message', body, { text: body.text, first: view!.state === 'answering' })
  }

  // Wording only: what the student may still do comes from available_actions, which is empty
  // once the activity has ended.
  const ended = activity.data.status === 'ended'
  const waiting = view.state === 'awaiting_tutor'
    || pendingAction === 'send_message'
    || pendingAction === 'retry'

  return <main className="solo-dialogue">
    <header className="solo-dialogue__topbar">
      {/* 我的練習的私人活動直接回「我的練習」（spec §10 M16） */}
      <Link
        className="solo-dialogue__brand"
        to={activity.data.practice ? '/my-dialogues' : `/learn/activities/${activityId}`}
        aria-label={t(activity.data.practice ? 'dialogue.backToPractice' : 'dialogue.back')}
      >
        <span className="solo-dialogue__logo" aria-hidden="true">{t('dialogue.logo')}</span>
        {/* A0m: on a phone the same link is a plain back chevron. */}
        <svg className="solo-dialogue__chevron" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
      </Link>
      <div className="solo-dialogue__course">
        <strong><span className="solo-dialogue__course-name">{activity.data.practice ? t('shell:nav.dialogues') : view.course_name} · </span>{view.activity_title}</strong>
        <span>{t('dialogue.subtitle')}</span>
      </div>
      {/* fb001: a plain way out besides the logo; a practice dialogue goes back to 我的練習 */}
      <Link className="solo-dialogue__exit" to={activity.data.practice ? '/my-dialogues' : `/learn/courses/${view.course_id}`}>
        {t(activity.data.practice ? 'dialogue.backToPractice' : 'dialogue.backToCourse')}
      </Link>
      <span className="solo-dialogue__count">{t('dialogue.count', { current: view.scenario_index + 1 })}</span>
      <span className="solo-dialogue__person" aria-label={view.display_name}>{view.display_name.slice(0, 1)}</span>
    </header>
    <SoloColumns board={<ScenarioBoard
      scenario={scenario}
      progress={view.scenarios.length > 1 ? <SoloProgress view={view} /> : null}
      voice={<div ref={setVoiceSlot} className="solo-voice-slot" />}
    />}>
      <section className="solo-conversation">
        {REVIEW_STATES.includes(view.state)
          ? <>
            <SoloTimeline view={view} cardBelow={showsFinalCard(view)} />
            <FinalReview view={view} pending={pendingAction !== null} perform={perform} />
          </>
          : <>
            <SoloTimeline
              view={view}
              pendingStudent={pendingStudent}
              pendingVoice={voiceSaid}
              waiting={waiting}
              retrying={pendingAction === 'retry'}
              onRetry={() => { void perform('retry') }}
              cardBelow={Boolean(view.candidate_summary)}
            />
            {/* fb023: right above the answer box, where the student is about to write.
                data-feedback-avoid: the feedback button floats above it, as above the answer box. */}
            {resumed && !ended && <p className="solo-ended" role="status" data-feedback-avoid="">{t('dialogue.resumed')}</p>}
            {/* Fizzy 12/08: the card follows the dialogue and comes before voice's status bar, which
                stays at the bottom of the column (solo.css), as the answer box would. */}
            <ViewpointCard
              view={view}
              pending={pendingAction !== null}
              confirming={pendingAction === 'confirm_viewpoint'}
              onConfirm={async () => {
                if (view.summary_digest) await perform('confirm_viewpoint', { summary_digest: view.summary_digest })
              }}
              onRevise={async () => { await perform('revise_viewpoint') }}
            />
            {/* Ended: no voice mode, and not even the "answering resumes later" note of a paused composer.
                While voice is on, VoiceMode shows its status bar in the composer's place (Figma V01–V05). */}
            {!ended && <VoiceMode
              view={view}
              onView={setView}
              onSaid={setVoiceSaid}
              slot={voiceSlot}
              composer={<SoloComposer
                key={`composer-${view.id}-${scenario.index}`}
                view={view}
                pending={pendingAction !== null}
                sending={pendingAction === 'send_message' && !savedEarly}
                onSend={sendMessage}
              />}
            />}
            {can(view, 'next_scenario') && <div className="solo-next">
              <button className="solo-primary" type="button" disabled={pendingAction !== null} onClick={() => { void perform('next_scenario') }}>
                {t('next.button')} <span aria-hidden="true">→</span>
              </button>
            </div>}
          </>}
        {ended && <p className="solo-ended" role="status">{t('dialogue.ended')}</p>}
        {statusMessage && <p className="solo-action-status" role="status">{statusMessage}</p>}
        {actionError && <p className="solo-action-error" role="alert">{errorMessage(t, actionError, 'solo')}</p>}
      </section>
    </SoloColumns>
  </main>
}
