import { useEffect, useRef } from 'react'
import { useT } from '../../i18n/useT'
import { useShowTitle } from './FinalReview'
import { can, currentScenario, principleKey, type SoloAttemptView } from './soloView'
import { SummaryRows } from './SummaryRows'

type Props = {
  view: SoloAttemptView
  pending: boolean
  /** 對 (or 好，我知道了) has been pressed and what follows is being written. */
  confirming?: boolean
  onConfirm(): Promise<void>
  onRevise(): Promise<void>
}

export function ViewpointCard({ view, pending, confirming = false, onConfirm, onRevise }: Props) {
  const { t } = useT('solo')
  const summary = view.candidate_summary
  const askRef = useShowTitle(`viewpoint|${view.summary_digest ?? ''}`)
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
        <p id="solo-viewpoint-title">{t(capped ? 'viewpoint.cappedTitle' : 'viewpoint.title')}</p>
      </div>
    </article>
    <section className="solo-viewpoint" aria-labelledby="solo-viewpoint-title">
      <SummaryRows summary={summary} />
      {principle && <div className="solo-viewpoint__principle">
        <strong>{t('viewpoint.principle', { principle })}</strong>
        {summary.principle_note && <p>{summary.principle_note}</p>}
        <small>{t('viewpoint.principleNote')}</small>
      </div>}
      {/* Pressed: nothing is left to press (Fizzy 12/08); a failed press brings them back. */}
      {!confirming && <div className="solo-viewpoint__actions">
        {can(view, 'confirm_viewpoint') && <button className="solo-primary" type="button" disabled={pending || !view.summary_digest} onClick={() => { void onConfirm() }}>
          {t(capped ? 'viewpoint.cappedConfirm' : 'viewpoint.confirm')}
        </button>}
        {can(view, 'revise_viewpoint') && <button className="solo-secondary" type="button" disabled={pending} onClick={() => { void onRevise() }}>
          {t('viewpoint.revise')}
        </button>}
      </div>}
    </section>
    {confirming && <Preparing text={t('viewpoint.preparing')} socrates={t('timeline.socrates')} mark={t('timeline.socratesMark')} />}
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
