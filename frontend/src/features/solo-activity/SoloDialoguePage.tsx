import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../../contract/classroomClient'
import { useResource } from '../../contract/useResource'
import { useAccountLocale, useLocalizedResource } from '../../shared/useLocalizedResource'
import { errorMessage } from '../../i18n/errors'
import { useT } from '../../i18n/useT'
import { ButtonLink } from '../../ui'
import '../../styles/solo.css'
import { FinalReview, showsFinalCard } from './FinalReview'
import { ScenarioBoard } from './ScenarioBoard'
import { SoloColumns } from './SoloColumns'
import { composerShown, SoloComposer } from './SoloComposer'
import { SoloProgress } from './SoloProgress'
import { SoloSide } from './SoloSide'
import { soloSendId, unsentSoloDraft } from './soloDraft'
import { SoloTimeline } from './SoloTimeline'
import { UnsentText } from './UnsentText'
import { focusAnswer, useStepFocus } from './useStepFocus'
import { usePhone } from './materials/usePhone'
import { AFTER_SUMMARY_STATES, can, currentScenario, inReview, isDeletedPracticeActivity, unanswered, type SoloAction, type SoloActivityView, type SoloAttemptView, type SoloSendMessageBody } from './soloView'
import { ViewpointCard } from './ViewpointCard'
import type { VoiceSaid } from './voice/useSoloVoice'
import { VoiceMode } from './voice/VoiceMode'

const SAVE_CHECK_MS = 1000
const LOST_CHECK_MS = 3000
const LOST_READ_TIMEOUT_MS = 10_000
// setTimeout holds a signed 32-bit delay; a later end time is checked again when the page reloads.
// Started on the original for lack of a translation: ask this often, this many times, whether one is there.
const TRANSLATION_CHECK_MS = 10_000
const TRANSLATION_CHECKS = 12
const MAX_TIMER_MS = 2 ** 31 - 1
const WAITING_STATES: ReadonlyArray<SoloAttemptView['state']> = ['awaiting_tutor', 'awaiting_reflection_prompt', 'awaiting_after_summary']

/** The server is at work on its own: the page reads the attempt again until it is done. */
function serverWorking(view: SoloAttemptView): boolean {
  return view.writing_next_scenario || WAITING_STATES.includes(view.state)
}

/** A removed course attempt or a soft-deleted private practice. */
function attemptGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.detail === 'SOLO_ATTEMPT_NOT_FOUND'
}

/** The teacher deleted the activity while its dialogue was open. */
function activityGone(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.detail === 'ACTIVITY_NOT_FOUND'
}

/** Whether an action whose answer was lost did reach the server: `after` has the message it
 * carried or, for an action without one, the attempt has moved on. */
function arrived(before: SoloAttemptView, after: SoloAttemptView, body?: Record<string, unknown>): boolean {
  const text = body?.text
  if (typeof text !== 'string') return after.state !== before.state || after.scenario_index !== before.scenario_index
  const known = new Set(before.messages.map(message => message.id))
  return after.messages.some(message => message.role === 'student' && message.text === text && !known.has(message.id))
}

/** The attempt as the server has it, or null when it cannot be read or does not answer in time: a
 * connection that died without a word would keep the box locked for good. An answer after that is
 * dropped, and the request itself ended, so that unanswered ones do not use up the connections. */
async function rereadAttempt(id: string): Promise<SoloAttemptView | null> {
  const controller = new AbortController()
  let timer: number | undefined
  const late = new Promise<null>(resolve => {
    timer = window.setTimeout(() => { resolve(null); controller.abort() }, LOST_READ_TIMEOUT_MS)
  })
  const read = (api(`/solo/attempts/${id}`, 'GET', undefined, controller.signal) as Promise<SoloAttemptView>).catch(() => null)
  try {
    return await Promise.race([read, late])
  } finally {
    window.clearTimeout(timer)
  }
}

/**
 * Another page that runs the same dialogue (the teacher's 試答 in course/bank): where the
 * attempt is read from and what goes around it. The dialogue itself, its buttons included, is
 * this page's; the buttons still come only from available_actions.
 */
export interface SoloDialogueFrame {
  /** GET path answering { attempt }: the attempt view, the same as /solo/attempts/{id} */
  path: string
  /** Read once and never polled; no voice card either (看試答紀錄 shows a finished record). */
  still?: boolean
  /** The top bar's title block, and what replaces the back link on its right */
  heading(view: SoloAttemptView): ReactNode
  exit: ReactNode
  /** Right under the scenario board */
  boardNote?: ReactNode
  /** At the bottom of the left column */
  aside?: ReactNode
  /** The attempt is not there (or not this teacher's) */
  missing: ReactNode
  /** The finished review card: no 回到活動 (that is the student's activity page), and this
   * title instead of 「這個活動已經完成」 when it ended without a summary */
  finished?: { noSummaryTitle: string }
  /** What the page says when it was opened on a dialogue left unfinished (navigation state resumed) */
  resumedNote?: string
  /** 情境／查一查 on the left, as a student has them minus 老師的資料 (試答 has no materials);
   * it searches on its own count. */
  side?: boolean
}

type Framed = { attempt: SoloAttemptView }

export function SoloDialoguePage({ frame }: { frame?: SoloDialogueFrame } = {}) {
  const { t } = useT('solo')
  // fb023: 從挑題視窗開始，但這題還有沒聊完的對話，後端把學生帶回那一段（resumed）。
  // 學生送出訊息後就拿掉：連同瀏覽紀錄裡的 state 一起清掉，重新整理也不會再出現。
  const location = useLocation()
  const navigate = useNavigate()
  const routeState = location.state as { resumed?: boolean; attemptId?: string } | null
  const { activityId = '' } = useParams()
  const [continued, setContinued] = useState<string | null>(null)
  const resumed = routeState?.resumed === true && continued !== activityId
  // 正在讀的網頁（useBackCloses）會多一筆帶著同樣 state 的瀏覽紀錄：退回哪一筆就清哪一筆。
  useEffect(() => {
    if (routeState?.resumed === true && !resumed) navigate(location.pathname + location.search, { replace: true, state: null })
  }, [routeState, resumed, navigate, location.pathname, location.search])
  // The names in the top bar follow the language. The attempt is read again for it only while nothing
  // has been said, or in 我的練習, whose first scenario the server shows in the account's language (below).
  const activity = useLocalizedResource<SoloActivityView>(frame ? null : `/solo/activities/${activityId}`)
  // 活動頁帶進來的 attemptId 讓 attempt 的 GET 跟活動的 GET 同時發出，不必等活動回來才知道 id。
  // 只帶 id、不帶資料：history state 在重新整理、上一頁後原封不動回來，內容一律以伺服器現在的為準。
  const stateAttemptId = typeof routeState?.attemptId === 'string' ? routeState.attemptId : null
  const attemptId = frame ? null : activity.data ? activity.data.attempt?.id ?? null : stateAttemptId
  const attempt = useResource<SoloAttemptView | Framed>(frame ? frame.path : attemptId ? `/solo/attempts/${attemptId}` : null)
  const loaded = attempt.data ? (frame ? (attempt.data as Framed).attempt : attempt.data as SoloAttemptView) : null
  const [view, setView] = useState<SoloAttemptView | null>(null)
  const shownView = useRef(view)
  shownView.current = view
  const [actionError, setActionError] = useState<unknown>(null)
  // An action whose answer was lost while the attempt could not be read either.
  const [lost, setLost] = useState<{ before: SoloAttemptView; body?: Record<string, unknown> } | null>(null)
  const [pendingStudent, setPendingStudent] = useState<{ text: string; first: boolean } | null>(null)
  const [pendingAction, setPendingAction] = useState<SoloAction | null>(null)
  const [voiceSlot, setVoiceSlot] = useState<HTMLDivElement | null>(null)
  const [dockSlot, setDockSlot] = useState<HTMLDivElement | null>(null)
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null)
  const phone = usePhone()
  // Voice mode: what was said since the last view, shown in the chat before the tutor's analysis is stored.
  const [voiceSaid, setVoiceSaid] = useState<VoiceSaid>([])
  // The card on screen was asked for (整理我的想法), so a phone shows it from its start too.
  const [cardFromStart, setCardFromStart] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  // Set once a read shows the sent message already stored, while the reply is still pending.
  const [savedEarly, setSavedEarly] = useState(false)
  const sendInFlight = useRef(false)
  // The attempt as confirmSaved read it, with the message being sent already in it.
  const savedView = useRef<SoloAttemptView | null>(null)
  // A send can outlive the page; its saved check must not read the attempt after the student left.
  const saveCheck = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(saveCheck.current), [])
  useEffect(() => { if (loaded) setView(loaded) }, [loaded])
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
  // Nothing offered and no reply awaited, in an activity last read as open: it may have ended or been
  // deleted meanwhile (while the reply was awaited, say). Read it again, so the page says which.
  const idle = view !== null && !serverWorking(view) && view.available_actions.length === 0
  const readAsOpen = activity.data?.status === 'open'
  useEffect(() => { if (idle && readAsOpen) void reloadActivity() }, [idle, readAsOpen, reloadActivity, view])
  useEffect(() => {
    if (frame?.still || !view || !serverWorking(view) || pendingAction) return
    const timer = window.setInterval(() => { void attempt.reload() }, 3000)
    return () => window.clearInterval(timer)
  }, [attempt, frame?.still, pendingAction, view])

  // Cut off for longer than a moment: once the attempt can be read again, it says whether the action
  // arrived. If it did, it is no failure; if not, the text is still there to be sent.
  useEffect(() => {
    if (!lost) return
    let live = true
    const read = async () => {
      const shown = shownView.current
      const now = await rereadAttempt(lost.before.id)
      // Reads may overlap and answer late. The first answer ends the asking, and so does sending
      // again; one that set out before the view on screen is older than it, and the next read tells.
      if (!live || !now || shownView.current !== shown) return
      setLost(null)
      setView(now)
      if (arrived(lost.before, now, lost.body)) setActionError(null)
    }
    const timer = window.setInterval(() => { void read() }, LOST_CHECK_MS)
    const online = () => { void read() }
    window.addEventListener('online', online)
    return () => { live = false; window.clearInterval(timer); window.removeEventListener('online', online) }
  }, [lost])

  // Until the first message, and in 我的練習 always, the scenario follows the language; the server
  // picks the text. An answer older than the view on screen, or one that comes while a message is
  // being sent, is dropped: the message says which words it answers (scenario_text).
  const locale = useAccountLocale()
  const readIn = useRef(locale)
  const viewId = view?.id
  const untranslated = view !== null && !frame?.still && unanswered(view) && currentScenario(view)?.translation_origin === 'untranslated'
  const still = frame?.still
  const practice = activity.data?.practice === true
  useEffect(() => {
    if (!viewId || still) return
    let live = true
    let checks = 0
    const read = async () => {
      const shown = shownView.current
      if (!shown || !(practice || unanswered(shown)) || sendInFlight.current) return
      const now = await rereadAttempt(viewId)
      if (!live || !now || shownView.current !== shown || sendInFlight.current) return
      setView(now)
      return now
    }
    if (readIn.current !== locale) {
      readIn.current = locale
      void read()
    }
    const timer = untranslated ? window.setInterval(() => {
      checks += 1
      if (checks >= TRANSLATION_CHECKS) window.clearInterval(timer)
      // The title in the header is the activity's, translated along with the scenario.
      void read().then(now => {
        if (now && currentScenario(now)?.translation_origin !== 'untranslated') void reloadActivity()
      })
    }, TRANSLATION_CHECK_MS) : undefined
    return () => { live = false; window.clearInterval(timer) }
  }, [locale, viewId, still, practice, untranslated, reloadActivity])

  useStepFocus(view)

  // history state 裡的 attemptId 可能已經不在（被移出課程、換了帳號）：等活動回來確認它就是這個活動的 attempt，才算不見了。
  const attemptConfirmed = frame || (activity.data != null && activity.data.attempt?.id === attemptId)
  const missingAttempt = (attemptConfirmed && attemptGone(attempt.error)) || attemptGone(actionError)
  if (frame) {
    if (missingAttempt) return <main className="solo-dialogue solo-dialogue--message">{frame.missing}</main>
    if (!view) {
      if (attempt.loading || !attempt.error) return <main className="solo-dialogue" aria-busy="true" />
      return <main className="solo-dialogue solo-dialogue--message"><p>{errorMessage(t, attempt.error, 'solo')}</p></main>
    }
  } else {
    if (isDeletedPracticeActivity(activity.error) || (missingAttempt && activity.data?.practice)) {
      return <main className="solo-dialogue solo-dialogue--message">
        <h1>{t('practiceUnavailable')}</h1>
        <ButtonLink variant="outline" to="/my-dialogues">{t('dialogue.backToPractice')}</ButtonLink>
      </main>
    }
    // 課程被刪或被移出課程，後端都只說找不到：首頁說一次為什麼回來了
    if (missingAttempt) return <Navigate to="/" replace state={{ dialogueGone: true }} />
    if (activity.loading && !activity.data) return <main className="solo-dialogue" aria-busy="true" />
    const gone = activityGone(activity.error) || activityGone(actionError)
    if (!activity.data || gone) {
      const notFound = gone || (activity.error instanceof ApiError && activity.error.status === 404)
      return <main className="solo-dialogue solo-dialogue--message">
        <h1>{notFound ? t('activity.notFound') : errorMessage(t, activity.error)}</h1>
        {gone && view && <UnsentText text={unsentSoloDraft(view, view.state === 'reflecting' ? 'final' : AFTER_SUMMARY_STATES.includes(view.state) ? 'after' : 'composer')} />}
        <ButtonLink variant="outline" to="/">{t('activity.home')}</ButtonLink>
      </main>
    }
    if (!activity.data.attempt) return <Navigate to={`/learn/activities/${activityId}`} replace />
    if (attempt.loading && !view) return <main className="solo-dialogue" aria-busy="true" />
    if (!view) return <main className="solo-dialogue solo-dialogue--message"><p>{errorMessage(t, attempt.error, 'solo')}</p></main>
  }

  const scenario = currentScenario(view)
  if (!scenario) return <main className="solo-dialogue solo-dialogue--message"><p>{t('scenarioUnavailable')}</p></main>

  async function perform(action: SoloAction, body?: Record<string, unknown>) {
    setActionError(null)
    setStatusMessage(null)
    setPendingAction(action)
    setLost(null)
    try {
      // Only a message needs it: any other action done twice is refused by the state it left.
      const sent = typeof body?.text === 'string' ? { ...body, send_id: soloSendId(view!, body.text) } : body
      const next = await api(`/solo/attempts/${view!.id}/${action}`, 'POST', sent) as SoloAttemptView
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
        // The answer was lost, not necessarily the action. Only what the server has now can tell;
        // while it cannot be read either, the action counts as not done, the text stays, and the
        // effect above goes on asking.
        const read = await rereadAttempt(view!.id)
        const now = read ?? savedView.current
        if (now) setView(now)
        if (!read) setLost({ before: view!, body })
        if (now && arrived(view!, now, body)) return true
        setActionError(error)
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
  async function confirmSaved(before: number, check: number) {
    try {
      const current = await api(`/solo/attempts/${view!.id}`) as SoloAttemptView
      // Answered late, it may belong to an earlier send than the one under way.
      if (!sendInFlight.current || saveCheck.current !== check) return
      if (current.state === 'awaiting_tutor' && current.messages.length > before) {
        savedView.current = current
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
    savedView.current = null
    sendInFlight.current = true
    const check = window.setTimeout(() => { void confirmSaved(view!.messages.length, check) }, SAVE_CHECK_MS)
    saveCheck.current = check
    try {
      return await perform(action, body)
    } finally {
      window.clearTimeout(saveCheck.current)
      sendInFlight.current = false
      // Only this send may fall back on it: for any later action it is an old state of the attempt.
      savedView.current = null
      setSavedEarly(false)
      setPendingStudent(null)
    }
  }

  /** The first message of a scenario is the student's own answer; the same action carries it. */
  async function sendMessage(body: SoloSendMessageBody) {
    if (resumed) setContinued(activityId)
    setCardFromStart(false)
    const first = unanswered(view!) ? { ...body, scenario_text: scenario!.text } : body
    return sendWithSaveCheck('send_message', first, { text: body.text, first: view!.state === 'answering' })
  }

  // Wording only: what the student may still do comes from available_actions, which is empty
  // once the activity has ended.
  const ended = activity.data?.status === 'ended'
  const waiting = view.state === 'awaiting_tutor'
    || pendingAction === 'send_message'
    || pendingAction === 'retry'
  // On a phone SoloSide puts its 老師的資料／查一查 buttons here: in the answer box (or voice's
  // status bar in its place), or on their own wherever there is no answer box: 確認想法, 回顧,
  // 最後反思, and once the activity has ended. A course activity has both; 我的練習 and 試答 查一查 only.
  const sided = !frame || frame.side === true
  const dock = sided ? <div ref={setDockSlot} className="solo-dock-slot" /> : null
  const inComposer = !ended && !frame?.still && !inReview(view) && composerShown(view)

  return <main className="solo-dialogue">
    {frame
      ? <header className="solo-dialogue__topbar">
        {/* 試答（Figma 1718-1865）：logo 只是標誌，出口是右上的按鈕；沒有頭像 */}
        <span className="solo-dialogue__brand"><span className="solo-dialogue__logo" aria-hidden="true">{t('dialogue.logo')}</span></span>
        <div className="solo-dialogue__course">{frame.heading(view)}</div>
        <span className="solo-dialogue__count">{t('dialogue.count', { current: view.scenario_index + 1 })}</span>
        {frame.exit}
      </header>
      : <header className="solo-dialogue__topbar">
        {/* 我的練習的私人活動直接回「我的練習」（spec §10 M16） */}
        <Link
          className="solo-dialogue__brand"
          to={practice ? '/my-dialogues' : `/learn/activities/${activityId}`}
          aria-label={t(practice ? 'dialogue.backToPractice' : 'dialogue.back')}
        >
          <span className="solo-dialogue__logo" aria-hidden="true">{t('dialogue.logo')}</span>
          {/* A0m: on a phone the same link is a plain back chevron. */}
          <svg className="solo-dialogue__chevron" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
        </Link>
        <div className="solo-dialogue__course">
          <strong><span className="solo-dialogue__course-name">{practice ? t('shell:nav.dialogues') : activity.data!.course_name} · </span>{activity.data!.title}</strong>
        </div>
        {/* fb001: a plain way out besides the logo; a practice dialogue goes back to 我的練習 */}
        <Link className="solo-dialogue__exit" to={practice ? '/my-dialogues' : `/learn/courses/${view.course_id}`}>
          {t(practice ? 'dialogue.backToPractice' : 'dialogue.backToCourse')}
        </Link>
        <span className="solo-dialogue__count">{t('dialogue.count', { current: view.scenario_index + 1 })}</span>
        <span className="solo-dialogue__person" aria-label={view.display_name}>{view.display_name.slice(0, 1)}</span>
      </header>}
    <SoloColumns board={(() => {
      const board = (tabs: ReactNode = null, panel: ReactNode = null) => <ScenarioBoard
        scenario={scenario}
        progress={view.scenarios.length > 1 ? <SoloProgress view={view} /> : null}
        voice={<div ref={setVoiceSlot} className="solo-voice-slot" />}
        note={frame?.boardNote}
        footer={frame?.aside}
        tabs={tabs}
        panel={panel}
      />
      // 老師的資料 belongs to a course activity; 我的練習 and 試答 have 情境／查一查 only; 看試答紀錄 keeps the board alone.
      if (!sided) return board()
      return <SoloSide activityId={frame ? view.activity_id : activityId} ended={ended} scenario={scenario} onTalk={focusAnswer} dockSlot={dockSlot} materials={!frame && !practice} studentName={view.display_name}>{board}</SoloSide>
    })()}>
      <section className="solo-conversation">
        {inReview(view)
          ? <>
            <SoloTimeline view={view} cardBelow={showsFinalCard(view)} />
            {resumed && frame?.resumedNote && <p className="solo-ended" role="status">{frame.resumedNote}</p>}
            <FinalReview view={view} pending={pendingAction !== null} perform={perform} finished={frame?.finished} />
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
              cardFromStart={cardFromStart}
            />
            {/* fb023: right above the answer box, where the student is about to write.
                data-feedback-avoid: the feedback button floats above it, as above the answer box. */}
            {resumed && !ended && <p className="solo-ended" role="status" data-feedback-avoid="">{frame?.resumedNote ?? t('dialogue.resumed')}</p>}
            {/* Fizzy 12/08: the card follows the dialogue and comes before voice's status bar, which
                stays at the bottom of the column (solo.css), as the answer box would. */}
            <ViewpointCard
              view={view}
              pending={pendingAction !== null}
              confirming={pendingAction === 'confirm_viewpoint'}
              fromStart={cardFromStart}
              onConfirm={async () => {
                if (view.summary_digest) await perform('confirm_viewpoint', { summary_digest: view.summary_digest })
              }}
              onTalkMore={async () => { await perform('talk_more') }}
              onRevise={async () => { await perform('revise_viewpoint') }}
            />
            {/* Words begun before 整理我的想法 was pressed: 再聊聊 brings them back into the box, 繼續 leaves it. */}
            {!ended && view.candidate_summary && <UnsentText text={unsentSoloDraft(view)} />}
            {/* Ended: no voice mode, and not even the "answering resumes later" note of a paused composer.
                While voice is on, VoiceMode shows its status bar in the composer's place (Figma V01–V05). */}
            {!ended && !frame?.still && <VoiceMode
              view={view}
              onView={setView}
              onSaid={setVoiceSaid}
              onLeft={attempt.reload}
              practice={practice}
              slot={voiceSlot}
              barSlot={barSlot}
              dock={inComposer ? dock : null}
              composer={(entry, finishing) => <SoloComposer
                voiceEntry={entry}
                finishing={finishing}
                key={`composer-${view.id}-${scenario.index}`}
                view={view}
                pending={pendingAction !== null}
                sending={pendingAction === 'send_message' && !savedEarly}
                onSend={sendMessage}
                onSummarize={() => { setCardFromStart(true); void perform('refresh_summary') }}
                dock={inComposer ? dock : null}
              />}
            />}
            {can(view, 'next_scenario') && <div className="solo-next">
              <button className="solo-primary" type="button" disabled={pendingAction !== null} onClick={() => { void perform('next_scenario') }}>
                {t('next.button')} <span aria-hidden="true">→</span>
              </button>
            </div>}
          </>}
        {ended && <p className="solo-ended" role="status">{t('dialogue.ended')}</p>}
        {/* The answer box is gone; what was still in it stays readable, to copy (FinalReview keeps its own). */}
        {ended && !inReview(view) && <UnsentText text={unsentSoloDraft(view)} />}
        {statusMessage && <p className="solo-action-status" role="status">{statusMessage}</p>}
        {actionError && <p className="solo-action-error" role="alert">{errorMessage(t, actionError, 'solo')}</p>}
      </section>
      {/* Below the scrolling conversation, not in it: a card's own buttons stick to the bottom of the
          conversation, and a second sticky row there covered 不太對. Voice's status bar likewise. */}
      {phone && !inComposer && <div ref={setBarSlot} />}
      {!inComposer && dock}
    </SoloColumns>
  </main>
}
