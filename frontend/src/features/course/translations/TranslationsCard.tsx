import { useEffect, useState } from 'react'
import { Dialog } from '../../../components/Dialog'
import { api } from '../../../contract/classroomClient'
import { useResource } from '../../../contract/useResource'
import { errorMessage } from '../../../i18n/errors'
import { LANGUAGE_NAMES, LOCALES } from '../../../i18n/locale'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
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
  /** Translations may have changed: the page reads the names it shows again. */
  onChanged?(): void
}

const POLL_MS = 3000
const LONG_FIELDS = ['scenario', 'intro']

/** 多語版本：what students reading another interface language will see, field by field. */
export function TranslationsCard({ kind, id, version, dirty = false, busy = false, round = 0, onChanged }: Props) {
  const { t } = useT('editor')
  const view = useResource<Translations>(translationsPath(kind, id))
  // Each draft keeps the hash of the original it was typed against: saving it after the original
  // changed is refused by the server, not taken as a correction of the new one.
  const [edits, setEdits] = useState<Record<string, { text: string; hash: string }>>({})
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set())
  const [failure, setFailure] = useState<unknown>(null)
  const [redo, setRedo] = useState<TranslationLocale | null>(null)
  const { data, reload } = view

  useEffect(() => { void reload() }, [version, reload])
  // Someone else's request (publishing, another tab) is still writing: look again until it is done
  const pending = data?.locales.some(entry => entry.fields.some(field => field.status === 'pending')) ?? false
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => void reload(), POLL_MS)
    return () => clearInterval(timer)
  }, [pending, reload])

  async function run(locales: string[], work: () => Promise<unknown>) {
    setFailure(null)
    setWorking(current => new Set([...current, ...locales]))
    try {
      await work()
    } catch (error) {
      setFailure(error)
    } finally {
      await reload()
      onChanged?.()
      setWorking(current => new Set([...current].filter(locale => !locales.includes(locale))))
    }
  }

  useEffect(() => {
    if (round) void run([...LOCALES], () => translateMissing(kind, id))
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
    void run([locale], () => api(`${translationsPath(kind, id)}/${locale}`, 'POST', { force }))
  }
  // A draft of a field a student has since started with can no longer be sent.
  const draftsOf = (entry: TranslationLocale) => entry.fields.filter(field => field.editable && edits[`${entry.locale}.${field.field}`] !== undefined)
  const save = (entry: TranslationLocale) => {
    const fields = draftsOf(entry)
      .map(field => {
        const draft = edits[`${entry.locale}.${field.field}`]
        return { field: field.field, text: draft.text, source_hash: draft.hash }
      })
    void run([entry.locale], async () => {
      await api(`${translationsPath(kind, id)}/${entry.locale}`, 'PUT', { fields })
      clear(entry.locale)
    })
  }
  const missing = data.locales.filter(entry => can(entry, 'generate'))
  const blocked = busy || dirty

  return <section className={styles.card} aria-labelledby="translations-title">
    <header className={styles.head}>
      <h2 id="translations-title">{t('translations.title')}</h2>
      {missing.length > 0 && <Button variant="outline" disabled={blocked || working.size > 0}
        onClick={() => void run(missing.map(entry => entry.locale), () => translateMissing(kind, id))}>{t('translations.generate')}</Button>}
    </header>
    <p className={styles.note}>{t(!data.enabled ? 'translations.off' : !data.connected ? 'translations.offline' : 'translations.intro')}</p>
    {dirty && <p className={styles.note}>{t('translations.dirty')}</p>}
    {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
    {data.locales.length === 0 && <p className={styles.note}>{t('translations.none')}</p>}
    {data.locales.map(entry => {
      const translating = working.has(entry.locale) || entry.fields.some(field => field.status === 'pending')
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
            {!translating && failed && can(entry, 'generate') && <Button variant="outline" disabled={blocked} onClick={() => translate(entry.locale, false)}>{t('translations.retry')}</Button>}
            {!translating && can(entry, 'regenerate') && <Button variant="quiet" disabled={blocked}
              onClick={() => entry.fields.some(field => field.origin === 'teacher') ? setRedo(entry) : translate(entry.locale, true)}>{t('translations.redo')}</Button>}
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
                return next === field.text ? rest : { ...rest, [key]: { text: next, hash: current[key]?.hash ?? field.source_hash } }
              })
            },
          }
          return <div key={field.field} className={styles.field}>
            <div className={styles.fieldHead}>
              <label htmlFor={inputId}>{t(`translations.fields${field.field[0].toUpperCase()}${field.field.slice(1)}`)}</label>
              {!translating && status && <span className={`${styles.status} ${styles[status] ?? ''}`}>{t(`translations.${status}`)}</span>}
            </div>
            {LONG_FIELDS.includes(field.field) ? <textarea {...common} rows={4} /> : <input {...common} />}
            {draft && draft.hash !== field.source_hash && <p className={styles.warn}>
              {t('translations.draftOutdated')} <Button variant="quiet" disabled={busy || translating}
                onClick={() => setEdits(current => ({ ...current, [key]: { text: draft.text, hash: field.source_hash } }))}>{t('translations.draftKeep')}</Button>
            </p>}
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
    {redo && <Dialog title={t('translations.redoTitle')} onClose={() => setRedo(null)} footer={<>
      <Button variant="quiet" onClick={() => setRedo(null)}>{t('translations.cancel')}</Button>
      <Button variant="primary" data-autofocus onClick={() => { translate(redo.locale, true); setRedo(null) }}>{t('translations.redo')}</Button>
    </>}><p className="dialog__text">{t('translations.redoBody')}</p></Dialog>}
  </section>
}
