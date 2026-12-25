import { useEffect, useRef, useState } from 'react'
import { useResource } from '../../../../contract/useResource'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { FormError } from '../../../../ui'
import { classNames } from '../../../../ui/classNames'
import { TranscriptChat, type ChatHandle } from '../transcript/TranscriptChat'
import { MarkTags } from '../transcript/MarkTags'
import { Written } from '../transcript/TranscriptCards'
import { scenarioName, type Attempt, type Transcript } from '../transcript/transcriptModel'
import { factorName } from './analysisText'
import { EngagementPanel } from './EngagementPanel'
import { nodeKind, stepsByScenario } from './journey'
import { JumpLink, Quote } from './Quote'
import { markedMessages, type FactorScenario, type FactorSource, type Focus, type ProgressStudent } from './types'
import styles from './analysis.module.css'

const REFRESH_MS = 10_000
const TABS = ['result', 'journey', 'factors', 'dialogue', 'engagement'] as const
export type StudentTab = typeof TABS[number]

/** 個別學生：思考結果、思考脈絡、決策因素、對話歷程、思考投入。hasStances 是 false 時沒有決策因素。 */
export function StudentAnalysisView({ activityId, student, name, scenarios, hasStances, tab: asked, onTab }: {
  activityId: string; student: ProgressStudent; name: string; scenarios: FactorScenario[]; hasStances: boolean
  tab: string | null; onTab(tab: StudentTab): void
}) {
  const { t } = useT('teach')
  const started = student.overall !== 'not_started'
  const transcript = useResource<Transcript>(started ? `/solo/activities/${activityId}/students/${student.enrollment_id}/attempt` : null)
  const [focus, setFocus] = useState<Focus | null>(null)
  const chat = useRef<ChatHandle>(null)
  const tabs = TABS.filter(key => hasStances || key !== 'factors')
  const tab = tabs.find(key => key === asked) ?? 'result'
  const attempt = transcript.data?.attempt ?? null
  const mine = hasStances ? scenarios : []

  useEffect(() => {
    const timer = window.setInterval(() => { void transcript.reload() }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [transcript.reload])

  function openTab(next: StudentTab) {
    setFocus(null)
    onTab(next)
  }
  function show(source: Focus) {
    setFocus(source)
    onTab('dialogue')
  }

  const status = student.final_status === 'confirmed' ? 'analysis.student.finalConfirmed'
    : student.final_status === 'unconfirmed' ? 'analysis.student.finalUnconfirmed'
    : `live.filters.${student.overall === 'done' ? 'done' : started ? 'inProgress' : 'notStarted'}`

  return <section className={styles.card} aria-label={name}>
    <div className={styles.studentBar}>
      <div className={styles.tabs} role="tablist" aria-label={t('analysis.student.tabsLabel')}>
        {tabs.map(key => <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => openTab(key)}>{t(`analysis.student.tabs.${key}`)}</button>)}
      </div>
      <div className={styles.tags}>
        {student.marks.length > 0 && <MarkTags marks={student.marks} />}
        <span className={styles.status}>{t(status)}</span>
      </div>
    </div>

    <div role="tabpanel" aria-label={t(`analysis.student.tabs.${tab}`)}>
      {!started ? <p className={styles.empty}>{t('analysis.student.notStarted')}</p>
        : !attempt ? (transcript.error ? <FormError role="alert">{errorMessage(t, transcript.error)}</FormError> : <div aria-busy="true" />)
        : tab === 'result' ? <ResultTab attempt={attempt} scenarios={mine} onQuote={show} />
        : tab === 'journey' ? <JourneyTab attempt={attempt} onQuote={show} />
        : tab === 'factors' ? <FactorsTab attempt={attempt} scenarios={mine} onQuote={show} />
        : tab === 'engagement' ? <EngagementPanel metrics={student.metrics} attempt={attempt} onQuote={show} />
        : <div className={styles.dialogue}>
          <div className={styles.chat}><TranscriptChat ref={chat} attempt={attempt} studentName={name} footer="" marked={markedMessages(attempt)} focus={focus} startAtTop /></div>
          <nav className={styles.stops} aria-label={t('analysis.student.stops')}>
            <h3>{t('analysis.student.stops')}</h3>
            <ol>{attempt.scenarios.map((scenario, index) => <li key={scenario.id}>
              <button type="button" onClick={() => chat.current?.jumpTo(scenario.index)}>
                <strong>{t('analysis.student.scenario', { number: index + 1 })}</strong>
                <span className={styles.muted}>{t(`analysis.student.journey.kinds.${nodeKind(attempt, index)}`)}</span>
              </button>
            </li>)}</ol>
          </nav>
        </div>}
    </div>
  </section>
}

/** 思考結果：目前立場與核心理由，下面三張卡是判斷條件、思考轉變、尚未釐清。 */
function ResultTab({ attempt, scenarios, onQuote }: { attempt: Attempt; scenarios: FactorScenario[]; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const final = attempt.final_summary
  const last = [...attempt.scenarios].reverse().find(scenario => scenario.confirmed_summary) ?? null
  const summary = last?.confirmed_summary ?? null
  if (!final && !summary) return <p className={styles.empty}>{t('analysis.student.result.none')}</p>

  const factors = scenarios.find(item => item.scenario_index === last?.index)?.factors ?? []
  const known = stepsByScenario(attempt) !== null
  const shifts = (final?.trajectory ?? []).map((step, index) => ({ step, index })).filter(({ step }) => step.shift_reason.trim())
  const open = final?.open_question.trim() || summary?.unresolved_issue.trim() || ''
  const conditions = summary?.relevant_conditions ?? []
  return <div className={styles.stack}>
    {!final && <p className={styles.muted}>{t('analysis.student.result.noFinal')}</p>}
    <article className={styles.hero}>
      <h3>{t('analysis.student.result.position')}</h3>
      <p className={styles.heroPosition}><Written text={final?.final_position ?? summary?.current_position ?? ''} /></p>
      <h3>{t('analysis.student.result.reason')}</h3>
      {factors.length > 0 && <ul className={styles.heroTags}>{factors.map(factor => <li key={factor.factor_id}>{factorName(t, factor.factor_id)}</li>)}</ul>}
      <p><Written text={final?.reasoning_style ?? summary?.reason_summary ?? ''} /></p>
    </article>
    <div className={styles.cards}>
      <article className={styles.box}>
        <h3>{t('analysis.student.result.conditions')}</h3>
        <p className={styles.muted}>{t('analysis.student.result.conditionsHint')}</p>
        {conditions.length > 0 ? <ul>{conditions.map(condition => <li key={condition}>{condition}</li>)}</ul> : <p>{t('analysis.student.result.noConditions')}</p>}
      </article>
      <article className={styles.box}>
        <h3>{t('analysis.student.result.shifts')}</h3>
        <p className={styles.muted}>{t('analysis.student.result.shiftsHint')}</p>
        {shifts.length > 0
          ? <ul>{shifts.map(({ step, index }) => <li key={index}>
            {known ? t('analysis.student.result.shiftLine', { number: index + 1, reason: step.shift_reason }) : step.shift_reason}
            <JumpLink source={step.sources[0]} label={t('analysis.student.jump')} onQuote={onQuote} />
          </li>)}</ul>
          : <p>{t(final ? 'analysis.student.result.noShifts' : 'analysis.student.result.shiftsLater')}</p>}
      </article>
      <article className={styles.box}>
        <h3>{t('analysis.student.result.open')}</h3>
        <p className={styles.muted}>{t('analysis.student.result.openHint')}</p>
        <p>{open || t('analysis.student.result.noOpen')}</p>
      </article>
    </div>
    {final && final.points.length > 0 && <article className={styles.box}>
      <h3>{t('analysis.student.result.points')}</h3>
      {final.points.map((point, index) => <div key={index} className={styles.point}>
        <p>{point.text}</p>
        {point.sources.map(source => <Quote key={`${source.message_id}-${source.start}`} source={source} onQuote={onQuote} />)}
      </div>)}
    </article>}
  </div>
}

/** 思考脈絡：每個情境一個節點；有轉變理由的那一個展開，帶出換了什麼條件和學生原句。 */
function JourneyTab({ attempt, onQuote }: { attempt: Attempt; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const steps = stepsByScenario(attempt)
  return <ol className={styles.timeline}>
    {attempt.scenarios.map((scenario, index) => {
      const summary = scenario.confirmed_summary
      const turn = nodeKind(attempt, index) === 'turn'
      const quote = summary?.sources[0] ?? steps?.[index].sources[0]
      const first = scenario.first_message_id
      return <li key={scenario.id} className={classNames(styles.step, turn && styles.stepTurn)}>
        <span className={styles.stepDot} aria-hidden="true">{index + 1}</span>
        <article>
          <p className={styles.stepKind}>{t('analysis.student.scenario', { number: index + 1 })}<span>{t(`analysis.student.journey.kinds.${nodeKind(attempt, index)}`)}</span></p>
          {summary ? <>
            {turn && steps
              ? <p className={styles.change}><span>{steps[index - 1].position}</span><span aria-hidden="true">→</span><strong>{steps[index].position}</strong></p>
              : <h3><Written text={summary.current_position} /></h3>}
            <p>{turn && steps ? steps[index].shift_reason : <Written text={summary.reason_summary} />}</p>
            {turn && scenario.change && <p className={styles.muted}>{t('analysis.student.journey.changed', { condition: scenario.change.condition, after: scenario.change.after })}</p>}
            {quote && turn && <Quote source={quote} onQuote={onQuote} />}
            {!turn && <JumpLink source={quote ?? (first ? { message_id: first } : undefined)} label={t('analysis.student.jump')} onQuote={onQuote} />}
          </> : <>
            <p className={styles.muted}>{t('analysis.student.journey.notConfirmed')}</p>
            <JumpLink source={first ? { message_id: first } : undefined} label={t('analysis.student.jump')} onQuote={onQuote} />
          </>}
        </article>
      </li>
    })}
  </ol>
}

type FactorRow = { id: string; sources: (FactorSource & { scenario: number })[] }

/** 每個因素和它的原句；出現在哪幾個情境直接照資料列出，不判斷是否穩定或改變。 */
function factorRows(scenarios: FactorScenario[]): FactorRow[] {
  const rows = new Map<string, FactorRow>()
  for (const scenario of scenarios) for (const factor of scenario.factors) {
    const row = rows.get(factor.factor_id) ?? { id: factor.factor_id, sources: [] }
    row.sources.push(...factor.sources.map(source => ({ ...source, scenario: scenario.scenario_index })))
    rows.set(factor.factor_id, row)
  }
  return [...rows.values()]
}

// 圍成一圈放得下的因素數；更多就改成一排排的方塊
const RING = 6

/** 決策因素：立場在中間，因素圍一圈，點一個看原句。 */
function FactorsTab({ attempt, scenarios, onQuote }: { attempt: Attempt; scenarios: FactorScenario[]; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const rows = factorRows(scenarios)
  const [picked, setPicked] = useState<string | null>(null)
  if (scenarios.length === 0) return <p className={styles.empty}>{t('analysis.student.result.none')}</p>
  if (rows.length === 0) return <p className={styles.empty}>{t(scenarios.some(item => item.evidence_status === 'unclassified') ? 'analysis.student.factors.unclassified' : 'analysis.student.factors.noQuote')}</p>

  const current = rows.find(row => row.id === picked) ?? rows[0]
  const inScenarios = (row: FactorRow) => t('analysis.student.scenario', { number: [...new Set(row.sources.map(source => source.scenario + 1))].join(t('analysis.comma')) })
  const center = scenarios.find(item => item.scenario_index === 0)?.stance_label ?? t('analysis.arguments.unplaced')
  const ring = rows.length <= RING
  const spots = rows.map((_, index) => {
    const angle = -Math.PI / 2 + ((index + (rows.length % 2 === 0 ? 0.5 : 0)) / rows.length) * Math.PI * 2
    return { left: 50 + Math.cos(angle) * 35, top: 50 + Math.sin(angle) * 37 }
  })
  return <div className={styles.factors}>
    <div className={ring ? styles.ring : styles.ringList}>
      {ring && <>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{spots.map((spot, index) => <line key={index} x1={50} y1={50} x2={spot.left} y2={spot.top} />)}</svg>
        <span className={styles.ringCenter}>{center}</span>
      </>}
      {rows.map((row, index) => <button key={row.id} type="button" aria-pressed={row.id === current.id} className={styles.factor}
        style={ring ? { left: `${spots[index].left}%`, top: `${spots[index].top}%` } : undefined} onClick={() => setPicked(row.id)}>
        <strong>{factorName(t, row.id)}</strong>
        <span>{inScenarios(row)}</span>
      </button>)}
    </div>
    <article className={styles.box}>
      <h3>{factorName(t, current.id)}</h3>
      <p className={styles.muted}>{t('analysis.student.factors.quotesTitle')}</p>
      {current.sources.map(source => <div key={`${source.scenario}-${source.message_id}-${source.start}`} className={styles.point}>
        <Quote source={source} onQuote={onQuote} />
        <p className={styles.muted}>{t('analysis.student.factors.from', {
          number: source.scenario + 1, name: scenarioName(attempt.scenarios[source.scenario]?.text ?? ''), method: t(`analysis.student.factors.method.${source.method}`),
        })}</p>
      </div>)}
    </article>
  </div>
}
