import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { api } from '../../../../contract/classroomClient'
import type { components } from '../../../../contract/classroomTypes'
import { errorMessage } from '../../../../i18n/errors'
import { LANGUAGE_NAMES, type Locale } from '../../../../i18n/locale'
import { useT } from '../../../../i18n/useT'
import { Button, FormError } from '../../../../ui'
import type { Transcript } from './transcriptModel'
import styles from './translation.module.css'

type Items = NonNullable<Transcript['translations']>
type Result = components['schemas']['TranscriptTranslationView']

// The server takes at most this many batches in one request (solo_activity/translating.py).
const BATCHES_PER_REQUEST = 3

/** What to show under the originals; null where translations are not offered (the analysis page) or are hidden. */
export const TranslationContext = createContext<{ items: Items; locale: string } | null>(null)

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
  if (part !== 'text' && part !== 'current_position' && part !== 'final_position') return null
  return <span className={styles.status}>{t(item.status === 'failed' ? 'transcript.translation.failed' : 'transcript.translation.translating')}</span>
}

type Props = {
  path: string
  state: NonNullable<Transcript['translation']>
  translated: boolean
  hidden: boolean
  onToggle(): void
  /** Read the transcript again: it carries what has been translated so far. */
  reload(): Promise<unknown>
}

/** The teacher's one button: translate what is in another language, batch after batch, only when pressed. */
export function TranslationBar({ path, state, translated, hidden, onToggle, reload }: Props) {
  const { t } = useT('teach')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  // Leaving the page stops asking for more: nothing is translated that nobody waits for.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  if (!state.enabled) return null

  async function translate(force: boolean) {
    setRunning(true)
    setFailure(null)
    setProgress(null)
    try {
      let result: Result = await api(`${path}/translations`, 'POST', { force, retry: true })
      const total = result.remaining_batches + BATCHES_PER_REQUEST
      while (alive.current && result.remaining_batches > 0) {
        const left = result.remaining_batches
        setProgress({ done: total - left, total })
        await reload()
        result = await api(`${path}/translations`, 'POST', { force, retry: false })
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
  const label = running
    ? progress ? t('transcript.translation.progress', progress) : t('transcript.translation.translating')
    : translated || state.failed_count > 0 ? t('transcript.translation.rest') : t('transcript.translation.translate', { language })

  return <div className={styles.bar}>
    {(waiting > 0 || running) && <Button variant="outline" disabled={running || !state.connected} onClick={() => void translate(false)}>{label}</Button>}
    {translated && <Button variant="quiet" aria-pressed={hidden} onClick={onToggle}>{t(hidden ? 'transcript.translation.show' : 'transcript.translation.hide')}</Button>}
    {translated && !running && state.untranslated_count > 0 && <span role="status">{t('transcript.translation.untranslated', { count: state.untranslated_count })}</span>}
    {waiting > 0 && !state.connected && <span>{t('transcript.translation.offline')}</span>}
    {state.connected && !running && <details className={styles.more}>
      <summary aria-label={t('transcript.translation.more')}>⋯</summary>
      <Button variant="outline" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void translate(true) }}>{t('transcript.translation.force')}</Button>
    </details>}
    {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
  </div>
}
