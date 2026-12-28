import { useT } from '../../../../i18n/useT'
import type { Attempt, FinalSummary, Summary } from './transcriptModel'
import { finalFeedback } from './transcriptModel'
import { useOriginalLang, useReading, useScenarioName } from './translation'

/** Grey words in place of a field the student has not written yet (some models leave it empty). */
export function Written({ text }: { text: string }) {
  const { t } = useT('teach')
  const lang = useOriginalLang()(text)
  return text.trim() ? (lang ? <span lang={lang}>{text}</span> : <>{text}</>) : <span className="tc-blank">{t('transcript.blank')}</span>
}

/** The summary waiting for the student's 對／不太對 (Figma 06, 07); nothing here is confirmed yet. */
export function PendingSummary({ summary, scenarioNumber }: { summary: Summary; scenarioNumber: number }) {
  const { t } = useT('teach')
  const read = useReading()
  return <section className="tc-card" aria-label={t('transcript.summary.title')}>
    <header className="tc-card__head">
      <h3>{t('transcript.summary.title')}</h3>
      <span className="tc-tag tc-tag--warn">{t('transcript.summary.pending')}</span>
    </header>
    <p className="tc-card__caption">{t('transcript.summary.caption', { number: scenarioNumber })}</p>
    <dl className="tc-rows">
      <div><dt>{t('transcript.summary.position')}</dt><dd><span className="tc-chip"><Written text={read(summary.current_position, 'candidate', 'current_position')} /></span></dd></div>
      <div><dt>{t('transcript.summary.reason')}</dt><dd><Written text={read(summary.reason_summary, 'candidate', 'reason_summary')} /></dd></div>
      {/* Same parts, order and list layout as the student's card (QA 07); 未釐清 is the teacher's own, last. */}
      {summary.relevant_conditions.length > 0 && <div><dt>{t('transcript.summary.conditions')}</dt><dd><ul>{summary.relevant_conditions.map((condition, index) => <li key={condition}><Written text={read(condition, 'candidate', `relevant_conditions.${index}`)} /></li>)}</ul></dd></div>}
      {summary.principle_note.trim() !== '' && <div><dt>{t('transcript.summary.principle')}</dt><dd><Written text={read(summary.principle_note, 'candidate', 'principle_note')} /></dd></div>}
      {summary.unresolved_issue.trim() !== '' && <div><dt>{t('transcript.summary.unresolved')}</dt><dd><Written text={read(summary.unresolved_issue, 'candidate', 'unresolved_issue')} /></dd></div>}
    </dl>
  </section>
}

function FinalCard({ summary, confirmed }: { summary: FinalSummary; confirmed: boolean }) {
  const { t } = useT('teach')
  const read = useReading()
  return <section className="tc-card" aria-label={t('transcript.review.finalTitle')}>
    <header className="tc-card__head">
      <h3>{t('transcript.review.finalTitle')}</h3>
      <span className={`tc-tag ${confirmed ? 'tc-tag--ok' : 'tc-tag--warn'}`}>{confirmed ? `✓ ${t('transcript.review.confirmed')}` : t('transcript.review.pending')}</span>
    </header>
    <dl className="tc-stack">
      <div><dt>{t('transcript.review.finalPosition')}</dt><dd><Written text={read(summary.final_position, 'final', 'final_position')} /></dd></div>
      {summary.trajectory.length > 0 && <div><dt>{t('transcript.review.trajectory')}</dt><dd>
        {summary.trajectory.map((step, index) => <p key={index}>
          {t('transcript.review.step', { label: t('transcript.scenarioLabel', { number: index + 1 }), position: read(step.position, 'final', `trajectory.${index}.position`) })}
          {step.shift_reason.trim() !== '' && t('transcript.review.shift', { reason: read(step.shift_reason, 'final', `trajectory.${index}.shift_reason`) })}
        </p>)}
      </dd></div>}
      <div><dt>{t('transcript.review.style')}</dt><dd><Written text={read(summary.reasoning_style, 'final', 'reasoning_style')} /></dd></div>
      {summary.points.length > 0 && <div><dt>{t('transcript.review.points')}</dt><dd>{summary.points.map((point, index) => <p key={index}><Written text={read(point.text, 'final', `points.${index}.text`)} /></p>)}</dd></div>}
      {summary.open_question.trim() !== '' && <div><dt>{t('transcript.review.open')}</dt><dd><Written text={read(summary.open_question, 'final', 'open_question')} /></dd></div>}
    </dl>
  </section>
}

/** After the last scenario: the final summary, or for 未確認結束 only what was confirmed and what the student wrote (Figma 05, 08). */
export function ReviewSection({ attempt }: { attempt: Attempt }) {
  const { t } = useT('teach')
  const nameOf = useScenarioName()
  const read = useReading()
  // Done: completed, or talking on after the confirmed summary (O10); the backend says which.
  const done = attempt.review_status === 'completed'
  const unconfirmed = done && attempt.final_status === 'unconfirmed'
  const confirmed = done && attempt.final_status === 'confirmed'

  if (unconfirmed) {
    const sentences = finalFeedback(attempt)
    return <section className="tc-review" aria-label={t('transcript.review.title')}>
      <h2>{t('transcript.review.unconfirmedTitle')}</h2>
      <div className="tc-grid">
        {attempt.scenarios.filter(scenario => scenario.confirmed_summary).map(scenario => <article key={scenario.id} className="tc-card tc-card--small">
          <h3>{t('transcript.scenarioNamed', { number: scenario.index + 1, name: nameOf(scenario).text })}</h3>
          <span className="tc-tag tc-tag--ok">✓ {t('transcript.review.confirmed')}</span>
          <p className="tc-card__strong"><Written text={read(scenario.confirmed_summary?.current_position ?? '', `summary:${scenario.index}`, 'current_position')} /></p>
          <p><Written text={read(scenario.confirmed_summary?.reason_summary ?? '', `summary:${scenario.index}`, 'reason_summary')} /></p>
        </article>)}
      </div>
      <section className="tc-card" aria-label={t('transcript.review.crossTitle')}>
        <h3>{t('transcript.review.crossTitle')}</h3>
        <p className="tc-card__caption">{t('transcript.review.crossIntro')}</p>
        {sentences.map((sentence, index) => <p key={sentence.id} className="tc-quote">{t('transcript.review.attempt', { number: index + 1, text: read(sentence.text, `message:${sentence.id}`) })}</p>)}
        <div className="tc-note tc-note--warn"><strong>{t('transcript.review.notice')}</strong><p>{t('transcript.review.noticeBody')}</p></div>
      </section>
    </section>
  }

  return <section className="tc-review" aria-label={t('transcript.review.title')}>
    <h2>{t('transcript.review.title')}</h2>
    {attempt.final_summary
      ? <FinalCard summary={attempt.final_summary} confirmed={confirmed} />
      : <p className="tc-card__caption">{t(done ? 'transcript.review.noSummary' : 'transcript.review.inProgress')}</p>}
  </section>
}
