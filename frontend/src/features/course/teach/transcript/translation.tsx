import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError, api } from '../../../../contract/classroomClient'
import type { components } from '../../../../contract/classroomTypes'
import { dropResources } from '../../../../contract/resourceCache'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { Button, FormError, IconButton } from '../../../../ui'
import { scenarioName, type Scenario, type Transcript } from './transcriptModel'
import styles from './translation.module.css'

type Items = NonNullable<Transcript['translations']>
type Result = Pick<components['schemas']['TranscriptTranslationView'], 'remaining_batches'>

// The server takes at most this many batches in one request (solo_activity/translating.py).
const BATCHES_PER_REQUEST = 3

/** What to show in place of the originals; null where there are no translations. */
export const TranslationContext = createContext<{ items: Items; locale: string } | null>(null)

/** The same for a whole class (the analysis page): enrollment id → that student's items. */
export const ClassTranslationContext = createContext<{ students: Record<string, Items>; locale: string } | null>(null)

/** Set while the teacher looks at the originals: the language the student answers in, null where the page does not know it. */
const OriginalsContext = createContext<{ lang: string | null } | null>(null)

/** Inside, with `shown`, texts say which language they were written in. The page gives no translations then. */
export function Originals({ shown, lang = null, children }: { shown: boolean; lang?: string | null; children: ReactNode }) {
  return <OriginalsContext.Provider value={shown ? { lang } : null}>{children}</OriginalsContext.Provider>
}

/** Whether the teacher looks at the originals now. */
export const useShowingOriginals = () => useContext(OriginalsContext) !== null

/** The student read a translation of the teacher's scenario, and the teacher reads another language than it was written in. */
export const readTranslatedScenario = (attempt: Transcript['attempt'], locale: string) =>
  Boolean(attempt?.scenarios.some(scenario => scenario.original_text && scenario.original_lang !== locale))

/** The language a student's page was in when they last wrote. */
export const studentLang = (attempt: Transcript['attempt']) =>
  [...attempt?.messages ?? []].reverse().find(message => message.role === 'student')?.locale ?? null

/**
 * The `lang` of an original on the page (undefined while translations are shown). The letters come before the
 * interface the student used: Chinese typed in the English interface is Chinese.
 */
export function useOriginalLang() {
  const originals = useContext(OriginalsContext)
  return (text: string, writtenIn?: string | null): string | undefined => {
    if (!originals) return undefined
    const hint = writtenIn ?? originals.lang
    if (/\p{Script=Han}/u.test(text)) return hint?.startsWith('zh') ? hint : 'zh'
    return hint && !hint.startsWith('zh') ? hint : undefined
  }
}

/**
 * An activity's or a course's name in a heading: the original while the originals are shown. `original` is
 * null where the name on the page is no translation. The teacher wrote it, so the student's language says nothing.
 */
export function useShownName() {
  const originals = useShowingOriginals()
  return (name: string, original: string | null | undefined): { text: string; lang?: string } => !originals || !original
    ? { text: name }
    : { text: original, lang: /\p{Script=Han}/u.test(original) ? 'zh' : undefined }
}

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
 * a way to tell scenarios apart, not a quote. A student who already read it in that language is shown
 * what they read, as the board is.
 */
export function useScenarioName() {
  const shown = useContext(TranslationContext)
  const originals = useShowingOriginals()
  return (scenario: Pick<Scenario, 'index' | 'text' | 'original_text' | 'text_lang' | 'original_lang'> | undefined): { text: string; lang?: string } => {
    const translated = shown?.items[`text:${scenario?.index}`]?.parts.text
    const read = shown && scenario?.text_lang === shown.locale && scenario.original_lang !== shown.locale ? scenario.text : null
    const own = translated || read
    if (own) return { text: scenarioName(own), lang: shown?.locale }
    const lang = originals ? (scenario?.original_text ? scenario.original_lang : scenario?.text_lang) : null
    return { text: scenarioName(scenario?.original_text ?? scenario?.text ?? ''), ...(lang && { lang }) }
  }
}

/** "Scenario 1 · name"; a name shown as an original says which language it is in. */
export function useScenarioTitle() {
  const { t } = useT('teach')
  const nameOf = useScenarioName()
  const originals = useShowingOriginals()
  return (number: number, scenario: Parameters<typeof nameOf>[0]): ReactNode => {
    const name = nameOf(scenario)
    if (!name.text) return t('transcript.scenarioLabel', { number })
    const title = t('transcript.scenarioNamed', { number, name: name.text })
    if (!originals || !name.lang) return title
    const at = title.lastIndexOf(name.text)
    return <>{title.slice(0, at)}<span lang={name.lang}>{name.text}</span>{title.slice(at + name.text.length)}</>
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
  const langOf = useOriginalLang()
  return <span lang={langOf(said.quote)}>{t('analysis.quote', { text: read(said.quote, quoteKey(said)) })}</span>
}

/**
 * One round of translating. It writes only translations, so only this activity's pages that show them
 * are dropped from memory: the students' transcripts and the class's decision factors.
 */
async function requestTranslations(path: string, body: Record<string, unknown>): Promise<Result> {
  const activity = /^\/solo\/activities\/[^/]+\//.exec(path)?.[0]
  try {
    return await api(`${path}/translations`, 'POST', body, undefined, { keepsCache: true })
  } finally {
    // A round that failed may have written some too.
    if (activity) dropResources(kept => kept.startsWith(activity) && /^(students\/|decision-factors)/.test(kept.slice(activity.length)))
  }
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
  /** The page shows the originals; the page keeps this, so it stays when another student is opened. */
  original: boolean
  onOriginal(original: boolean): void
  /** Read the page again: it carries what has been translated so far. */
  reload(): Promise<unknown>
}

/** What students write while the page is open waits this long after the last round, however often the page is read again. */
export const AGAIN_MS = 180_000
/** Clicking through the students asks nothing for those only passed by. */
export const SETTLE_MS = 500
const HOUR_MS = 3_600_000

// The server counts a teacher's requests by the hour (course_management/translating.py): once it says
// no, no student's page asks by itself again before the next hour, or until the teacher presses.
let limitedUntil = 0
/** Tests only: a new page load. */
export const forgetLimit = () => { limitedUntil = 0 }

function usePageVisible() {
  const [visible, setVisible] = useState(!document.hidden)
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  return visible
}

/**
 * The page in the teacher's language without being asked: what is in another language is translated
 * when the page opens, batch after batch, and again (seldom) when students write more. Never retried
 * by itself: what failed stays as written until the teacher presses the button.
 */
export function TranslationBar(props: Props) {
  // Another student, page or language starts over; the round under way asks for no more.
  return <Bar key={`${props.path}:${props.state.locale}`} {...props} />
}

function Bar({ path, scope, state, translated, pending, original, onOriginal, reload }: Props) {
  const { t } = useT('teach')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [failure, setFailure] = useState<unknown>(null)
  // A round that got nowhere: asking again by itself would only repeat it.
  const [stuck, setStuck] = useState(false)
  const busy = useRef(false)
  const endedAt = useRef<number | null>(null)
  const visible = usePageVisible()
  // Nothing is translated that nobody waits for: not after leaving, nor in a tab in the background.
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const wanted = () => alive.current && !document.hidden

  async function translate({ retry }: { retry: boolean }) {
    if (busy.current) return
    busy.current = true
    setRunning(true)
    setFailure(null)
    setStuck(false)
    setProgress(null)
    const body = scope ? { scope } : {}
    let finished = true
    try {
      let result = await requestTranslations(path, { ...body, retry })
      const total = result.remaining_batches + BATCHES_PER_REQUEST
      // A student can write just then, so one round without fewer batches left is no failure yet.
      let stalls = 0
      while (result.remaining_batches > 0) {
        const left = result.remaining_batches
        setProgress({ done: Math.max(0, total - left), total })
        if (alive.current) await reload()
        if (!wanted()) { finished = false; break }
        result = await requestTranslations(path, { ...body, retry: false })
        stalls = result.remaining_batches >= left ? stalls + 1 : 0
        if (stalls === 2) { setStuck(true); break }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) limitedUntil = (Math.floor(Date.now() / HOUR_MS) + 1) * HOUR_MS
      else setFailure(error)
    } finally {
      if (alive.current) await reload()
      // Interrupted: the rest goes on as soon as the teacher is back.
      endedAt.current = finished ? Date.now() : null
      busy.current = false
      setRunning(false)
    }
  }

  function press() {
    limitedUntil = 0
    void translate({ retry: true })
  }

  const usable = state.enabled && state.connected
  const limited = Date.now() < limitedUntil
  const due = usable && visible && !stuck && failure === null && !limited && state.untranslated_count > 0
    && (endedAt.current === null || Date.now() - endedAt.current >= AGAIN_MS)
  // Every reading of the page brings a new `state`, so new words are noticed without a timer of their own.
  useEffect(() => {
    if (!due || running) return
    const timer = window.setTimeout(() => { void translate({ retry: false }) }, SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [due, running, path])

  const waiting = state.untranslated_count + state.failed_count
  const working = running || due || pending
  const idle = !running && !due && usable
  const over = limited && waiting > 0
  const failed = state.failed_count > 0 || stuck || failure !== null
  const explained = waiting > 0 && !usable
  if (!working && !translated && !original && !explained && !(idle && (over || failed))) return null

  return <div className={styles.bar}>
    {working
      ? <span role="status">{progress && running ? t('transcript.translation.progress', progress) : t('transcript.translation.translating')}</span>
      : (translated || original) && <span>{t(original ? 'common:translation.original' : 'transcript.translation.machine')}</span>}
    {explained && <span>{t(state.enabled ? 'transcript.translation.offline' : 'transcript.translation.off')}</span>}
    {idle && (over || failed) && <>
      {failure !== null ? <FormError role="alert">{errorMessage(t, failure)}</FormError> : <span role="status">{t(over ? 'transcript.translation.limited' : 'transcript.translation.failed')}</span>}
      <Button variant="outline" onClick={press}>{t('transcript.translation.retry')}</Button>
    </>}
    {(translated || original) && <IconButton tone="quiet" className={styles.eye} label={t('common:translation.showOriginal')} aria-pressed={original}
      title={t(original ? 'common:translation.showTranslation' : 'common:translation.showOriginal')} onClick={() => onOriginal(!original)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />{original && <path d="M4 4l16 16" />}
      </svg>
    </IconButton>}
  </div>
}

/** Whether some of these texts are being translated by a request still under way. */
export const anyPending = (items: Record<string, { status: string }>) => Object.values(items).some(item => item.status === 'pending')
/** Whether some of these texts are shown in translation. */
export const anyReady = (items: Record<string, { status: string }>) => Object.values(items).some(item => item.status === 'ready')
