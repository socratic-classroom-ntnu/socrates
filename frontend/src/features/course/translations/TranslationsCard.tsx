import { Fragment, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Dialog } from '../../../components/Dialog'
import { api } from '../../../contract/classroomClient'
import { useResource } from '../../../contract/useResource'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { LANGUAGE_NAMES, LOCALES } from '../../../i18n/locale'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { classNames } from '../../../ui/classNames'
import { ChevronRightIcon } from '../bank/icons'
import styles from './TranslationsCard.module.css'
import { translateMissing, type TranslationKind, type TranslationLocale, type Translations, translationsPath } from './translationApi'

type Props = {
  kind: TranslationKind
  id: string
  /** Changes whenever the originals may have: the card reads again. */
  version: string
  /** The form has unsaved text: translating now would translate the saved one. */
  dirty?: boolean
  /** Something else is writing (publishing): nothing here can be pressed meanwhile. */
  busy?: boolean
  /** Raised by the page after it saved new text: the card asks for the missing languages itself. */
  round?: number
  /** Fields whose original in the form is no longer the saved one. */
  changing?: string[]
  /** Where the page wants the warning about hand-edited translations: beside what is being edited. */
  noticeSlot?: HTMLElement | null
  /** Translations may have changed: the page reads the names it shows again. */
  onChanged?(): void
}

const POLL_MS = 3000
const LONG_FIELDS = ['scenario', 'intro']

type Summary = { key: string; count?: number; tone?: 'failed' | 'unsaved' }

/** A translation being typed: the original it was typed against, and the saved words it changes. */
type Draft = { text: string; hash: string; seen: string }

/** Why the last request did not do all it was asked to. */
type Failure =
  | { error: unknown; languages?: string[] }
  | { notRewritten: string[]; languages: string[] }

const labelKey = (field: string) => `translations.fields${field[0].toUpperCase()}${field.slice(1)}`
const names = (locales: string[]) => locales.map(locale => LANGUAGE_NAMES[locale as TranslationLocale['locale']]).join(' · ')

/** What the closed card says: what needs the teacher (a failure must not hide words not saved yet),
 * else the one thing that tells how far the languages are. */
function summariesOf(data: Translations, isTranslating: (entry: TranslationLocale) => boolean, unsaved: boolean): Summary[] {
  const urgent: Summary[] = []
  const having = (status: string) => data.locales.filter(entry => !isTranslating(entry) && entry.fields.some(field => field.status === status)).length
  // Turned off, students read the original whatever is here: a failure can be neither seen nor retried
  if (data.enabled && having('failed')) urgent.push({ key: 'summaryFailed', count: having('failed'), tone: 'failed' })
  if (unsaved) urgent.push({ key: 'summaryUnsaved', tone: 'unsaved' })
  return urgent.length ? urgent : [progressOf(data, isTranslating, having)]
}

function progressOf(data: Translations, isTranslating: (entry: TranslationLocale) => boolean, having: (status: string) => number): Summary {
  if (data.locales.some(isTranslating)) return { key: 'translating' }
  if (!data.locales.length) return { key: 'summaryNone' }
  if (!data.enabled) return { key: 'summaryOff' }
  const missing = having('missing'), stale = having('stale')
  if ((missing || stale) && !data.connected) return { key: 'summaryOffline' }
  if (missing) return { key: 'summaryMissing', count: missing }
  if (stale) return { key: 'summaryStale', count: stale }
  return { key: 'summaryReady', count: data.locales.length }
}

/** 多語版本：what students reading another interface language will see, field by field. Closed it is
 * one line; it translates, polls and keeps the drafts all the same. */
export function TranslationsCard({ kind, id, version, dirty = false, busy = false, round = 0, changing = [], noticeSlot, onChanged }: Props) {
  const { t } = useT('editor')
  const view = useResource<Translations>(translationsPath(kind, id))
  // Each draft keeps the hash of the original it was typed against and the translation it changes:
  // saving it after either of them changed is refused by the server, not written over the new one.
  const [edits, setEdits] = useState<Record<string, Draft>>({})
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set())
  const [failure, setFailure] = useState<Failure | null>(null)
  // Translating this language again would lose something: asked first
  const [redo, setRedo] = useState<{ entry: TranslationLocale; force: boolean } | null>(null)
  const [open, setOpen] = useState(false)
  const { data, reload } = view

  useEffect(() => { void reload() }, [version, reload])
  // Someone else's request (publishing, another tab) is still writing: look again until it is done
  const pending = data?.locales.some(entry => entry.fields.some(field => field.status === 'pending')) ?? false
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => void reload(), POLL_MS)
    return () => clearInterval(timer)
  }, [pending, reload])

  async function run(locales: string[], work: () => Promise<Failure | void>, onError: (error: unknown) => Failure = error => ({ error })) {
    setFailure(null)
    setWorking(current => new Set([...current, ...locales]))
    try {
      setFailure((await work()) || null)
    } catch (error) {
      setFailure(onError(error))
    } finally {
      await reload()
      onChanged?.()
      setWorking(current => new Set([...current].filter(locale => !locales.includes(locale))))
    }
  }

  async function generate(): Promise<Failure | void> {
    const { refused } = await translateMissing(kind, id)
    if (refused) return { error: refused.error, languages: refused.locales }
  }

  useEffect(() => {
    if (round) void run([...LOCALES], generate)
  }, [round])

  // 讀不到不擋編輯：說一聲、可以再讀一次，不搶表單自己的錯誤提示
  if (!data) return view.error ? <section className={styles.card} aria-labelledby="translations-title">
    <h2 id="translations-title" className={styles.title}>{t('translations.title')}</h2>
    <p className={styles.note}>{errorMessage(t, view.error)} <Button variant="quiet" onClick={() => void reload()}>{t('translations.retry')}</Button></p>
  </section> : null

  const can = (entry: TranslationLocale, action: string) => entry.available_actions.includes(action as TranslationLocale['available_actions'][number])
  const clear = (locale: string) => setEdits(current => Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith(locale + '.'))))
  const translate = (locale: string, force: boolean) => {
    clear(locale)
    void run([locale], async () => {
      const after = await api(`${translationsPath(kind, id)}/${locale}`, 'POST', { force }) as Translations | undefined
      if (after?.not_rewritten?.length) return { notRewritten: after.not_rewritten, languages: [locale] }
    }, error => ({ error, languages: [locale] }))
  }
  // A draft of a field a student has since started with can no longer be sent.
  const draftsOf = (entry: TranslationLocale) => entry.fields.filter(field => field.editable && edits[`${entry.locale}.${field.field}`] !== undefined)
  // What the teacher wrote by hand and translating again would replace; a locked field stays as it is
  const handWritten = (entry: TranslationLocale) => entry.fields.some(field => field.editable && field.origin === 'teacher')
  const askToTranslate = (entry: TranslationLocale, force: boolean) => {
    if (draftsOf(entry).length > 0 || (force && handWritten(entry))) setRedo({ entry, force })
    else translate(entry.locale, force)
  }
  const save = (entry: TranslationLocale) => {
    const fields = draftsOf(entry)
      .map(field => {
        const draft = edits[`${entry.locale}.${field.field}`]
        return { field: field.field, text: draft.text, source_hash: draft.hash, replaces: draft.seen }
      })
    void run([entry.locale], async () => {
      await api(`${translationsPath(kind, id)}/${entry.locale}`, 'PUT', { fields })
      clear(entry.locale)
    })
  }
  const missing = data.locales.filter(entry => can(entry, 'generate'))
  const blocked = busy || dirty
  const isTranslating = (entry: TranslationLocale) => working.has(entry.locale) || entry.fields.some(field => field.status === 'pending')
  const summaries = summariesOf(data, isTranslating, data.locales.some(entry => draftsOf(entry).length > 0))

  // The AI writes a changed original again without asking: say so before a hand-made translation goes
  const handMade = (match: (field: TranslationLocale['fields'][number]) => boolean) => data.enabled && data.connected
    ? names(data.locales.filter(entry => !isTranslating(entry) && entry.fields.some(match)).map(entry => entry.locale))
    : ''
  const onSave = handMade(field => changing.includes(field.field) && field.origin === 'teacher')
  const onTranslate = handMade(field => field.status === 'stale' && field.previous_by_teacher)
  const warning = (onSave || onTranslate) && <p className={classNames(styles.warn, styles.replaces)} role="status">
    {onSave ? t('translations.replaceOnSave', { languages: onSave }) : t('translations.replaceOnTranslate', { languages: onTranslate })}
  </p>

  const failureText = (problem: Failure) => {
    if ('notRewritten' in problem) return t('translations.redoFailed', {
      languages: names(problem.languages), fields: problem.notRewritten.map(field => t(labelKey(field))).join(' · '),
    })
    const reason = errorCode(problem.error) === 'TRANSLATION_CHANGED' ? t('translations.changed') : errorMessage(t, problem.error)
    return problem.languages ? t('translations.requestFailed', { languages: names(problem.languages), reason }) : reason
  }

  return <section className={styles.card} aria-labelledby="translations-title">
    <header className={styles.head}>
      <h2><button type="button" id="translations-title" className={styles.toggle} aria-expanded={open} aria-controls="translations-body"
        aria-describedby="translations-summary" onClick={() => setOpen(current => !current)}>
        <span className={styles.chevron}><ChevronRightIcon /></span>{t('translations.title')}
      </button></h2>
      {/* Open, each language announces its own progress */}
      <span id="translations-summary" className={styles.summaries} role={open ? undefined : 'status'}>
        {summaries.map(({ key, count, tone }) => <Fragment key={key}>
          <span className={classNames(styles.summary, tone && styles[tone])}>
            {tone && <span className={styles.mark} aria-hidden="true">{tone === 'failed' ? '!' : '●'}</span>}
            {key === 'translating' && <span className={styles.spinner} aria-hidden="true" />}
            {t(`translations.${key}`, { count })}
          </span>{' '}
        </Fragment>)}
      </span>
    </header>
    {/* Outside the body: why a request was refused is not hidden by closing the card */}
    {failure !== null && <FormError role="alert">{failureText(failure)}</FormError>}
    {warning && (noticeSlot ? createPortal(warning, noticeSlot) : warning)}
    <div id="translations-body" className={styles.body} hidden={!open}>
      <div className={styles.intro}>
        <p className={styles.note}>{t(!data.enabled ? 'translations.off' : !data.connected ? 'translations.offline' : 'translations.intro')}</p>
        {missing.length > 0 && <Button variant="outline" disabled={blocked || working.size > 0}
          onClick={() => void run(missing.map(entry => entry.locale), generate)}>{t('translations.generate')}</Button>}
      </div>
      {dirty && <p className={styles.note}>{t('translations.dirty')}</p>}
      {data.locales.length === 0 && <p className={styles.note}>{t('translations.none')}</p>}
      {data.locales.map(entry => {
        const translating = isTranslating(entry)
        const failed = entry.fields.some(field => field.status === 'failed')
        const edited = draftsOf(entry)
        const changed = edited.length > 0 && edited.every(field => edits[`${entry.locale}.${field.field}`].text.trim() !== '')
        return <section key={entry.locale} className={styles.locale} aria-label={LANGUAGE_NAMES[entry.locale]} aria-busy={translating || undefined}>
          <div className={styles.localeHead}>
            <h3 lang={entry.locale}>{LANGUAGE_NAMES[entry.locale]}</h3>
            {translating && <span className={styles.progress} role="status">
              <span className={styles.spinner} aria-hidden="true" />{t('translations.translating')}
            </span>}
            <span className={styles.actions}>
              {!translating && failed && can(entry, 'generate') && <Button variant="outline" disabled={blocked} onClick={() => askToTranslate(entry, false)}>{t('translations.retry')}</Button>}
              {!translating && can(entry, 'regenerate') && <Button variant="quiet" disabled={blocked}
                onClick={() => askToTranslate(entry, true)}>{t('translations.redo')}</Button>}
              {edited.length > 0 && <Button variant="primary" disabled={busy || translating || !changed} onClick={() => save(entry)}>{t('translations.save')}</Button>}
            </span>
          </div>
          {entry.fields.filter(field => field.status !== 'same').map(field => {
            const key = `${entry.locale}.${field.field}`
            const inputId = `translation-${key}`
            const draft = field.editable ? edits[key] : undefined
            const value = draft?.text ?? field.text
            const status = field.status === 'ready' ? field.origin : field.status === 'pending' ? null : field.status
            const common = {
              id: inputId, lang: entry.locale, value, maxLength: field.max_length,
              readOnly: !field.editable || translating || busy,
              onChange: (event: { target: { value: string } }) => {
                const next = event.target.value
                setEdits(current => {
                  const rest = { ...current }
                  delete rest[key]
                  return next === field.text ? rest : { ...rest, [key]: { text: next, hash: current[key]?.hash ?? field.source_hash, seen: current[key]?.seen ?? field.text } }
                })
              },
            }
            return <div key={field.field} className={styles.field}>
              <div className={styles.fieldHead}>
                <label htmlFor={inputId}>{t(labelKey(field.field))}</label>
                {!translating && status && <span className={`${styles.status} ${styles[status] ?? ''}`}>{t(`translations.${status}`)}</span>}
              </div>
              {LONG_FIELDS.includes(field.field) ? <textarea {...common} rows={4} /> : <input {...common} />}
              {draft && !draft.text.trim() && <p className={styles.warn}>
                {t('translations.emptyField')} <Button variant="quiet" disabled={busy || translating}
                  onClick={() => setEdits(current => { const rest = { ...current }; delete rest[key]; return rest })}>{t('translations.restore')}</Button>
              </p>}
              {draft && (draft.hash !== field.source_hash || (draft.seen !== field.text && draft.text !== field.text)) && <>
                <p className={styles.warn}>
                  {t(draft.hash !== field.source_hash ? 'translations.draftOutdated' : 'translations.changedElsewhere')} <Button variant="quiet" disabled={busy || translating}
                    onClick={() => setEdits(current => ({ ...current, [key]: { text: draft.text, hash: field.source_hash, seen: field.text } }))}>{t('translations.draftKeep')}</Button>
                </p>
                {draft.hash === field.source_hash && <div className={styles.previous}>
                  <span>{t('translations.savedNow')}</span>
                  <p lang={entry.locale}>{field.text}</p>
                </div>}
              </>}
              {field.over_limit && <p className={styles.warn}>{t('translations.overLimit')}</p>}
              {!field.editable && field.status === 'ready' && <p className={styles.note}>{t('translations.locked')}</p>}
              {field.previous_text && <div className={styles.previous}>
                <span>{t('translations.previous')}</span>
                <p lang={entry.locale}>{field.previous_text}</p>
              </div>}
            </div>
          })}
        </section>
      })}
    </div>
    {redo && <Dialog title={t('translations.redoTitle')} onClose={() => setRedo(null)} footer={<>
      <Button variant="quiet" onClick={() => setRedo(null)}>{t('translations.cancel')}</Button>
      <Button variant="primary" data-autofocus onClick={() => { translate(redo.entry.locale, redo.force); setRedo(null) }}>{t(redo.force ? 'translations.redo' : 'translations.retry')}</Button>
    </>}>
      {redo.force && handWritten(redo.entry) && <p className="dialog__text">{t('translations.redoBody')}</p>}
      {draftsOf(redo.entry).length > 0 && <p className="dialog__text">{t('translations.redoTyped')}</p>}
    </Dialog>}
  </section>
}
