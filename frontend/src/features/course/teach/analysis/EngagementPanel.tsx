import { useState } from 'react'
import { useT } from '../../../../i18n/useT'
import { classNames } from '../../../../ui/classNames'
import type { Attempt } from '../transcript/transcriptModel'
import { Quote } from './Quote'
import type { Focus, Metric, Metrics } from './types'
import styles from './analysis.module.css'

// 老師閱讀的順序：學生做了什麼、走到多深，最後才是離題與低內容。
const NAMES = ['engagement', 'elaboration', 'initiative', 'reflection', 'depth', 'distraction', 'low_effort'] as const
type Name = typeof NAMES[number]

/** 思考投入：每個指標寫出分子／分母和背後的原句。參考用，不是分數，不排名。 */
export function EngagementPanel({ metrics, attempt, onQuote }: { metrics: Metrics | null; attempt: Attempt; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  return <div className={styles.stack}>
    <aside className={styles.reference}>
      <strong>{t('analysis.engagement.notice')}</strong>
      <p>{t('analysis.engagement.noticeBody')}</p>
    </aside>
    {metrics === null ? <p className={styles.empty}>{t('analysis.engagement.unavailable.no_data')}</p> : <>
      <p className={styles.judged}>
        <span>{t('analysis.engagement.judged', { count: metrics.judged_messages })}</span>
        <span>{t('analysis.engagement.shifts', { count: metrics.position_shifts })}</span>
      </p>
      <div className={styles.metrics}>
        {NAMES.map(name => {
          const metric = metrics[name]
          return metric ? <MetricCard key={name} name={name} metric={metric} attempt={attempt} onQuote={onQuote} /> : null
        })}
      </div>
    </>}
  </div>
}

function MetricCard({ name, metric, attempt, onQuote }: { name: Name; metric: Metric; attempt: Attempt; onQuote(focus: Focus): void }) {
  const { t } = useT('teach')
  const [open, setOpen] = useState(false)
  const reason = metric.unavailable_reason ?? (metric.value === null ? 'no_data' : null)
  const quotes = metric.message_ids.flatMap(id => attempt.messages.find(message => message.id === id) ?? [])
  const caution = name === 'distraction' || name === 'low_effort'

  return <article className={classNames(styles.metric, reason && styles.metricOff, open && styles.metricOpen)} aria-label={t(`analysis.engagement.names.${name}`)}>
    <header>
      <h3>{t(`analysis.engagement.names.${name}`)}</h3>
      {!reason && <strong>{t(name === 'depth' ? 'analysis.engagement.layers' : 'analysis.engagement.ratio', { numerator: metric.numerator, denominator: metric.denominator })}</strong>}
    </header>
    {reason
      ? <p className={styles.metricReason}>{t(`analysis.engagement.unavailable.${reason === 'no_opportunity' && name === 'reflection' ? 'no_opportunity_reflection' : reason}`)}</p>
      : <span className={classNames(styles.meter, caution && styles.meterCaution)} aria-hidden="true"><span style={{ width: `${metric.value}%` }} /></span>}
    <p className={styles.muted}>{t(`analysis.engagement.hints.${name}`)}</p>
    {quotes.length > 0 && <>
      <button type="button" className={styles.link} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? t('analysis.engagement.hideQuotes') : t('analysis.engagement.quotes', { count: quotes.length })}</button>
      {open && <div className={styles.metricQuotes}>{quotes.map(message => <Quote key={message.id} source={{ message_id: message.id, quote: message.text }} onQuote={onQuote} />)}</div>}
    </>}
  </article>
}
