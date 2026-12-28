import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../../../../contract/classroomClient'
import type { components } from '../../../../contract/classroomTypes'
import { errorMessage } from '../../../../i18n/errors'
import { LANGUAGE_NAMES, type Locale } from '../../../../i18n/locale'
import { useT } from '../../../../i18n/useT'
import { Button, FormError } from '../../../../ui'
import { scenarioName, type Scenario, type Transcript } from './transcriptModel'
import styles from './translation.module.css'

type Items = NonNullable<Transcript['translations']>
type Result = Pick<components['schemas']['TranscriptTranslationView'], 'remaining_batches'>

// The server takes at most this many batches in one request (solo_activity/translating.py).
const BATCHES_PER_REQUEST = 3

/** What to show under the originals; null where there are no translations or they are hidden. */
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
 * a way to tell scenarios apart, not a quote. The board has the whole original with the translation under it.
 */
export function useScenarioName() {
  const shown = useContext(TranslationContext)
  return (scenario: Pick<Scenario, 'index' | 'text' | 'original_text'> | undefined): { text: string; lang?: string } => {
    const translated = shown?.items[`text:${scenario?.index}`]?.parts.text
    return translated ? { text: scenarioName(translated), lang: shown?.locale } : { text: scenarioName(scenario?.original_text ?? scenario?.text ?? '') }
  }
}

/** Items holding one confirmed viewpoint field each: they say themselves that they are waiting or failed. */
const SINGLE = /^(reason|unresolved):/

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

/**
 * The translation of one part of one text, under its original and marked as a machine's. `part` is
 * "text" for a plain text; a summary card has one part per field.
 */
export function Translated({ of, part = 'text' }: { of: string; part?: string }) {
  const { t } = useT('teach')
  const shown = useContext(TranslationContext)
  const item = shown?.items[of]
  if (!shown || !item) return null
  if (item.status === 'ready') {
    const text = item.parts[part]
    return text ? <span className={styles.translated}>
      <span className={styles.tag}>{t('transcript.translation.machine')}</span>
      <span lang={shown.locale}>{text}</span>
    </span> : null
  }
  // A card says once that it is waiting or failed, not under every field.
  if (part !== 'text' && part !== 'current_position' && part !== 'final_position' && !SINGLE.test(of)) return null
  return <span className={styles.status}>{t(item.status === 'failed' ? 'transcript.translation.failed' : 'transcript.translation.translating')}</span>
}

type Props = {
  path: string
  /** The page asking, where the server offers more than one: the analysis shows more texts of a student. */
  scope?: 'analysis'
  state: NonNullable<Transcript['translation']>
  translated: boolean
  hidden: boolean
  onToggle(): void
  /** Read the page again: it carries what has been translated so far. */
  reload(): Promise<unknown>
}

/** The teacher's one button: translate what is in another language, batch after batch, only when pressed. */
export function TranslationBar({ path, scope, state, translated, hidden, onToggle, reload }: Props) {
  const { t } = useT('teach')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  // Leaving the page stops asking for more: nothing is translated that nobody waits for.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  // Stopping lets the batches already sent finish and keeps them; it asks for no more.
  const [stopping, setStopping] = useState(false)
  const stop = useRef(false)

  async function translate(force: boolean) {
    setRunning(true)
    setFailure(null)
    setProgress(null)
    setStopping(false)
    stop.current = false
    const body = { force, ...(scope && { scope }) }
    try {
      let result: Result = await api(`${path}/translations`, 'POST', { ...body, retry: true })
      const total = result.remaining_batches + BATCHES_PER_REQUEST
      while (alive.current && !stop.current && result.remaining_batches > 0) {
        const left = result.remaining_batches
        setProgress({ done: total - left, total })
        await reload()
        if (!alive.current || stop.current) break
        result = await api(`${path}/translations`, 'POST', { ...body, retry: false })
        if (result.remaining_batches >= left) break
      }
    } catch (error) {
      setFailure(error)
    } finally {
      await reload()
      setRunning(false)
    }
  }

  const language = LANGUAGE_NAMES[state.locale as Locale] ?? state.locale
  const waiting = state.untranslated_count + state.failed_count
  // Nothing to press, say or explain.
  if (!running && waiting === 0 && !translated && !(state.enabled && state.connected)) return null
  const label = running
    ? progress ? t('transcript.translation.progress', progress) : t('transcript.translation.translating')
    : translated || state.failed_count > 0 ? t('transcript.translation.rest') : t('transcript.translation.translate', { language })

  return <div className={styles.bar}>
    {(waiting > 0 || running) && <Button variant="outline" disabled={running || !state.enabled || !state.connected} onClick={() => void translate(false)}>{label}</Button>}
    {running && progress && <Button variant="quiet" disabled={stopping} onClick={() => { stop.current = true; setStopping(true) }}>{t(stopping ? 'transcript.translation.stopping' : 'transcript.translation.stop')}</Button>}
    {translated && <Button variant="quiet" onClick={onToggle}>{t(hidden ? 'transcript.translation.show' : 'transcript.translation.hide')}</Button>}
    {translated && !running && state.untranslated_count > 0 && <span role="status">{t('transcript.translation.untranslated', { count: state.untranslated_count })}</span>}
    {waiting > 0 && !(state.enabled && state.connected) && <span>{t(state.enabled ? 'transcript.translation.offline' : 'transcript.translation.off')}</span>}
    {state.enabled && state.connected && !running && <details className={styles.more}>
      <summary aria-label={t('transcript.translation.more')}>⋯</summary>
      <Button variant="outline" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void translate(true) }}>{t('transcript.translation.force')}</Button>
    </details>}
    {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
  </div>
}
