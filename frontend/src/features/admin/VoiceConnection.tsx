import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Dialog } from '../../components/Dialog'
import { Menu } from '../../components/Menu'
import { ApiError, deleteVoiceAI, listVoiceAIModels, saveVoiceAI, testVoiceAI, type VoiceAIInput, type VoiceAIModelsInput, type VoiceAIView } from '../../contract/classroomClient'
import { isLiveVoiceModel, voiceChoices } from '../../contract/voiceModels'
import { useT } from '../../i18n/useT'
import { Button, describedBy, Field, FieldError, FieldHint, FormError, iconButtonClass, VoiceChoiceField, VoiceKeyField, VoiceServiceField } from '../../ui'
import styles from './Admin.module.css'
import { adminTime } from './adminTime'
import { keyFieldType, NOT_A_LOGIN } from './keyField'
import { ModelPicker, type ModelList } from './ModelPicker'

type OnError = (failure: unknown) => void
type Adapter = 'gemini' | 'openai'
type FieldName = 'adapter' | 'model' | 'voice' | 'apiKey'

/** 服務名稱是產品名，不翻譯（後台 spec P42）。 */
const SERVICES: Record<Adapter, string> = { gemini: 'Google Gemini Live', openai: 'OpenAI' }
const ADAPTERS = Object.keys(SERVICES) as Adapter[]
const LIST_DELAY_MS = 500

/** 哪個錯誤標在哪一欄（後台 spec P46）；其餘放按鈕上方。 */
const FIELD_OF: Record<string, FieldName> = {
  VOICE_AI_ADAPTER_INVALID: 'adapter',
  VOICE_AI_MODEL_REQUIRED: 'model',
  VOICE_AI_MODEL_INVALID: 'model',
  VOICE_AI_MODEL_NOT_FOUND: 'model',
  VOICE_AI_VOICE_INVALID: 'voice',
  VOICE_AI_VOICE_NOT_FOUND: 'voice',
  VOICE_AI_KEY_REQUIRED: 'apiKey',
  VOICE_AI_KEY_MALFORMED: 'apiKey',
  VOICE_AI_KEY_INVALID: 'apiKey',
  VOICE_AI_QUOTA: 'apiKey',
}
const KNOWN = new Set([...Object.keys(FIELD_OF), 'VOICE_AI_TIMEOUT', 'VOICE_AI_UNREACHABLE', 'VOICE_AI_CHANGED'])

type Form = { adapter: Adapter; model: string; voiceName: string; apiKey: string }
type Result = { state: 'idle' } | { state: 'testing' } | { state: 'ok'; model: string; voice: string } | { state: 'failed'; code: string }

function asAdapter(value: string | null | undefined): Adapter {
  return value === 'openai' ? 'openai' : 'gemini'
}

function codeOf(failure: unknown): string {
  const code = failure instanceof ApiError && typeof failure.detail === 'string' ? failure.detail : ''
  return KNOWN.has(code) ? code : 'generic'
}

/** A blank key stays out of the request: the backend keeps the saved one for the same service. */
function bodyOf(form: Form): VoiceAIInput {
  const body: VoiceAIInput = { adapter: form.adapter, model: form.model.trim(), voice_name: form.voiceName }
  if (form.apiKey.trim()) body.api_key = form.apiKey.trim()
  return body
}

/** 系統 AI 分頁的第二張卡「語音連線」（後台 spec P42–P47）。 */
export function VoiceConnection({ view, stale = false, onSaved, onError }: { view: VoiceAIView; stale?: boolean; onSaved: (view: VoiceAIView) => void; onError: OnError }) {
  const { t, locale } = useT('admin')
  const [editing, setEditing] = useState(false)
  if (editing) {
    return <VoiceForm view={view} onCancel={() => setEditing(false)} onSaved={next => { onSaved(next); setEditing(false) }} onDeleted={next => { onSaved(next); setEditing(false) }} onError={onError} />
  }
  const time = view.updated_at === null ? '' : adminTime(locale, view.updated_at)
  const by = view.updated_by
  return <section className={`${styles.card} ${styles.panel}`} aria-labelledby="voice-ai-title">
    <div className={styles.panelHead}>
      <div>
        <h2 id="voice-ai-title" className={styles.panelTitle}>{t('voiceAI.title')}</h2>
        <p className={styles.panelLead}>{t('voiceAI.lead')}</p>
      </div>
      {view.configured
        ? <Button variant="outline" aria-label={t('voiceAI.editTitle')} disabled={stale} onClick={() => setEditing(true)}>{t('systemAI.replace')}</Button>
        : <Button variant="outline" disabled={stale} onClick={() => setEditing(true)}>{t('voiceAI.setUp')}</Button>}
    </div>
    {view.configured
      ? <>
        <dl className={styles.facts}>
          <div><dt>{t('systemAI.service')}</dt><dd className={styles.factStrong}>{SERVICES[asAdapter(view.adapter)]}</dd></div>
          <div><dt>{t('systemAI.model')}</dt><dd className={styles.mono}>{view.model}</dd></div>
          <div><dt>{t('voiceAI.voice')}</dt><dd>{view.voice_name}</dd></div>
          <div><dt>{t('systemAI.key')}</dt><dd className={styles.mono}>{`•••• •••• ${view.key_last4 ?? ''}`}</dd></div>
        </dl>
        {by && <p className={styles.meta}>{by.kind === 'admin' ? t('systemAI.updatedBy', { name: by.name, time }) : t('systemAI.imported', { time })}</p>}
      </>
      : <p className={styles.warning} role="note">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4" /><path d="M12 17h.01" /></svg>
        {t('voiceAI.notSetUp')}
      </p>}
  </section>
}

function VoiceForm({ view, onCancel, onSaved, onDeleted, onError }: {
  view: VoiceAIView; onCancel: () => void; onSaved: (view: VoiceAIView) => void;
  onDeleted: (view: VoiceAIView) => void; onError: OnError
}) {
  const { t } = useT('admin')
  const setup = !view.configured
  const [form, setForm] = useState<Form>(() => {
    const adapter = asAdapter(view.adapter)
    return { adapter, model: view.model ?? '', voiceName: view.voice_name ?? view.default_voices[adapter] ?? '', apiKey: '' }
  })
  const [result, setResult] = useState<Result>({ state: 'idle' })
  const [saving, setSaving] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // Bumped by every edit and every new test: a reply that is not for the latest one is dropped.
  const latest = useRef(0)
  const service = SERVICES[form.adapter]
  const [list, setList] = useState<ModelList>({ state: 'idle' })
  const [listCode, setListCode] = useState<string | null>(null)
  const listRequest = useRef(0)
  // A blank key keeps the saved one only for the same service (P44).
  const keepsKey = !setup && form.adapter === view.adapter
  const canList = Boolean(form.apiKey.trim() || keepsKey)
  const source: VoiceAIModelsInput = { adapter: form.adapter, ...(form.apiKey.trim() ? { api_key: form.apiKey.trim() } : {}) }
  const sourceKey = JSON.stringify(source)

  useEffect(() => {
    const mine = ++listRequest.current
    setListCode(null)
    if (!canList) { setList({ state: 'idle' }); return }
    setList({ state: 'loading' })
    const timer = setTimeout(() => {
      listVoiceAIModels(JSON.parse(sourceKey) as VoiceAIModelsInput)
        .then(found => { if (mine === listRequest.current) setList({ state: 'ready', models: found.models }) })
        .catch((failure: unknown) => {
          if (mine !== listRequest.current) return
          const code = codeOf(failure)
          setListCode(code)
          setList({ state: 'failed', message: t(`voiceAI.errors.${code}`, { service: SERVICES[form.adapter] }) })
          onError(failure)
        })
    }, form.apiKey.trim() ? LIST_DELAY_MS : 0)
    return () => clearTimeout(timer)
    // Reload only when where the list comes from changes; the rest is read at that moment.
  }, [sourceKey, canList])

  function edit(change: Partial<Form>) {
    latest.current += 1
    setForm(current => ({ ...current, ...change }))
    setResult({ state: 'idle' })
  }

  function chooseService(value: string) {
    const adapter = asAdapter(value)
    if (adapter === form.adapter) return
    // Another service: its own models and voices. No key goes with it, saved or typed: a key
    // pasted for one service is never sent to the other, not even to list models (P44).
    edit({ adapter, model: '', voiceName: view.default_voices[adapter] ?? '', apiKey: '' })
  }

  async function runTest() {
    const mine = ++latest.current
    const body = bodyOf(form)
    setResult({ state: 'testing' })
    try {
      await testVoiceAI(body)
      if (mine === latest.current) setResult({ state: 'ok', model: body.model, voice: body.voice_name })
    } catch (failure) {
      if (mine === latest.current) setResult({ state: 'failed', code: codeOf(failure) })
      onError(failure)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (result.state !== 'ok' || saving) return
    setSaving(true)
    try {
      onSaved(await saveVoiceAI(bodyOf(form)))
    } catch (failure) {
      latest.current += 1
      setResult({ state: 'failed', code: codeOf(failure) })
      onError(failure)
    } finally {
      setSaving(false)
    }
  }

  async function removeKey() {
    if (view.updated_at === null || deleting) return
    setDeleting(true)
    try {
      onDeleted(await deleteVoiceAI(view.updated_at))
      setDeleteOpen(false)
    } catch (failure) {
      onError(failure)
    } finally {
      setDeleting(false)
    }
  }

  const failedCode = result.state === 'failed' ? result.code : listCode && FIELD_OF[listCode] ? listCode : null
  const fieldWithError = failedCode ? FIELD_OF[failedCode] : undefined
  const message = failedCode ? t(`voiceAI.errors.${failedCode}`, { service }) : ''
  const errorOn = (name: FieldName) => (fieldWithError === name ? message : null)
  const keyHint = keepsKey && fieldWithError !== 'apiKey' ? t('systemAI.keyHint', { last4: view.key_last4 ?? '' }) : undefined
  const title = t(setup ? 'voiceAI.setupTitle' : 'voiceAI.editTitle')
  const voices = voiceChoices(view, form.adapter, form.model, form.voiceName).names.map(name => {
    const trait = form.adapter === 'gemini' ? t(`voiceAI.traits.${name}`, { defaultValue: '' }) : ''
    return { value: name, label: trait ? `${name} · ${trait}` : name }
  })

  return <form aria-label={title} autoComplete="off" className={`${styles.card} ${styles.panel}`} onSubmit={event => { void submit(event) }}>
    <div className={styles.panelHead}>
      <div>
        <h2 className={styles.panelTitle}>{title}</h2>
        <p className={styles.panelLead}>{t(setup ? 'systemAI.setupLead' : 'systemAI.editLead')}</p>
      </div>
      {!setup && <Menu
        label={t('voiceAI.actions')}
        trigger={<span aria-hidden="true">⋮</span>}
        align="end"
        triggerClassName={iconButtonClass('quiet')}
        disabled={saving || deleting || result.state === 'testing'}
        items={[{ key: 'delete-key', label: t('systemAI.deleteKey'), danger: true, onSelect: () => setDeleteOpen(true) }]}
      />}
    </div>
    <div className={styles.fieldGrid}>
      <VoiceServiceField id="voice-ai-adapter" label={t('systemAI.service')} value={form.adapter} options={ADAPTERS.map(adapter => ({ value: adapter, label: SERVICES[adapter] }))} error={errorOn('adapter') ? message : undefined} onChange={chooseService} />
      <Field id="voice-ai-model" label={t('systemAI.model')} invalid={Boolean(errorOn('model'))}>
        <ModelPicker
          id="voice-ai-model"
          value={form.model}
          list={list}
          service={service}
          disabled={!canList}
          invalid={Boolean(errorOn('model'))}
          describedBy={describedBy(errorOn('model') && 'voice-ai-model-error', !canList && 'voice-ai-model-hint')}
          onChange={model => edit({ model, voiceName: voiceChoices(view, form.adapter, model, form.voiceName).voiceName })}
        />
        {errorOn('model') && <FieldError id="voice-ai-model-error">{message}</FieldError>}
        {!canList && <FieldHint id="voice-ai-model-hint">{t('systemAI.needKeyForModels')}</FieldHint>}
        {isLiveVoiceModel(form.adapter, form.model) && <FieldHint id="voice-ai-model-live">{t('voiceAI.liveNote')}</FieldHint>}
      </Field>
    </div>
    <VoiceChoiceField id="voice-ai-voice" label={t('voiceAI.voice')} value={form.voiceName} options={voices} error={errorOn('voice') ? message : undefined} onChange={voiceName => edit({ voiceName })} />
    <VoiceKeyField id="voice-ai-apiKey" label={t('systemAI.key')} value={form.apiKey} error={errorOn('apiKey') ? message : undefined} hint={keyHint} placeholder={setup ? t('systemAI.keyPlaceholder') : undefined} className={styles.input} inputProps={{ ...keyFieldType(), spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off', ...NOT_A_LOGIN }} onChange={apiKey => edit({ apiKey })} />
    {result.state === 'ok' && <p className={styles.success} role="status">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>
      {t('voiceAI.tested', { model: result.model, voice: result.voice })}
    </p>}
    {failedCode && !fieldWithError && <FormError role="alert">{message}</FormError>}
    {!failedCode && listCode && !FIELD_OF[listCode] && <FormError role="alert">{t(`voiceAI.errors.${listCode}`, { service })}</FormError>}
    <div className={styles.formActions}>
      <Button variant="outline" loading={result.state === 'testing'} onClick={() => { void runTest() }}>{t(result.state === 'testing' ? 'systemAI.testing' : 'systemAI.test')}</Button>
      <span className={styles.spacer} />
      <Button variant="outline" onClick={onCancel}>{t('systemAI.cancel')}</Button>
      <Button type="submit" variant="primary" disabled={result.state !== 'ok' || saving}>{t('systemAI.save')}</Button>
    </div>
    <p className={styles.hint}>{t('voiceAI.footer')}</p>
    {deleteOpen && <Dialog
      title={t('voiceAI.deleteDialog.title')}
      tone="danger"
      onClose={() => { if (!deleting) setDeleteOpen(false) }}
      closeOnBackdrop={!deleting}
      footer={<>
        <Button variant="quiet" disabled={deleting} data-autofocus onClick={() => setDeleteOpen(false)}>{t('systemAI.cancel')}</Button>
        <Button variant="danger" disabled={deleting} onClick={() => { void removeKey() }}>{t(deleting ? 'systemAI.deleting' : 'systemAI.deleteKey')}</Button>
      </>}
    >
      <p>{t('voiceAI.deleteDialog.body')}</p>
    </Dialog>}
  </form>
}
