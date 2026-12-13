import { useState } from 'react'
import { useT } from '../../../i18n/useT'
import { ChevronLeft, ChevronRight, ExternalIcon } from './icons'
import type { SoloSearch } from './useSoloSearch'
import styles from './Materials.module.css'

type Quote = SoloSearch['quotes'][number]

/** 哲學家怎麼看 (V1-08, V1-08b): quotes from the curated, sourced list, side by side; a card opens
 * the quote's source, a plain reading, how it could bear on the scenario, and an objection. */
export function PhilosopherQuotes({ found }: { found: SoloSearch }) {
  const { t } = useT('materials')
  const [open, setOpen] = useState<string | null>(null)
  const current = found.quotes.find(quote => quote.id === open)
  if (current) return <QuoteDetail quote={current} topic={found.query} onBack={() => setOpen(null)} />
  return <div className={styles.quotes}>
    <h4 className={styles.subhead}>{t('quotes.title')}<span>{t('quotes.hint')}</span></h4>
    {found.quotes.map(quote => <button key={quote.id} type="button" className={styles.quoteCard} onClick={() => setOpen(quote.id)}>
      <span className={styles.sourceMeta}>
        <span className={styles.schoolTag}>{quote.school}</span>
        <strong className={styles.sourceOutlet}>{quote.name}{quote.name_original !== quote.name && <span className={styles.nameOriginal}> {quote.name_original}</span>}</strong>
        <span className={styles.sourceOpen}>{t('quotes.detail')}<ChevronRight /></span>
      </span>
      <span className={styles.quoteText}>{t('quotes.quoted', { quote: quote.quote })}</span>
      <span className={styles.small}>{quote.work} · {quote.year}</span>
    </button>)}
    <p className={styles.small}>{t('quotes.curated')}</p>
  </div>
}

function QuoteDetail({ quote, topic, onBack }: { quote: Quote; topic: string; onBack(): void }) {
  const { t, locale } = useT('materials')
  const chinese = /[\u3400-\u9fff]/.test(quote.original)
  // A Chinese reading of a Western text is the site's own; a classical text is quoted as it is.
  const translated = locale.startsWith('zh') && !chinese
  return <article className={styles.quoteDetail}>
    <button type="button" className={styles.back} onClick={onBack}><ChevronLeft />{t('quotes.back')}</button>
    <p className={styles.small}>{topic ? t('quotes.headingAbout', { topic }) : t('quotes.heading')}</p>
    <header className={styles.quoteHead}>
      <h4>{quote.name}{quote.name_original !== quote.name && <span className={styles.nameOriginal}> {quote.name_original}</span>}</h4>
      <span className={styles.small}>{quote.years}</span>
      <span className={styles.schoolTag}>{quote.school}</span>
    </header>
    <blockquote className={styles.quoteBlock}>
      <p>{t('quotes.quoted', { quote: quote.quote })}</p>
      {quote.original !== quote.quote && <p className={styles.quoteOriginal} lang={/[㐀-鿿]/.test(quote.original) ? 'zh-Hant' : undefined}>{t('quotes.original', { note: quote.original_note })}{quote.original}</p>}
      {translated && <p className={styles.small}>{t('quotes.translatedHere')}</p>}
      <footer className={styles.small}>{t('quotes.source', { work: quote.work, year: quote.year, locator: quote.locator })}</footer>
    </blockquote>
    <section className={styles.quoteSection}>
      <h5>{t('quotes.plain')}</h5>
      <p>{quote.plain}</p>
    </section>
    {quote.application && <section className={styles.quoteSection}>
      <h5>{t('quotes.application')}</h5>
      <p>{quote.application}</p>
    </section>}
    <section className={styles.quoteSection}>
      <h5>{t('quotes.objection')}</h5>
      <p>{quote.objection}</p>
    </section>
    <div className={styles.actions}>
      {quote.source_url && <a className={styles.outlineLink} href={quote.source_url} target="_blank" rel="noopener noreferrer"><ExternalIcon />{t('quotes.openSource')}</a>}
      <a className={styles.outlineLink} href={quote.reading_url} target="_blank" rel="noopener noreferrer"><ExternalIcon />{t('quotes.reading', { title: quote.reading_title })}</a>
    </div>
  </article>
}
