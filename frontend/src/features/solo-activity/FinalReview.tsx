import { useEffect, useRef, useState, type RefObject } from 'react'
import { api } from '../../contract/classroomClient'
import type { components } from '../../contract/classroomTypes'
import { useT } from '../../i18n/useT'
import { ButtonLink } from '../../ui'
import { answerExcess, AnswerTooLong } from './answerLimit'
import { lookupText } from './materials/selectedWords'
import { clearSoloDraft, dropSentSoloDraft, soloDraftKey, unsentSoloDraft, writeSoloDraft } from './soloDraft'
import { AFTER_SUMMARY_STATES, can, type SoloAction, type SoloAttemptView } from './soloView'
import { onPhone } from './SoloTimeline'
import { UnsentText } from './UnsentText'
import { useShowReply } from './useShowReply'
import { useSoloArrived } from './useSoloArrived'
import { CARD_ID } from './useStepFocus'

type ExportView = components['schemas']['SoloAttemptExportView']

type FinalSummary = NonNullable<SoloAttemptView['final_summary']>
type Props = {
  view: SoloAttemptView
  pending: boolean
  perform(action: SoloAction, body?: Record<string, unknown>): Promise<boolean>
  /** From SoloDialogueFrame.finished: another page's finished card */
  finished?: { noSummaryTitle: string }
}

/** Whether the review shows the final summary card (rather than the bar that writes it). */
export function showsFinalCard(view: SoloAttemptView) {
  return (view.state === 'reflecting' && Boolean(view.final_summary)) || view.state === 'completed' || AFTER_SUMMARY_STATES.includes(view.state)
}

/** #282: on desktop the conversation column scrolls as one; when a card appears, or is rewritten
 * after 不太對, the column stops at its title: the dialogue above, the buttons further down.
 * A scenario's card stops at Socrates' question above it (Fizzy 12/08). On a phone that card is
 * short and the latest stays in view, as before; the final summary fills more than the screen, so
 * it stops at its title there too (`phoneToo`), to be read from the start. */
export function useShowTitle(key: string, phoneToo = false) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const card = ref.current
    if (!card || (onPhone() && !phoneToo) || typeof card.scrollIntoView !== 'function') return
    card.scrollIntoView({ block: 'start', behavior: 'auto' })
  }, [key, phoneToo])
  return ref
}

/** The review after the last scenario (O6): the final summary is written, then the student says
 * whether it is right: 對，確認, or 不太對 with one sentence; a second 不太對 ends it as 未確認. Only once
 * it is confirmed is the student asked whether to talk on (O10). Every button comes from
 * available_actions; the state only picks which part of the review is on screen. */
export function FinalReview({ view, pending, perform, finished }: Props) {
  const summary = view.final_summary
  if (view.state === 'reflecting' && summary) return <FinalCheck view={view} summary={summary} pending={pending} perform={perform} />
  if (view.state === 'completed' || AFTER_SUMMARY_STATES.includes(view.state)) {
    return <FinalDone view={view} finished={finished} pending={pending} perform={perform} />
  }
  return <FinalBar view={view} pending={pending} perform={perform} />
}

function FinalBar({ view, pending, perform }: Props) {
  const { t } = useT('solo')
  const writing = view.state === 'awaiting_reflection_prompt'
  const subtitle = writing
    ? t('final.writing')
    : view.notice === 'owner_provider_missing'
      ? t('final.ownerMissing')
      : view.notice ? t('final.failed') : t('review.subtitle')
  return <section className="solo-review" aria-labelledby="solo-review-title">
    <div>
      <h2 id="solo-review-title">{t('review.title')}</h2>
      <p role={writing || view.notice ? 'status' : undefined}>{subtitle}</p>
      <NoNextScenario view={view} />
    </div>
    <div className="solo-review__action">
      {can(view, 'retry_reflection_prompt') && <button className="solo-review__start" type="button" disabled={pending} onClick={() => { void perform('retry_reflection_prompt') }}>
        {view.notice || writing ? t('final.retry') : t('final.write')} <span aria-hidden="true">→</span>
      </button>}
      {can(view, 'submit_review') && <button className="solo-review__skip" type="button" disabled={pending} onClick={() => { void perform('submit_review') }}>
        {t('final.finish')}
      </button>}
    </div>
  </section>
}

/** The review came early because the next scenario could not be written: said until the student has
 * answered the first summary, so it is not mistaken for the planned end. */
function NoNextScenario({ view }: { view: SoloAttemptView }) {
  const { t } = useT('solo')
  if (!view.next_scenario_failed || view.final_revised) return null
  return <p className="solo-final__note" role="status">{t('final.noNextScenario')}</p>
}

function FinalCheck({ view, summary, pending, perform }: Props & { summary: FinalSummary }) {
  const { t } = useT('solo')
  const draftKey = soloDraftKey(view.id, view.scenario_index, 'final')
  const [text, setText] = useState(() => unsentSoloDraft(view, 'final'))
  // Come back to an unsent sentence: the form is open, or the student would not know it is there.
  const [revising, setRevising] = useState(text !== '')
  const sentence = text.trim()
  const tooLong = answerExcess(text) > 0
  const cardRef = useShowTitle(`check|${view.final_digest ?? ''}`, true)
  // The activity ended while the sentence was being written: it can no longer be sent.
  const canRevise = can(view, 'continue_reflection')
  // Stored after all: this is the summary written from it. The form closes, so that the student says
  // 對 or 不太對 to the new one instead of sending the old sentence at it.
  useSoloArrived(view, pending, arrived => {
    dropSentSoloDraft(draftKey, arrived)
    if (text.trim() !== arrived) return
    setText('')
    setRevising(false)
    // The form goes and takes the focus with it: leave a keyboard user on the card.
    if (cardRef.current?.contains(document.activeElement)) cardRef.current.focus({ preventScroll: true })
  })

  async function sendRevision() {
    if (!sentence || tooLong) return
    if (await perform('continue_reflection', { text: sentence })) {
      dropSentSoloDraft(draftKey, sentence)
      setRevising(false)
      setText('')
    }
  }

  // Right after all: a sentence begun against this summary is not coming back.
  async function confirm() {
    if (await perform('submit_reflection', { summary_digest: view.final_digest })) clearSoloDraft(draftKey)
  }

  return <section ref={cardRef} id={CARD_ID} tabIndex={-1} className="solo-viewpoint solo-final" aria-labelledby="solo-final-title">
    <header>
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div>
        <h2 id="solo-final-title">{t('final.title')}</h2>
        <p>{t('final.subtitle')}</p>
        <NoNextScenario view={view} />
      </div>
    </header>
    <Feedback view={view} />
    <SummaryBody summary={summary} />
    {revising && canRevise
      ? <form className="solo-final__revise" onSubmit={event => { event.preventDefault(); void sendRevision() }}>
        <label htmlFor="solo-final-revise">{t('final.reviseLabel')}</label>
        <textarea
          id="solo-final-revise"
          value={text}
          aria-invalid={tooLong || undefined}
          aria-describedby={tooLong ? 'solo-final-limit' : undefined}
          placeholder={t('final.revisePlaceholder')}
          disabled={pending}
          onChange={event => {
            setText(event.target.value)
            writeSoloDraft(draftKey, event.target.value)
          }}
        />
        <AnswerTooLong text={text} id="solo-final-limit" />
        {view.final_revised && <p className="solo-final__last">{t('final.lastChance')}</p>}
        <div className="solo-viewpoint__actions">
          <button className="solo-secondary" type="button" disabled={pending} onClick={() => setRevising(false)}>{t('final.reviseCancel')}</button>
          <button className="solo-primary" type="submit" disabled={pending || !sentence || tooLong}>
            {t(view.final_revised ? 'final.reviseEnd' : 'final.reviseSend')}
          </button>
        </div>
      </form>
      : <div className="solo-viewpoint__actions">
        {canRevise && <button className="solo-secondary" type="button" disabled={pending} onClick={() => setRevising(true)}>
          {t('final.revise')}
        </button>}
        {can(view, 'submit_reflection') && <button className="solo-primary" type="button" disabled={pending || !view.final_digest} onClick={() => { void confirm() }}>
          {t('final.confirm')}
        </button>}
      </div>}
    {!canRevise && <UnsentText text={text} />}
  </section>
}

function FinalDone({ view, finished, pending, perform }: Props) {
  const { t } = useT('solo')
  const summary = view.final_summary
  const cardRef = useShowTitle('done', true)
  const [talking, setTalking] = useState(false)
  const talk = view.messages.filter(message => message.after_summary)
  const [drafted] = useState(() => unsentSoloDraft(view, 'after') !== '')
  // The box shows once the student asked to talk on, has already, or left a sentence in it: the
  // button is offered only by the backend (talk_after_summary), this only says whether it was
  // pressed yet.
  const open = talking || drafted || talk.length > 0
  const askToTalk = can(view, 'talk_after_summary') && !open
  return <>
    <section ref={cardRef} className="solo-viewpoint solo-final" aria-labelledby="solo-final-title">
    <header>
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div>
        <h2 id="solo-final-title">{summary ? t('final.doneTitle') : finished?.noSummaryTitle ?? t('final.doneNoSummary')}</h2>
        {view.final_status && <p className={`solo-final__status solo-final__status--${view.final_status}`}>
          {t(view.final_status === 'confirmed' ? 'final.confirmed' : 'final.unconfirmed')}
        </p>}
      </div>
    </header>
    <Feedback view={view} />
    {summary && <SummaryBody summary={summary} />}
    {/* The question sits with the buttons: on a phone they stick to the bottom and would cover it. */}
    <div className={`solo-viewpoint__actions${askToTalk ? ' solo-final__actions' : ''}`}>
      {askToTalk && <p className="solo-final__ask">{t('final.talkAsk')}</p>}
      <DownloadButton view={view} />
      {askToTalk && <button className="solo-secondary solo-final__talk" type="button" disabled={pending} onClick={() => setTalking(true)}>
        {t('final.talkMore')}
      </button>}
      {!finished && <ButtonLink variant="outline" to={`/learn/activities/${view.activity_id}`}>{t('final.back')}</ButtonLink>}
    </div>
    </section>
    {open && AFTER_SUMMARY_STATES.includes(view.state) && <AfterSummaryTalk view={view} pending={pending} perform={perform} focus={talking} />}
  </>
}

/** Talking on after the confirmed summary (O10): the messages since, and a box to write the next.
 * What is said here changes neither the summary above nor any confirmed view. */
function AfterSummaryTalk({ view, pending, perform, focus }: Pick<Props, 'view' | 'pending' | 'perform'> & { focus: boolean }) {
  const { t } = useT('solo')
  const draftKey = soloDraftKey(view.id, view.scenario_index, 'after')
  const [text, setText] = useState(() => unsentSoloDraft(view, 'after'))
  const [sent, setSent] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const sentence = text.trim()
  const tooLong = answerExcess(text) > 0
  const talk = view.messages.filter(message => message.after_summary)
  // A failed reply, or one that never came (the wait went stale, e.g. the server restarted
  // mid-call): the backend offers retry, so the student sees it instead of thinking forever.
  const offerRetry = can(view, 'retry') && !retrying
  const waiting = (view.state === 'awaiting_after_summary' || sent !== null || retrying) && !offerRetry
  const failed = offerRetry || (view.state === 'after_summary_unavailable' && !retrying)
  const last = talk.at(-1)
  const { sectionRef, latestRef } = useShowReply(failed ? 'failed' : waiting ? 'waiting' : last?.role === 'tutor' ? last.id : '', box)
  // Only right after 再聊聊 was pressed: a reload must not raise a phone's keyboard by itself.
  useEffect(() => { if (focus) box.current?.focus() }, [focus])
  // Put back when its answer was lost, and stored after all: not to be sent again.
  useSoloArrived(view, pending, arrived => {
    dropSentSoloDraft(draftKey, arrived)
    setText(current => current.trim() === arrived ? '' : current)
  })

  async function send() {
    if (!sentence || tooLong) return
    setSent(sentence)
    setText('')
    const done = await perform('talk_after_summary', { text: sentence })
    if (done) dropSentSoloDraft(draftKey, sentence)
    else setText(sentence)
    setSent(null)
  }

  async function retry() {
    setRetrying(true)
    try { await perform('retry') } finally { setRetrying(false) }
  }

  return <section ref={sectionRef} className="solo-after" aria-labelledby="solo-after-title">
    <h2 id="solo-after-title">{t('after.title')}</h2>
    <p className="solo-after__intro">{t('after.intro')}</p>
    {talk.map(message => message.role === 'tutor'
      ? <article key={message.id} ref={message === last && !failed && !waiting ? latestRef : undefined} className="solo-message solo-message--tutor">
        <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
        <div><strong>{t('timeline.socrates')}</strong><p {...lookupText}>{message.text}</p></div>
      </article>
      : <article key={message.id} className="solo-message solo-message--student">
        <strong className="solo-message__label">{t('timeline.me')}</strong>
        <div><p>{message.text}</p></div>
      </article>)}
    {sent !== null && <article className="solo-message solo-message--student">
      <strong className="solo-message__label">{t('timeline.me')}</strong>
      <div><p>{sent}</p></div>
    </article>}
    {waiting && <article ref={latestRef} className="solo-message solo-message--tutor" role="status">
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div><strong>{t('timeline.socrates')}</strong><p>{t('timeline.thinking')}</p></div>
    </article>}
    {failed && <div ref={latestRef as RefObject<HTMLDivElement>} className="solo-unavailable" role="status">
      <div>
        <strong>{view.notice === 'owner_provider_missing' ? t('unavailable.ownerMissing') : t('unavailable.title')}</strong>
        <p>{t('unavailable.saved')}</p>
      </div>
      {offerRetry && <button className="solo-primary" type="button" disabled={pending} onClick={() => { void retry() }}>{t('unavailable.retry')}</button>}
    </div>}
    {can(view, 'talk_after_summary') && <form className="solo-after__form" onSubmit={event => { event.preventDefault(); void send() }}>
      <label htmlFor="solo-after-text">{t('after.label')}</label>
      <textarea
        id="solo-after-text"
        ref={box}
        value={text}
        aria-invalid={tooLong || undefined}
        aria-describedby={tooLong ? 'solo-after-limit' : undefined}
        placeholder={t('after.placeholder')}
        disabled={pending}
        onChange={event => {
          setText(event.target.value)
          writeSoloDraft(draftKey, event.target.value)
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send() }
        }}
      />
      <AnswerTooLong text={text} id="solo-after-limit" />
      <div className="solo-after__actions">
        <button className="solo-primary" type="submit" disabled={pending || !sentence || tooLong}>{t('after.send')}</button>
      </div>
    </form>}
    {view.state === 'talking_after_summary' && view.after_summary_capped && <p className="solo-after__intro" role="status">{t('after.stopped')}</p>}
    {!can(view, 'talk_after_summary') && !waiting && <UnsentText text={text} />}
  </section>
}

/** The student's own conversation and summaries as a Markdown file (only theirs: the backend checks). */
function DownloadButton({ view }: { view: SoloAttemptView }) {
  const { t } = useT('solo')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function download() {
    setBusy(true)
    setFailed(false)
    try {
      // The file is dated by the student's own clock; the server only knows UTC.
      const offset = -new Date().getTimezoneOffset()
      const file = await api(`/solo/attempts/${view.id}/export?utc_offset=${offset}`) as ExportView
      const url = URL.createObjectURL(new Blob([file.markdown], { type: 'text/markdown;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      link.download = file.filename
      document.body.append(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return <>
    <button className="solo-secondary solo-download" type="button" disabled={busy} onClick={() => { void download() }}>
      {t('final.download')}
    </button>
    {failed && <p className="solo-action-error" role="alert">{t('final.downloadFailed')}</p>}
  </>
}

/** What the student said was off (不太對), shown in the review rather than in a scenario's dialogue. */
function Feedback({ view }: { view: SoloAttemptView }) {
  const { t } = useT('solo')
  const said = view.messages.filter(message => message.final_feedback)
  if (said.length === 0) return null
  return <ul className="solo-final__feedback" aria-label={t('final.feedbackLabel')}>
    {said.map(message => <li key={message.id}>{t('final.feedback', { text: message.text })}</li>)}
  </ul>
}

function Quotes({ sources }: { sources: FinalSummary['points'][number]['sources'] }) {
  const { t } = useT('solo')
  if (sources.length === 0) return null
  return <ul className="solo-final__quotes">
    {sources.map(source => <li key={`${source.message_id}:${source.start}`}>{t('final.quote', { quote: source.quote })}</li>)}
  </ul>
}

/** What Socrates wrote about the student's thinking can be looked up; the student's own sentences
 * under it (Quotes) cannot. */
function SummaryBody({ summary }: { summary: FinalSummary }) {
  const { t } = useT('solo')
  return <dl>
    <div><dt>{t('final.points')}</dt><dd><ul>
      {summary.points.map((point, index) => <li key={index}><span {...lookupText}>{point.text}</span><Quotes sources={point.sources} /></li>)}
    </ul></dd></div>
    <div><dt>{t('final.trajectory')}</dt><dd><ol className="solo-final__trajectory">
      {summary.trajectory.map((step, index) => <li key={index}>
        <strong>{t('final.step', { number: index + 1 })}</strong> <span {...lookupText}>{step.position}</span>
        {step.shift_reason && <p {...lookupText}>{t('final.shift', { reason: step.shift_reason })}</p>}
        <Quotes sources={step.sources} />
      </li>)}
    </ol></dd></div>
    <div><dt>{t('final.position')}</dt><dd {...lookupText}>{summary.final_position}</dd></div>
    <div><dt>{t('final.style')}</dt><dd {...lookupText}>{summary.reasoning_style}</dd></div>
    {summary.open_question && <div><dt>{t('final.question')}</dt><dd {...lookupText}>{summary.open_question}</dd></div>}
  </dl>
}
