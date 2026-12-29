import { useEffect, useRef } from 'react'
import { useT } from '../../i18n/useT'
import { useShowTitle } from './FinalReview'
import { lookupText } from './materials/selectedWords'
import { can, currentScenario, principleKey, type SoloAttemptView } from './soloView'
import { SummaryRows } from './SummaryRows'
import { CARD_ID } from './useStepFocus'

type Props = {
  view: SoloAttemptView
  pending: boolean
  /** Asked for by the student (整理我的想法): read from its start on a phone as well */
  fromStart?: boolean
  /** 對 (or 好，我知道了) has been pressed and what follows is being written. */
  confirming?: boolean
  onConfirm(): Promise<void>
  /** 再聊聊: back to the dialogue without saying the summary is wrong (talk_more). */
  onTalkMore(): Promise<void>
  onRevise(): Promise<void>
}

export function ViewpointCard({ view, pending, confirming = false, fromStart = false, onConfirm, onTalkMore, onRevise }: Props) {
  const { t } = useT('solo')
  const summary = view.candidate_summary
  const askRef = useShowTitle(`viewpoint|${view.summary_digest ?? ''}`, fromStart)
  const preparing = <Preparing text={t('viewpoint.preparing')} socrates={t('timeline.socrates')} mark={t('timeline.socratesMark')} />
  // Confirmed, and the next scenario is still being written: also what a reloaded page shows.
  if (view.writing_next_scenario) return preparing
  if (!summary) return null

  const key = principleKey(view.principle_hint)
  const principle = key ? t(`viewpoint.principles.${key}`) : null
  // Wording only: the buttons still come from available_actions. A capped scenario is never saved as
  // the student's confirmed view, so the card must not ask them to say it is.
  const capped = currentScenario(view)?.status === 'capped'

  // Design A2: Socrates asks in the conversation, like any other turn; the card under it holds only
  // the summary and is named by that question.
  return <>
    <article ref={askRef} className="solo-message solo-message--tutor solo-viewpoint__ask">
      <span className="solo-message__avatar" aria-hidden="true">{t('timeline.socratesMark')}</span>
      <div>
        <strong>{t('timeline.socrates')}</strong>
        <p {...lookupText} id="solo-viewpoint-title">{t(capped ? 'viewpoint.cappedTitle' : 'viewpoint.title')}</p>
      </div>
    </article>
    <section id={CARD_ID} tabIndex={-1} className="solo-viewpoint" aria-labelledby="solo-viewpoint-title">
      <SummaryRows summary={summary} />
      {principle && <div className="solo-viewpoint__principle">
        <strong>{t('viewpoint.principle', { principle })}</strong>
        {summary.principle_note && <p>{summary.principle_note}</p>}
        <small>{t('viewpoint.principleNote')}</small>
      </div>}
      {/* Pressed: nothing is left to press (Fizzy 12/08); a failed press brings them back. */}
      {/* O12: 繼續 and 再聊聊; 不太對 (the summary is wrong) stays, as a small link under them. */}
      {!confirming && can(view, 'revise_viewpoint') && <p className="solo-viewpoint__wrong">
        <button className="solo-link" type="button" disabled={pending} onClick={() => { void onRevise() }}>
          {t('viewpoint.revise')}
        </button>
      </p>}
      {!confirming && <div className="solo-viewpoint__actions">
        {can(view, 'talk_more') && <button className="solo-secondary" type="button" disabled={pending} onClick={() => { void onTalkMore() }}>
          {t('viewpoint.talkMore')}
        </button>}
        {can(view, 'confirm_viewpoint') && <button className="solo-primary" type="button" disabled={pending || !view.summary_digest} onClick={() => { void onConfirm() }}>
          {t(capped ? 'viewpoint.cappedConfirm' : 'viewpoint.confirm')}
        </button>}
      </div>}
    </section>
    {confirming && preparing}
  </>
}

/** Socrates' note below the card while what follows is written (4–18 s), in the look of his
 *  usual "thinking" message, brought into view where the next message will appear. */
function Preparing({ text, socrates, mark }: { text: string; socrates: string; mark: string }) {
  const note = useRef<HTMLElement>(null)
  useEffect(() => { note.current?.scrollIntoView?.({ block: 'nearest' }) }, [])
  return <article ref={note} className="solo-message solo-message--tutor solo-viewpoint__preparing" role="status">
    <span className="solo-message__avatar" aria-hidden="true">{mark}</span>
    <div><strong>{socrates}</strong><p>{text}</p></div>
  </article>
}
