import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { RereadNotice } from '../../../../shared/RereadNotice'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { Button, FormError } from '../../../../ui'
import { classNames } from '../../../../ui/classNames'
import { useLocalizedResource } from '../../../../shared/useLocalizedResource'
import { TranscriptChat, type ChatHandle } from '../transcript/TranscriptChat'
import { MarkTags } from '../transcript/MarkTags'
import { Written } from '../transcript/TranscriptCards'
import { type Attempt, type Transcript } from '../transcript/transcriptModel'
import { anyPending, anyReady, Originals, readTranslatedScenario, studentLang, TranslationBar, TranslationContext, useReading, useScenarioName, viewpointKeys } from '../transcript/translation'
import { EngagementPanel } from './EngagementPanel'
import { nodeKind, stepsByScenario } from './journey'
import { JumpLink, Quote } from './Quote'
import { ringLayout, ringSpots, type RingLayout } from './ringLayout'
import { markedMessages, type FactorScenario, type FactorSource, type Focus, type ProgressStudent } from './types'
import styles from './analysis.module.css'

const REFRESH_MS = 10_000
const TABS = ['result', 'journey', 'factors', 'dialogue', 'engagement'] as const
export type StudentTab = typeof TABS[number]

/** 個別學生：思考結果、思考脈絡、決策因素、對話歷程、思考投入。hasStances 是 false 時沒有決策因素。 */
export function StudentAnalysisView({ activityId, student, name, scenarios, factorName, hasStances, tab: asked, onTab, labels, reloadLabels, original, onOriginal }: {
  activityId: string; student: ProgressStudent; name: string; scenarios: FactorScenario[]; factorName(factorId: string): string; hasStances: boolean
  tab: string | null; onTab(tab: StudentTab): void
  /** 立場與理由的名字在全班那一份資料裡，翻完要一起重讀。 */
  labels: { translated: boolean; pending: boolean }; reloadLabels(): Promise<unknown>
  /** 看原文：整頁一個選擇，換學生也維持。 */
  original: boolean; onOriginal(original: boolean): void
}) {
  const { t } = useT('teach')
  const started = student.overall !== 'not_started'
  const path = `/solo/activities/${activityId}/students/${student.enrollment_id}/attempt`
  const transcript = useLocalizedResource<Transcript>(started ? `${path}?scope=analysis` : null, { keep: true })
  const [focus, setFocus] = useState<Focus | null>(null)
  const chat = useRef<ChatHandle>(null)
  const tabs = TABS.filter(key => hasStances || key !== 'factors')
  const tab = tabs.find(key => key === asked) ?? 'result'
  const attempt = transcript.data?.attempt ?? null
  const mine = hasStances ? scenarios : []
  const state = transcript.data?.translation
  const items = transcript.data?.translations ?? {}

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

    {transcript.stale && <RereadNotice error={transcript.error} retry={transcript.reload} />}

    {attempt && state && <TranslationBar path={path} scope="analysis" state={state} translated={labels.translated || anyReady(items) || (tab === 'dialogue' && readTranslatedScenario(attempt, state.locale))} pending={labels.pending || anyPending(items)} original={original} onOriginal={onOriginal}
      reload={() => Promise.all([transcript.reload(), reloadLabels()])} />}

    <Originals shown={original} lang={studentLang(attempt)}><TranslationContext.Provider value={state && !original ? { items, locale: state.locale } : null}><div role="tabpanel" aria-label={t(`analysis.student.tabs.${tab}`)}>
      {!started ? <p className={styles.empty}>{t('analysis.student.notStarted')}</p>
        : !attempt ? (transcript.error ? <FormError role="alert">{errorMessage(t, transcript.error)}</FormError> : <div aria-busy="true" />)
        : tab === 'result' ? <ResultTab factorName={factorName} attempt={attempt} scenarios={mine} onQuote={show} />
        : tab === 'journey' ? <JourneyTab attempt={attempt} onQuote={show} />
        : tab === 'factors' ? <FactorsTab factorName={factorName} attempt={attempt} scenarios={mine} onQuote={show} />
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
    </div></TranslationContext.Provider></Originals>
  </section>
}

/** 思考結果：目前立場與核心理由，下面三張卡是判斷條件、思考轉變、尚未釐清。 */
function ResultTab({ attempt, scenarios, factorName, onQuote }: { factorName(factorId: string): string; attempt: Attempt; scenarios: FactorScenario[]; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const read = useReading()
  const final = attempt.final_summary
  const last = [...attempt.scenarios].reverse().find(scenario => scenario.confirmed_summary) ?? null
  const summary = last?.confirmed_summary ?? null
  if (!final && !summary) return <p className={styles.empty}>{t('analysis.student.result.none')}</p>

  const factors = scenarios.find(item => item.scenario_index === last?.index)?.factors ?? []
  const known = stepsByScenario(attempt) !== null
  const shifts = (final?.trajectory ?? []).map((step, index) => ({ step, index })).filter(({ step }) => step.shift_reason.trim())
  const conditions = summary?.relevant_conditions ?? []
  const keys = viewpointKeys(last?.index ?? 0, attempt.final_status)
  const open = final?.open_question.trim() ? read(final.open_question, 'final', 'open_question') : read(summary?.unresolved_issue.trim() ?? '', keys.unresolved, 'unresolved_issue')
  const shiftReason = (step: { shift_reason: string }, index: number) => read(step.shift_reason, 'final', `trajectory.${index}.shift_reason`)
  return <div className={styles.stack}>
    {!final && <p className={styles.muted}>{t('analysis.student.result.noFinal')}</p>}
    <article className={styles.hero}>
      <h3>{t('analysis.student.result.position')}</h3>
      <p className={styles.heroPosition}><Written text={final ? read(final.final_position, 'final', 'final_position') : read(summary?.current_position ?? '', keys.position, 'current_position')} /></p>
      <h3>{t('analysis.student.result.reason')}</h3>
      {factors.length > 0 && <ul className={styles.heroTags}>{factors.map(factor => <li key={factor.factor_id}>{factorName(factor.factor_id)}</li>)}</ul>}
      <p><Written text={final ? read(final.reasoning_style, 'final', 'reasoning_style') : read(summary?.reason_summary ?? '', keys.reason, 'reason_summary')} /></p>
    </article>
    <div className={styles.cards}>
      <article className={styles.box}>
        <h3>{t('analysis.student.result.conditions')}</h3>
        <p className={styles.muted}>{t('analysis.student.result.conditionsHint')}</p>
        {conditions.length > 0 ? <ul>{conditions.map((condition, index) => <li key={condition}><Written text={read(condition, keys.conditions, `relevant_conditions.${index}`)} /></li>)}</ul> : <p>{t('analysis.student.result.noConditions')}</p>}
      </article>
      <article className={styles.box}>
        <h3>{t('analysis.student.result.shifts')}</h3>
        <p className={styles.muted}>{t('analysis.student.result.shiftsHint')}</p>
        {shifts.length > 0
          ? <ul>{shifts.map(({ step, index }) => <li key={index}>
            {known ? t('analysis.student.result.shiftLine', { number: index + 1, reason: shiftReason(step, index) }) : shiftReason(step, index)}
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
        <p><Written text={read(point.text, 'final', `points.${index}.text`)} /></p>
        {point.sources.map(source => <Quote key={`${source.message_id}-${source.start}`} source={source} onQuote={onQuote} />)}
      </div>)}
    </article>}
  </div>
}

/** 思考脈絡：每個情境一個節點；有轉變理由的那一個展開，帶出換了什麼條件和學生原句。 */
function JourneyTab({ attempt, onQuote }: { attempt: Attempt; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const read = useReading()
  const steps = stepsByScenario(attempt)
  return <ol className={styles.timeline}>
    {attempt.scenarios.map((scenario, index) => {
      const summary = scenario.confirmed_summary
      const turn = nodeKind(attempt, index) === 'turn'
      const quote = summary?.sources[0] ?? steps?.[index].sources[0]
      const first = scenario.first_message_id
      const keys = viewpointKeys(scenario.index, attempt.final_status)
      return <li key={scenario.id} className={classNames(styles.step, turn && styles.stepTurn)}>
        <span className={styles.stepDot} aria-hidden="true">{index + 1}</span>
        <article>
          <p className={styles.stepKind}>{t('analysis.student.scenario', { number: index + 1 })}<span>{t(`analysis.student.journey.kinds.${nodeKind(attempt, index)}`)}</span></p>
          {summary ? <>
            {turn && steps
              ? <p className={styles.change}><span><Written text={read(steps[index - 1].position, 'final', `trajectory.${index - 1}.position`)} /></span><span aria-hidden="true">→</span><strong><Written text={read(steps[index].position, 'final', `trajectory.${index}.position`)} /></strong></p>
              : <h3><Written text={read(summary.current_position, keys.position, 'current_position')} /></h3>}
            <p>{turn && steps ? <Written text={read(steps[index].shift_reason, 'final', `trajectory.${index}.shift_reason`)} /> : <Written text={read(summary.reason_summary, keys.reason, 'reason_summary')} />}</p>
            {turn && scenario.change && <p className={styles.muted}>{t('analysis.student.journey.changed', {
              condition: read(scenario.change.condition, `change:${scenario.index}`, 'condition'), after: read(scenario.change.after, `change:${scenario.index}`, 'after'),
            })}</p>}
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

/** 決策因素：學生的立場在中間，因素圍一圈，點一個看原句。 */
function FactorsTab({ attempt, scenarios, factorName, onQuote }: { factorName(factorId: string): string; attempt: Attempt; scenarios: FactorScenario[]; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const read = useReading()
  const rows = factorRows(scenarios)
  const [picked, setPicked] = useState<string | null>(null)
  const [ringRef, layout] = useRingLayout()
  const nameOf = useScenarioName()
  const [opened, setOpened] = useState<string | null>(null)
  const fullId = useId()
  if (scenarios.length === 0) return <p className={styles.empty}>{t('analysis.student.result.none')}</p>
  if (rows.length === 0) return <p className={styles.empty}>{t(scenarios.some(item => item.evidence_status === 'unclassified') ? 'analysis.student.factors.unclassified' : 'analysis.student.factors.noQuote')}</p>

  const current = rows.find(row => row.id === picked) ?? rows[0]
  const inScenarios = (row: FactorRow) => t('analysis.student.scenario', { number: [...new Set(row.sources.map(source => source.scenario + 1))].join(t('analysis.comma')) })
  // 學生確認過最後總結才用最後立場，否則用最近一個確認過的情境；兩者都是學生的自由文字
  const final = attempt.final_status === 'confirmed' ? attempt.final_summary : null
  const latest = [...attempt.scenarios].reverse().find(item => item.confirmed_summary)
  const stance = final ? read(final.final_position, 'final', 'final_position')
    : latest?.confirmed_summary ? read(latest.confirmed_summary.current_position, viewpointKeys(latest.index, attempt.final_status).position, 'current_position') : ''
  // 最後一次改變立場的情境；更早的理由也連著最後立場，要說明是改變前說的
  const turn = final ? Math.max(...attempt.scenarios.map((_, index) => nodeKind(attempt, index) === 'turn' ? index : 0)) : 0
  const earlier = rows.some(row => row.sources.some(source => source.scenario < turn))
  const ring = rows.length <= RING
  const spots = ring ? ringSpots(rows.length) : []
  // 量到高度前（和測試環境）先照百分比放
  const top = (index: number) => layout ? `${layout.factors[index]}px` : `${spots[index].y}%`
  const percent = (y: number) => y / layout!.height * 100
  return <div className={styles.factors}>
    <div className={styles.factorMap}>
    <div ref={ringRef} className={ring ? styles.ring : styles.ringList} style={ring && layout ? { height: layout.height } : undefined}>
      {ring && <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">{spots.map((spot, index) =>
        <line key={index} x1={50} y1={layout ? percent(layout.center) : 50} x2={spot.x} y2={layout ? percent(layout.factors[index]) : spot.y} />)}</svg>}
      <StanceBlock label={final ? t('analysis.student.factors.finalStance') : t('analysis.student.factors.currentStance', { number: (latest?.index ?? 0) + 1 })} text={stance} count={rows.length}
        top={ring && layout ? layout.center : undefined}
        fullId={fullId} open={opened === stance} onToggle={() => setOpened(opened === stance ? null : stance)} />
      {rows.map((row, index) => <button key={row.id} type="button" aria-pressed={row.id === current.id} className={styles.factor}
        data-above={ring ? spots[index].above : undefined} style={ring ? { left: `${spots[index].x}%`, top: top(index) } : undefined} onClick={() => setPicked(row.id)}>
        <strong>{factorName(row.id)}</strong>
        <span>{inScenarios(row)}</span>
      </button>)}
    </div>
    {earlier && <p className={classNames(styles.muted, styles.earlier)}>{t('analysis.student.factors.earlierReasons', { number: turn + 1 })}</p>}
    {/* 全文放在圖外面，才不會和因素疊在一起 */}
    <p id={fullId} className={styles.stanceFull} hidden={opened !== stance}>{opened === stance && stance}</p>
    </div>
    <article className={styles.box}>
      <h3>{factorName(current.id)}</h3>
      <p className={styles.muted}>{t('analysis.student.factors.quotesTitle')}</p>
      {current.sources.map(source => <div key={`${source.scenario}-${source.message_id}-${source.start}`} className={styles.point}>
        <Quote source={source} onQuote={onQuote} />
        <p className={styles.muted}>{t('analysis.student.factors.from', {
          number: source.scenario + 1, name: nameOf(attempt.scenarios[source.scenario]).text, method: t(`analysis.student.factors.method.${source.method}`),
        })}</p>
      </div>)}
    </article>
  </div>
}

/** 中間框和因素方塊的高度會隨字數、語言、寬度、按鈕改變，所以量了再排；手機版的方塊列和超過一圈的清單不用排。 */
function useRingLayout() {
  const ref = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<RingLayout | null>(null)
  useLayoutEffect(() => {
    const ring = ref.current
    const center = ring?.querySelector<HTMLElement>(':scope > [data-count]')
    if (!ring || !center) return
    const factors = [...ring.querySelectorAll<HTMLElement>(':scope > button')]
    const measure = () => {
      const absolute = getComputedStyle(center).position === 'absolute'
      const next = absolute ? ringLayout(ringSpots(factors.length), center.offsetHeight, factors.map(factor => factor.offsetHeight)) : null
      setLayout(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    for (const element of [ring.parentElement!, center, ...factors]) observer.observe(element)
    return () => observer.disconnect()
  })
  return [ref, layout] as const
}

/** 立場最多三行；放不下時可以展開，全文排在圖的下面，不蓋到因素。 */
function StanceBlock({ label, text, count, top, fullId, open, onToggle }: { label: string; text: string; count: number; top?: number; fullId: string; open: boolean; onToggle(): void }) {
  const { t } = useT('teach')
  const body = useRef<HTMLParagraphElement>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const element = body.current
    if (!element) return
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [text, count])
  return <div className={styles.stance} data-count={count} style={top === undefined ? undefined : { top }}>
    <small>{label}</small>
    <p ref={body}><Written text={text} /></p>
    {(clipped || open) && <Button variant="quiet" className={styles.stanceToggle} aria-expanded={open} aria-controls={fullId} onClick={onToggle}>
      {t(open ? 'analysis.student.factors.hideStance' : 'analysis.student.factors.fullStance')}
    </Button>}
  </div>
}
