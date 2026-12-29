import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { useT } from '../../i18n/useT'
import { lookupText } from './materials/selectedWords'
import type { VoiceSaid } from './voice/useSoloVoice'
import { AFTER_SUMMARY_STATES, can, currentScenario, inReview, REVIEW_STATES, type SoloAttemptView, type SoloScenario } from './soloView'
import { SummaryRows } from './SummaryRows'

type Message = SoloAttemptView['messages'][number]

const FOLLOW_LATEST_THRESHOLD = 96
// Matches the phone breakpoint in solo.css, where the whole conversation scrolls instead of the timeline.
const PHONE_QUERY = '(max-width: 767px)'

export function onPhone() {
  return typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches
}

type Props = {
  view: SoloAttemptView
  pendingStudent?: { text: string; first: boolean } | null
  /** Voice mode: what was said since the last view, shown before the backend stores it (useSoloVoice). */
  pendingVoice?: VoiceSaid
  waiting?: boolean
  retrying?: boolean
  onRetry?: () => void
  /** #282: a summary card follows the timeline. On desktop the card decides where the column scrolls;
   * on a phone only the final one does (useShowTitle), a scenario's keeps the latest in view. */
  cardBelow?: boolean
  /** That card was asked for by the student: the phone stops at its start as well. */
  cardFromStart?: boolean
}

export function SoloTimeline({ view, pendingStudent = null, pendingVoice = [], waiting = false, retrying = false, onRetry, cardBelow = false, cardFromStart = false }: Props) {
  const { t } = useT('solo')
  const timelineRef = useRef<HTMLElement>(null)
  const followLatest = useRef(true)
  // fb015: which earlier scenarios have their whole dialogue opened under the summary card.
  const [openEarlier, setOpenEarlier] = useState<ReadonlySet<number>>(new Set())
  const messages = withoutConfirmingFollowUp(view)
  const scenario = currentScenario(view)
  const contentKey = `${messages.map(message => message.id).join(':')}|${pendingStudent?.text ?? ''}|${pendingVoice.map(item => item.text).join('|')}|${waiting}`
  /** Desktop scrolls the timeline; a phone (A1m) scrolls the whole conversation under the header. */
  function scroller(): HTMLElement | null {
    const timeline = timelineRef.current
    return onPhone() ? timeline?.closest<HTMLElement>('.solo-conversation') ?? timeline : timeline
  }
  const cardBelowRef = useRef({ cardBelow, fromStart: false })
  cardBelowRef.current = { cardBelow, fromStart: cardFromStart || inReview(view) }

  // Instant, not smooth: a smooth scroll is dropped when the layout changes mid-animation.
  function showLatest() {
    // #282: the column stops at the card's title (FinalReview), not at the bottom.
    if (cardBelowRef.current.cardBelow && (cardBelowRef.current.fromStart || !onPhone())) return
    const target = scroller()
    if (target && followLatest.current && typeof target.scrollTo === 'function') {
      target.scrollTo({ top: target.scrollHeight, behavior: 'auto' })
    }
  }

  // cardBelow too: a card can arrive without a new message.
  useEffect(showLatest, [contentKey, cardBelow])

  // The composer below changes height (waiting hint, X2 notice), and fonts load after the
  // first render; either shortens the timeline, so stay on the latest message when it does.
  useEffect(() => {
    const timeline = timelineRef.current
    if (!timeline || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(showLatest)
    observer.observe(timeline)
    return () => observer.disconnect()
  }, [])

  function trackScroll() {
    const target = scroller()
    if (!target) return
    const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight
    followLatest.current = distanceFromBottom <= FOLLOW_LATEST_THRESHOLD
  }

  // On a phone the scroll happens on the conversation, which onScroll below never sees.
  useEffect(() => {
    const conversation = timelineRef.current?.closest<HTMLElement>('.solo-conversation')
    if (!conversation) return
    const onScroll = () => { if (scroller() === conversation) trackScroll() }
    conversation.addEventListener('scroll', onScroll)
    return () => conversation.removeEventListener('scroll', onScroll)
  }, [])

  // A1w／X2: only the message still waiting for a reply carries 已保存 (it reached the server).
  const awaitingReply = view.state === 'awaiting_tutor' || view.state === 'tutor_unavailable'
  const savedId = awaitingReply ? messages.filter(message => message.role === 'student').at(-1)?.id : undefined
  // X2, or a reply that never came (stale wait): retry in the conversation instead of thinking.
  // After the confirmed summary (O10) a retry answers the talk below it, so FinalReview offers it there.
  const offerRetry = can(view, 'retry') && !retrying && !AFTER_SUMMARY_STATES.includes(view.state)
  // Voice mode: the student's first line in a scenario with no stored answer yet is its first answer.
  const replyBegun = pendingVoice.some(item => item.role === 'tutor')
  const firstVoiceAnswer = messages.some(message => message.role === 'student') ? -1 : pendingVoice.findIndex(item => item.role === 'student')
  /** One scenario's messages, in order; the student's first one is labelled as the first answer. */
  function messageList(list: Message[]) {
    let studentIndex = 0
    return list.map(message => {
      if (message.role === 'student') studentIndex += 1
      if (message.role === 'tutor') return <article key={message.id} className="solo-message solo-message--tutor">
        <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
        <div>
          <strong>{t('timeline.socrates')}</strong>
          {message.move === 'hypothetical' && <span className="solo-message__move">{t('timeline.hypothetical')}</span>}
          <p {...lookupText}>{message.text}</p>
        </div>
      </article>
      // Design A1: the student's label sits above the bubble, outside it.
      return <article key={message.id} className="solo-message solo-message--student">
        <strong className="solo-message__label">{studentIndex === 1 ? t('timeline.meFirst') : t('timeline.me')}</strong>
        <div>
          <p>{message.text}</p>
          {message.id === savedId && <small>{t('timeline.saved')}</small>}
        </div>
      </article>
    })
  }
  // Earlier scenarios stay in the same conversation, collapsed to the summary they ended with:
  // the confirmed viewpoint, or for a capped one the summary the student acknowledged (fb004).
  // fb015: their whole dialogue opens from a toggle above the card, and folds again.
  const earlier = view.scenarios.filter(item => item.index < view.scenario_index)
  function toggleEarlier(index: number) {
    setOpenEarlier(current => {
      const next = new Set(current)
      if (next.has(index)) next.delete(index)
      else next.add(index)
      return next
    })
  }
  function earlierPart(item: SoloScenario) {
    const all = view.messages.filter(message => message.scenario_index === item.index && !message.final_feedback && !message.after_summary)
    // As it read when the scenario closed: the tutor's reply to the confirming turn was left out then too.
    const said = all.at(-1)?.role === 'tutor' ? all.slice(0, -1) : all
    const opened = openEarlier.has(item.index)
    const number = item.index + 1
    const partId = `solo-earlier-${item.id}`
    return <Fragment key={`earlier-${item.id}`}>
      {said.length > 0 && <button type="button" className="solo-earlier__toggle" aria-expanded={opened} aria-controls={opened ? partId : undefined}
        onClick={() => toggleEarlier(item.index)}>{t(opened ? 'earlier.hide' : 'earlier.show', { number })}</button>}
      {opened && <section id={partId} className="solo-earlier" aria-label={t('earlier.label', { number })}>
        {item.index > 0
          ? scenarioOpening(item)
          : <article className="solo-scenario">
            <strong>{t('scenarioTitle', { number })}</strong>
            <p {...lookupText}>{item.text}</p>
          </article>}
        {messageList(said)}
      </section>}
      {confirmedCard(item)}
    </Fragment>
  }
  /** A written scenario opens with one ordinary message from Socrates: the opening written for it,
   *  which puts the change as a "what if"; the scenario itself is only on the board (P3, 12/08).
   *  Without one (written before openings existed) the fixed opening says what changed (fb017) and
   *  asks for the first intuition; with nothing recorded on what changed, the scenario is shown
   *  first, as nothing else would tell the student what it is. */
  function scenarioOpening(item: SoloScenario) {
    const tutor = (key: string, body: ReactNode) => <article key={key} className="solo-message solo-message--tutor">
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div><strong>{t('timeline.socrates')}</strong>{body}</div>
    </article>
    if (item.lead) return tutor(`opening-${item.id}`, <p {...lookupText}>{item.lead}</p>)
    return <>
      {!item.change && tutor(`scenario-${item.id}`, <p {...lookupText}>{item.text}</p>)}
      {tutor(`opening-${item.id}`, <>
        {item.change && <p {...lookupText}>{t('next.change', { condition: item.change.condition, before: item.change.before, after: item.change.after })}</p>}
        <p {...lookupText}>{t('next.intuition')}</p>
      </>)}
    </>
  }
  function confirmedCard(item: SoloScenario) {
    const summary = item.confirmed_summary ?? item.capped_summary
    if (!summary) return null
    const confirmed = Boolean(item.confirmed_summary)
    return <article key={`confirmed-${item.id}`} className={`solo-confirmed${confirmed ? '' : ' solo-confirmed--capped'}`}>
      <strong>{confirmed && <span aria-hidden="true">✓ </span>}{t(confirmed ? 'review.confirmedCard' : 'review.cappedCard', { number: item.index + 1 })}</strong>
      <SummaryRows summary={summary} />
    </article>
  }

  return <section ref={timelineRef} className="solo-timeline" aria-label={t('timeline.label')} onScroll={trackScroll}>
    {earlier.map(earlierPart)}
    {scenario && scenario.index > 0
      ? scenarioOpening(scenario)
      : <article className="solo-message solo-message--tutor">
        <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
        <div><strong>{t('timeline.socrates')}</strong><p {...lookupText}>{t('timeline.opening', { name: view.display_name })}</p></div>
      </article>}
    {messageList(messages)}
    {pendingVoice.map((item, index) => item.role === 'tutor'
      ? <article key={`voice-${index}`} className="solo-message solo-message--tutor">
        <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
        <div><strong>{t('timeline.socrates')}</strong><p {...lookupText}>{item.text}</p></div>
      </article>
      : <article key={`voice-${index}`} className="solo-message solo-message--student">
        {/* Labelled as messageList will label it once stored: this scenario's first answer, or not. */}
        <strong className="solo-message__label">{firstVoiceAnswer === index ? t('timeline.meFirst') : t('timeline.me')}</strong>
        <div><p>{item.text}</p></div>
      </article>)}
    {pendingStudent && <article className="solo-message solo-message--student">
      <strong className="solo-message__label">{pendingStudent.first ? t('timeline.meFirst') : t('timeline.me')}</strong>
      <div><p>{pendingStudent.text}</p></div>
    </article>}
    {/* X1: the summary the student called off, then Socrates asks which part (fixed copy). */}
    {view.revising && view.rejected_summary && <>
      <article className="solo-message solo-message--student solo-rejected">
        <div>
          <strong>{t('revise.echoTitle')}</strong>
          <SummaryRows summary={view.rejected_summary} />
        </div>
      </article>
      <article className="solo-message solo-message--tutor">
        <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
        <div><strong>{t('timeline.socrates')}</strong><p {...lookupText}>{t('revise.ask')}</p></div>
      </article>
    </>}
    {/* The confirmed viewpoint closes this scenario's part of the conversation. */}
    {scenario && confirmedCard(scenario)}
    {inReview(view) && <article className="solo-message solo-message--tutor">
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div><strong>{t('timeline.socrates')}</strong><p {...lookupText}>{t('review.closing', { name: view.display_name })}</p></div>
    </article>}
    {/* X2: the failure sits in the conversation, right after the saved message it concerns. */}
    {offerRetry && <div className="solo-unavailable" role="status">
      <div>
        <strong>{view.notice === 'owner_provider_missing' ? t('unavailable.ownerMissing') : t('unavailable.title')}</strong>
        <p>{t('unavailable.saved')}</p>
      </div>
      <button className="solo-primary" type="button" onClick={() => onRetry?.()}>{t('unavailable.retry')}</button>
    </div>}
    {waiting && !offerRetry && replyBegun && <p className="solo-composer__hint" role="status">{t('timeline.finishing')}</p>}
    {waiting && !offerRetry && !replyBegun && <article className="solo-message solo-message--tutor" role="status">
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div><strong>{t('timeline.socrates')}</strong><p>{t('timeline.thinking')}</p></div>
    </article>}
  </section>
}

const SETTLED: ReadonlyArray<SoloAttemptView['state']> = ['confirming', 'between_scenarios', ...REVIEW_STATES]

/** This scenario's messages. Once the backend decides to confirm (and after it, between scenarios and in review),
 * the tutor's reply to that turn is left out: its new question would ask the student two
 * things at once (the designs put the summary right after the student's last message). */
function withoutConfirmingFollowUp(view: SoloAttemptView) {
  // 對最終統整說「不太對」的那句屬於回顧，不是這個情境的對話
  // Talking on after the confirmed summary (O10) is the review's too: FinalReview shows it.
  const messages = view.messages.filter(message => message.scenario_index === view.scenario_index && !message.final_feedback && !message.after_summary)
  const last = messages[messages.length - 1]
  if ((SETTLED.includes(view.state) || view.revising) && last?.role === 'tutor') return messages.slice(0, -1)
  return messages
}

