import { useT } from '../../../../i18n/useT'
import type { Attempt, Stop } from './transcriptModel'
import { buildTrack, stageOf } from './transcriptModel'
import { stageLabel, type T } from './transcriptText'
import { MarkTags } from './MarkTags'
import { Written } from './TranscriptCards'
import { useOriginalLang, useReading, useScenarioName } from './translation'

/**
 * The right column: one stop per scenario the student has reached, then the review once it begins (Figma 03–12).
 * Two marks: the yellow row is where the student is (`current`); the dark bar is the stop the teacher is
 * reading in the chat (`viewing`), which follows a click here and the chat's own scrolling.
 */
export function TranscriptTrack({ attempt, name, viewing, onJump, onJumpMessage }: {
  attempt: Attempt; name: string; viewing: Stop; onJump(stop: Stop): void; onJumpMessage(messageId: string): void
}) {
  const { t } = useT('teach')
  const rows = buildTrack(attempt)
  const nameOf = useScenarioName()
  const read = useReading()
  const done = rows.filter(row => row.status === 'confirmed').length
  const inReview = attempt.review_status !== 'not_started'

  return <aside className="transcript-track" aria-label={t('transcript.trackTitle', { name })}>
    <h2>{t('transcript.trackTitle', { name })}</h2>
    {rows.length > 1 || inReview ? <p className="tt-progress">{t('transcript.trackProgress', { done, total: rows.length })}</p> : null}
    <ol className="tt-list">
      {rows.map(row => {
        const label = stageLabel(t as T, { kind: 'cell', status: row.status, turns: row.turns })
        const viewed = row.index === viewing
        const named = nameOf(attempt.scenarios.find(scenario => scenario.index === row.index))
        return <li key={row.index} className={`tt-row${row.current ? ' tt-row--current' : ''}${viewed ? ' tt-row--viewing' : ''}`} aria-current={row.current ? 'step' : undefined}>
          <button type="button" className="tt-row__button" onClick={() => onJump(row.index)}>
            <span className="tt-row__head">
              <strong>{t('transcript.scenarioLabel', { number: row.index + 1 })}</strong>
              <span className={label.className}>{label.label}</span>
            </span>
            <span className="tt-row__name" lang={named.lang ?? row.nameLang ?? undefined}>{named.text}</span>
            {row.status === 'confirmed' && row.stance !== null && <span className="tt-row__stance"><Written text={read(row.stance, row.stanceKey, 'current_position')} /></span>}
            {row.status === 'confirming' && <>
              {row.cappedConfirming && <span className="tt-row__tag">{t('transcript.track.cappedEnd')}</span>}
              <span className="tt-row__stance">{row.cappedConfirming ? t('transcript.summary.title') : t('transcript.track.awaiting', { name })}</span>
              {row.cappedConfirming
                ? <span className="tt-row__note">{t('transcript.track.cappedWait', { name })}</span>
                : row.stance !== null && <span className="tt-row__note">{t('transcript.track.discussing', { stance: row.stance.trim() === '' ? t('transcript.blank') : read(row.stance, row.stanceKey, 'current_position') })}</span>}
            </>}
            {(row.status === 'in_dialogue' || row.status === 'answering') && <span className="tt-row__note">{t('transcript.track.noStance')}</span>}
            {row.rejections > 0 && <span className="tt-row__warn">{t('transcript.track.rejected', { count: row.rejections })}</span>}
            <span className="sr-only">{t('transcript.track.jump', { number: row.index + 1 })}</span>
            {viewed && <span className="sr-only">{t('transcript.track.viewing')}</span>}
          </button>
          <MarkedSentences attempt={attempt} index={row.index} onJump={onJumpMessage} />
        </li>
      })}
      {inReview && <ReviewRow attempt={attempt} viewed={viewing === 'review'} onJump={() => onJump('review')} />}
    </ol>
  </aside>
}

function ReviewRow({ attempt, viewed, onJump }: { attempt: Attempt; viewed: boolean; onJump(): void }) {
  const { t } = useT('teach')
  const stage = stageOf(attempt)
  const label = stageLabel(t as T, stage)
  const unconfirmed = stage.kind === 'review' && stage.key === 'unconfirmed'
  const completed = stage.kind === 'review' && stage.key === 'completed'
  const line = unconfirmed ? 'reviewUnconfirmed' : completed ? (attempt.final_summary ? 'reviewConfirmed' : 'reviewNone') : 'reviewInProgress'
  return <li className={`tt-row tt-row--current${unconfirmed ? ' tt-row--warn' : ''}${viewed ? ' tt-row--viewing' : ''}`} aria-current="step">
    <button type="button" className="tt-row__button" onClick={onJump}>
      <span className="tt-row__head"><strong>{t('transcript.track.review')}</strong><span className={label.className}>{label.label}</span></span>
      <span className="tt-row__note">{t(`transcript.track.${line}`)}</span>
      <span className="sr-only">{t('transcript.track.jumpReview')}</span>
      {viewed && <span className="sr-only">{t('transcript.track.viewing')}</span>}
    </button>
  </li>
}

/** The sentences of this scenario the tutor marked, each a way back to the chat. */
function MarkedSentences({ attempt, index, onJump }: { attempt: Attempt; index: number; onJump(messageId: string): void }) {
  const { t } = useT('teach')
  const read = useReading()
  const langOf = useOriginalLang()
  const marked = attempt.scenarios.find(scenario => scenario.index === index)?.marked_messages ?? []
  if (marked.length === 0) return null
  return <div className="tt-marked">
    <span className="tt-marked__title">{t('live.marks.trackTitle')}</span>
    <ul>{marked.map(item => <li key={item.message_id}>
      <button type="button" onClick={() => onJump(item.message_id)}>
        <MarkTags marks={item.marks} />
        <span className="tt-marked__text" lang={langOf(attempt.messages.find(message => message.id === item.message_id)?.text ?? '')}>{t('analysis.quote', { text: read(attempt.messages.find(message => message.id === item.message_id)?.text ?? '', `message:${item.message_id}`) })}</span>
        <span className="sr-only">{t('live.marks.jump')}</span>
      </button>
    </li>)}</ul>
  </div>
}
