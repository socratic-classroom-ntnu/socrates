import { useEffect, useRef, useState } from 'react'
import { api } from '../../contract/classroomClient'
import type { components } from '../../contract/classroomTypes'
import { useT } from '../../i18n/useT'
import { ButtonLink } from '../../ui'
import { AFTER_SUMMARY_STATES, can, type SoloAction, type SoloAttemptView } from './soloView'
import { onPhone } from './SoloTimeline'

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
 * A phone keeps showing the latest, as before. A scenario's card stops at Socrates' question
 * above it (Fizzy 12/08). */
export function useShowTitle(key: string) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    const card = ref.current
    if (!card || onPhone() || typeof card.scrollIntoView !== 'function') return
    card.scrollIntoView({ block: 'start', behavior: 'auto' })
  }, [key])
  return ref
}

/** The review after the last scenario (O6): the final summary is written, then the student says
 * 繼續 or 再聊聊 (both confirm it, O12), or behind a small link 不太對 with one sentence; a second
 * 不太對 ends it as 未確認. Once confirmed the student may talk on (O10). Every button comes from
 * available_actions; the state only picks which part of the review is on screen. */
export function FinalReview({ view, pending, perform, finished }: Props) {
  const summary = view.final_summary
  // 再聊聊 opens the box to talk on; it stays open across the confirmation it sends.
  const [talking, setTalking] = useState(false)
  if (view.state === 'reflecting' && summary) return <FinalCheck view={view} summary={summary} pending={pending} perform={perform} onTalk={() => setTalking(true)} />
  if (view.state === 'completed' || AFTER_SUMMARY_STATES.includes(view.state)) {
    return <FinalDone view={view} finished={finished} pending={pending} perform={perform} talking={talking} onTalk={() => setTalking(true)} />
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

function FinalCheck({ view, summary, pending, perform, onTalk }: Props & { summary: FinalSummary; onTalk(): void }) {
  const { t } = useT('solo')
  const [revising, setRevising] = useState(false)
  const [text, setText] = useState('')
  const sentence = text.trim()
  const cardRef = useShowTitle(`check|${view.final_digest ?? ''}`)

  async function confirmAndTalk() {
    if (await perform('submit_reflection', { summary_digest: view.final_digest })) onTalk()
  }

  async function sendRevision() {
    if (!sentence) return
    if (await perform('continue_reflection', { text: sentence })) {
      setRevising(false)
      setText('')
    }
  }

  return <section ref={cardRef} className="solo-viewpoint solo-final" aria-labelledby="solo-final-title">
    <header>
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div>
        <h2 id="solo-final-title">{t('final.title')}</h2>
        <p>{t('final.subtitle')}</p>
      </div>
    </header>
    <Feedback view={view} />
    <SummaryBody summary={summary} />
    {revising
      ? <form className="solo-final__revise" onSubmit={event => { event.preventDefault(); void sendRevision() }}>
        <label htmlFor="solo-final-revise">{t('final.reviseLabel')}</label>
        <textarea
          id="solo-final-revise"
          value={text}
          maxLength={4000}
          placeholder={t('final.revisePlaceholder')}
          disabled={pending}
          onChange={event => setText(event.target.value)}
        />
        {view.final_revised && <p className="solo-final__last">{t('final.lastChance')}</p>}
        <div className="solo-viewpoint__actions">
          <button className="solo-secondary" type="button" disabled={pending} onClick={() => setRevising(false)}>{t('final.reviseCancel')}</button>
          <button className="solo-primary" type="submit" disabled={pending || !sentence}>
            {t(view.final_revised ? 'final.reviseEnd' : 'final.reviseSend')}
          </button>
        </div>
      </form>
      : <>
        {/* O12: both confirm the summary; 再聊聊 also opens the box to talk on after it (O10). */}
        {can(view, 'continue_reflection') && <p className="solo-viewpoint__wrong">
          <button className="solo-link" type="button" disabled={pending} onClick={() => setRevising(true)}>
            {t('final.revise')}
          </button>
        </p>}
        <div className="solo-viewpoint__actions">
          {can(view, 'submit_reflection') && <button className="solo-secondary" type="button" disabled={pending || !view.final_digest} onClick={() => { void confirmAndTalk() }}>
            {t('final.talkMore')}
          </button>}
          {can(view, 'submit_reflection') && <button className="solo-primary" type="button" disabled={pending || !view.final_digest} onClick={() => { void perform('submit_reflection', { summary_digest: view.final_digest }) }}>
            {t('final.confirm')}
          </button>}
        </div>
      </>}
  </section>
}

function FinalDone({ view, finished, pending, perform, talking, onTalk }: Props & { talking: boolean; onTalk(): void }) {
  const { t } = useT('solo')
  const summary = view.final_summary
  const cardRef = useShowTitle('done')
  const talk = view.messages.filter(message => message.after_summary)
  // The box shows once the student asked to talk on, or has already: the button is offered only
  // by the backend (talk_after_summary), this only says whether it was pressed yet.
  const open = talking || talk.length > 0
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
    <div className="solo-viewpoint__actions">
      <DownloadButton view={view} />
      {can(view, 'talk_after_summary') && !open && <button className="solo-secondary" type="button" disabled={pending} onClick={onTalk}>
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
  const [text, setText] = useState('')
  const [sent, setSent] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const sentence = text.trim()
  const talk = view.messages.filter(message => message.after_summary)
  // A failed reply, or one that never came (the wait went stale, e.g. the server restarted
  // mid-call): the backend offers retry, so the student sees it instead of thinking forever.
  const offerRetry = can(view, 'retry') && !retrying
  const waiting = (view.state === 'awaiting_after_summary' || sent !== null || retrying) && !offerRetry
  // Only right after 再聊聊 was pressed: a reload must not raise a phone's keyboard by itself.
  useEffect(() => { if (focus) box.current?.focus() }, [focus])

  async function send() {
    if (!sentence) return
    setSent(sentence)
    setText('')
    const done = await perform('talk_after_summary', { text: sentence })
    if (!done) setText(sentence)
    setSent(null)
  }

  async function retry() {
    setRetrying(true)
    try { await perform('retry') } finally { setRetrying(false) }
  }

  return <section className="solo-after" aria-labelledby="solo-after-title">
    <h2 id="solo-after-title">{t('after.title')}</h2>
    <p className="solo-after__intro">{t('after.intro')}</p>
    {talk.map(message => message.role === 'tutor'
      ? <article key={message.id} className="solo-message solo-message--tutor">
        <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
        <div><strong>{t('timeline.socrates')}</strong><p>{message.text}</p></div>
      </article>
      : <article key={message.id} className="solo-message solo-message--student">
        <strong className="solo-message__label">{t('timeline.me')}</strong>
        <div><p>{message.text}</p></div>
      </article>)}
    {sent !== null && <article className="solo-message solo-message--student">
      <strong className="solo-message__label">{t('timeline.me')}</strong>
      <div><p>{sent}</p></div>
    </article>}
    {waiting && <article className="solo-message solo-message--tutor" role="status">
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div><strong>{t('timeline.socrates')}</strong><p>{t('timeline.thinking')}</p></div>
    </article>}
    {(offerRetry || (view.state === 'after_summary_unavailable' && !retrying)) && <div className="solo-unavailable" role="status">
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
        maxLength={4000}
        placeholder={t('after.placeholder')}
        disabled={pending}
        onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send() }
        }}
      />
      <div className="solo-after__actions">
        <button className="solo-primary" type="submit" disabled={pending || !sentence}>{t('after.send')}</button>
      </div>
    </form>}
    {view.state === 'talking_after_summary' && !can(view, 'talk_after_summary') && talk.length > 0 && <p className="solo-after__intro" role="status">{t('after.stopped')}</p>}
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
      const file = await api(`/solo/attempts/${view.id}/export`) as ExportView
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

function SummaryBody({ summary }: { summary: FinalSummary }) {
  const { t } = useT('solo')
  return <dl>
    <div><dt>{t('final.points')}</dt><dd><ul>
      {summary.points.map((point, index) => <li key={index}>{point.text}<Quotes sources={point.sources} /></li>)}
    </ul></dd></div>
    <div><dt>{t('final.trajectory')}</dt><dd><ol className="solo-final__trajectory">
      {summary.trajectory.map((step, index) => <li key={index}>
        <strong>{t('final.step', { number: index + 1 })}</strong> {step.position}
        {step.shift_reason && <p>{t('final.shift', { reason: step.shift_reason })}</p>}
        <Quotes sources={step.sources} />
      </li>)}
    </ol></dd></div>
    <div><dt>{t('final.position')}</dt><dd>{summary.final_position}</dd></div>
    <div><dt>{t('final.style')}</dt><dd>{summary.reasoning_style}</dd></div>
    {summary.open_question && <div><dt>{t('final.question')}</dt><dd>{summary.open_question}</dd></div>}
  </dl>
}
