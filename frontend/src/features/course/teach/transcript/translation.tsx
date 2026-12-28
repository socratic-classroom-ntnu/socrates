import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../../../../contract/classroomClient'
import type { components } from '../../../../contract/classroomTypes'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { Button, FormError } from '../../../../ui'
import { scenarioName, type Scenario, type Transcript } from './transcriptModel'
import styles from './translation.module.css'

type Items = NonNullable<Transcript['translations']>
type Result = Pick<components['schemas']['TranscriptTranslationView'], 'remaining_batches'>

// The server takes at most this many batches in one request (solo_activity/translating.py).
const BATCHES_PER_REQUEST = 3

/** What to show in place of the originals; null where there are no translations or the teacher asked for the originals. */
export const TranslationContext = createContext<{ items: Items; locale: string } | null>(null)

/** The same for a whole class (the analysis page): enrollment id → that student's items. */
export const ClassTranslationContext = createContext<{ students: Record<string, Items>; locale: string } | null>(null)

/** Inside, the translations are those of this student's words. */
export function WordsOf({ student, children }: { student: string; children: ReactNode }) {
  const shown = useContext(ClassTranslationContext)
  return <TranslationContext.Provider value={shown && { items: shown.students[student] ?? {}, locale: shown.locale }}>{children}</TranslationContext.Provider>
}

/** A quote's item (solo_activity/analysis_translation.py): its place in the message, or the whole message. */
export const quoteKey = (source: { message_id: string; start?: number; end?: number }) =>
  source.start === undefined || source.end === undefined ? `message:${source.message_id}` : `quote:${source.message_id}:${source.start}:${source.end}`

/**
 * A scenario's short name (its first sentence) in the teacher's language once the scenario is translated:
 * a way to tell scenarios apart, not a quote.
 */
export function useScenarioName() {
  const shown = useContext(TranslationContext)
  return (scenario: Pick<Scenario, 'index' | 'text' | 'original_text'> | undefined): { text: string; lang?: string } => {
    const translated = shown?.items[`text:${scenario?.index}`]?.parts.text
    return translated ? { text: scenarioName(translated), lang: shown?.locale } : { text: scenarioName(scenario?.original_text ?? scenario?.text ?? '') }
  }
}

/**
 * Where each field of a scenario's confirmed viewpoint is translated: one item for the whole card once
 * the final summary was turned down for good (the transcript shows that card), else one per field.
 * The class view has each student's latest one.
 */
export function viewpointKeys(index: number | 'latest', finalStatus: string | null) {
  const whole = finalStatus === 'unconfirmed' ? `summary:${index}` : null
  return {
    position: whole ?? `stance:${index}`, reason: whole ?? `reason:${index}`,
    conditions: whole ?? `conditions:${index}`, unresolved: whole ?? `unresolved:${index}`,
  }
}

/** Reads one part of one text in the teacher's language, or the original where there is no translation of it. */
export function useReading() {
  const shown = useContext(TranslationContext)
  return (original: string, of: string, part = 'text'): string => {
    const item = shown?.items[of]
    return (item?.status === 'ready' && item.parts[part]) || original
  }
}

/** One quote of a student's words, inside WordsOf. Its place always stays the one in the original. */
export function QuotedWords({ said }: { said: { quote: string; message_id: string; start?: number; end?: number } }) {
  const { t } = useT('teach')
  const read = useReading()
  return <>{t('analysis.quote', { text: read(said.quote, quoteKey(said)) })}</>
}

type Props = {
  path: string
  /** The page asking, where the server offers more than one: the analysis shows more texts of a student. */
  scope?: 'analysis'
  state: NonNullable<Transcript['translation']>
  /** Something on the page is a machine translation. */
  translated: boolean
  /** Another request (another tab, or one this page left behind) is still writing some of it. */
  pending: boolean
  hidden: boolean
  onToggle(): void
  /** Read the page again: it carries what has been translated so far. */
  reload(): Promise<unknown>
}

/** What students write while the page is open waits this long after the last round, however often the page is read again. */
export const AGAIN_MS = 60_000

/**
 * The page in the teacher's language without being asked: what is in another language is translated
 * when the page opens, batch after batch, and again (seldom) when students write more. Never retried
 * by itself: what failed stays as written until the teacher presses the button.
 */
export function TranslationBar(props: Props) {
  // Another student, page or language starts over; the round under way asks for no more.
  return <Bar key={`${props.path}:${props.state.locale}`} {...props} />
}

function Bar({ path, scope, state, translated, pending, hidden, onToggle, reload }: Props) {
  const { t } = useT('teach')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  // A round that got nowhere: asking again by itself would only repeat it.
  const [stuck, setStuck] = useState(false)
  const busy = useRef(false)
  const endedAt = useRef<number | null>(null)
  // Leaving the page stops asking for more: nothing is translated that nobody waits for.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  async function translate({ force = false, retry = false } = {}) {
    if (busy.current) return
    busy.current = true
    setRunning(true)
    setFailure(null)
    setStuck(false)
    setProgress(null)
    const body = { force, ...(scope && { scope }) }
    try {
      let result: Result = await api(`${path}/translations`, 'POST', { ...body, retry })
      const total = result.remaining_batches + BATCHES_PER_REQUEST
      while (alive.current && result.remaining_batches > 0) {
        const left = result.remaining_batches
        setProgress({ done: total - left, total })
        await reload()
        if (!alive.current) break
        result = await api(`${path}/translations`, 'POST', { ...body, retry: false })
        if (result.remaining_batches >= left) { setStuck(true); break }
      }
    } catch (error) {
      setFailure(error)
    } finally {
      if (alive.current) await reload()
      endedAt.current = Date.now()
      busy.current = false
      setRunning(false)
    }
  }

  const usable = state.enabled && state.connected
  // Every reading of the page brings a new `state`, so new words are noticed without a timer of their own.
  useEffect(() => {
    if (!usable || hidden || stuck || failure !== null || state.untranslated_count === 0) return
    if (endedAt.current !== null && Date.now() - endedAt.current < AGAIN_MS) return
    void translate()
  }, [state, hidden])

  const waiting = state.untranslated_count + state.failed_count
  // Nothing to say, press or explain.
  if (!running && waiting === 0 && !translated && !usable) return null
  const failed = !running && usable && (state.failed_count > 0 || stuck || failure !== null)

  return <div className={styles.bar}>
    {running || pending
      ? <span role="status">{progress ? t('transcript.translation.progress', progress) : t('transcript.translation.translating')}</span>
      : translated && !hidden && <span className={styles.tag}>{t('transcript.translation.machine')}</span>}
    {translated && <Button variant="quiet" onClick={onToggle}>{t(hidden ? 'transcript.translation.show' : 'transcript.translation.hide')}</Button>}
    {waiting > 0 && !usable && <span>{t(state.enabled ? 'transcript.translation.offline' : 'transcript.translation.off')}</span>}
    {failed && <>
      {failure !== null ? <FormError role="alert">{errorMessage(t, failure)}</FormError> : <span role="status">{t('transcript.translation.failed')}</span>}
      <Button variant="outline" onClick={() => void translate({ retry: true })}>{t('transcript.translation.retry')}</Button>
    </>}
    {usable && !running && <details className={styles.more}>
      <summary aria-label={t('transcript.translation.more')}>⋯</summary>
      <Button variant="outline" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void translate({ force: true, retry: true }) }}>{t('transcript.translation.force')}</Button>
    </details>}
  </div>
}

/** Whether some of these texts are being translated by a request still under way. */
export const anyPending = (items: Record<string, { status: string }>) => Object.values(items).some(item => item.status === 'pending')
/** Whether some of these texts are shown in translation. */
export const anyReady = (items: Record<string, { status: string }>) => Object.values(items).some(item => item.status === 'ready')
