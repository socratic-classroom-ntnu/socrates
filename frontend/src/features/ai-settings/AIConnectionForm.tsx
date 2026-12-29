import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Dialog } from '../../components/Dialog'
import { Menu } from '../../components/Menu'
import {
  applyAIConnection, deleteAIConnection, listAIConnectionModels, testAIConnection,
  type AIConnectionInput, type AIConnectionModelsInput, type AIConnectionView,
} from '../../contract/classroomClient'
import { useT } from '../../i18n/useT'
import { Button, defaultEffort, describedBy, effortAdjustable, Field, FieldError, FieldHint, iconButtonClass, PasswordInput, Select, type Effort } from '../../ui'
import styles from './AIConnection.module.css'
import { ADAPTERS, COMPATIBLE, FIELD_OF, useFailureText, useServiceName, type FieldName } from './aiConnectionServices'
import { ConnectionAlert } from './ConnectionAlert'
import { ConnectionModelPicker, type ModelList } from './ConnectionModelPicker'

type Form = { adapter: string; model: string; apiKey: string; baseUrl: string; effort: Effort }
type Failure = { code: string; message: string }
/** What the page shows around the form: the top error (A10、A12), the side card, 「測試中」. */
export type FormState = { adapter: string; failure: Failure | null; busy: boolean; dirty: boolean }

/** Password managers' own "leave this field alone" marks: the key is not a login password. */
const NOT_A_LOGIN = { 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true } as const
/** Typing a key waits this long before the list is asked for again. */
const LIST_DELAY_MS = 500

/** A blank key stays out of the request: the backend keeps the saved key. No name: the backend names it after the service. */
function bodyOf(form: Form): AIConnectionInput {
  const body: AIConnectionInput = { adapter: form.adapter, model: form.model.trim(), effort: form.effort }
  if (form.apiKey.trim()) body.api_key = form.apiKey.trim()
  if (form.adapter === COMPATIBLE) body.base_url = form.baseUrl.trim()
  return body
}

function sourceOf(form: Form): AIConnectionModelsInput {
  const body = bodyOf(form)
  return { adapter: body.adapter, ...(body.api_key ? { api_key: body.api_key } : {}), ...(body.base_url !== undefined ? { base_url: body.base_url } : {}) }
}

const sameAddress = (typed: string, saved: string | null) => typed.trim().replace(/\/+$/, '') === (saved ?? '')

/** 更換時從目前的設定開始（比照後台系統 AI）：服務、模型、網址帶入，金鑰不回傳所以留空（Fizzy 12/06）。 */
function formOf(own: AIConnectionView['own']): Form {
  return own
    ? { adapter: own.adapter, model: own.model, apiKey: '', baseUrl: own.adapter === COMPATIBLE ? own.base_url ?? '' : '', effort: own.effort }
    : { adapter: '', model: '', apiKey: '', baseUrl: '', effort: defaultEffort }
}

/**
 * 設定表單（Figma A02、A05、A07、A10–A12、B04）：選服務 → 貼金鑰 → 選模型（不預選）。
 * 已有自己的連線時帶入目前的服務與模型，金鑰留空就沿用，欄位提示顯示末四碼。
 * 沒有「進階設定」：連線名稱一律用服務名稱；自訂相容服務的服務網址直接放在服務下面。
 * 「測試」只測；「套用」由後端先測、成功才存，失敗時原本的連線不變。取代正在用的自己的金鑰前
 * 先確認（B01）；第一次設定或從系統提供換過來不確認。
 */
export function AIConnectionForm({ view, onApplied, onDeleted, onCancel, onState }: {
  view: AIConnectionView
  onApplied: (view: AIConnectionView) => void
  onDeleted: (view: AIConnectionView) => void
  onCancel?: () => void
  onState: (state: FormState) => void
}) {
  const { t } = useT('teach')
  const serviceName = useServiceName()
  const failureText = useFailureText()
  const own = view.own
  const [form, setForm] = useState<Form>(() => formOf(own))
  const [testing, setTesting] = useState(false)
  const [tested, setTested] = useState(false)
  const [applying, setApplying] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // Bumped by every edit and every new test: a reply that is not for the latest one is dropped.
  const latest = useRef(0)
  const [list, setList] = useState<ModelList>({ state: 'idle' })
  const listRequest = useRef(0)
  const service = serviceName(form.adapter)
  const busy = testing || applying
  // A blank key keeps the saved one only for the same service at the same address.
  const keepsKey = Boolean(own?.key_usable && form.adapter && form.adapter === own.adapter
    && (form.adapter !== COMPATIBLE || sameAddress(form.baseUrl, own.base_url)))
  const hasSource = Boolean(form.adapter) && (form.adapter !== COMPATIBLE || Boolean(form.baseUrl.trim()))
  const canList = hasSource && Boolean(form.apiKey.trim() || keepsKey)
  const ready = canList && Boolean(form.model.trim())
  const source = JSON.stringify(sourceOf(form))

  const dirty = JSON.stringify(form) !== JSON.stringify(formOf(own))
  useEffect(() => { onState({ adapter: form.adapter, failure, busy, dirty }) }, [form.adapter, failure, busy, dirty, onState])

  useEffect(() => {
    const mine = ++listRequest.current
    if (!canList) { setList({ state: 'idle' }); return }
    setList({ state: 'loading' })
    const timer = setTimeout(() => {
      listAIConnectionModels(JSON.parse(source) as AIConnectionModelsInput)
        .then(found => { if (mine === listRequest.current) setList({ state: 'ready', models: found.models }) })
        .catch((problem: unknown) => {
          if (mine === listRequest.current) setList({ state: 'failed', ...failureText(problem) })
        })
    }, form.apiKey.trim() ? LIST_DELAY_MS : 0)
    return () => clearTimeout(timer)
    // Reload only when where the list comes from changes.
  }, [source, canList])

  function edit(name: keyof Form, value: string) {
    // 套用 saves what was sent: the fields stay as they look (Figma A07) but take no edits until it answers.
    if (applying) return
    // Any edit drops a test still on its way, so 「正在連線」 ends here too.
    latest.current += 1
    setForm(current => ({
      ...current,
      [name]: value,
      // Another service: no model carried over (不預選), the URL only for a compatible one.
      ...(name === 'adapter' && value !== current.adapter ? { model: '', baseUrl: value === COMPATIBLE ? current.baseUrl : '' } : {}),
      // Another service or address: a pasted key never goes to the new place (spec: 金鑰一定要重貼).
      ...((name === 'adapter' || name === 'baseUrl') && value !== current[name] ? { apiKey: '' } : {}),
    }))
    setTesting(false)
    setTested(false)
    setFailure(null)
  }

  async function runTest() {
    const mine = ++latest.current
    setTesting(true)
    setTested(false)
    setFailure(null)
    try {
      await testAIConnection(bodyOf(form))
      if (mine === latest.current) setTested(true)
    } catch (problem) {
      if (mine === latest.current) setFailure(failureText(problem))
    } finally {
      if (mine === latest.current) setTesting(false)
    }
  }

  async function apply() {
    setConfirm(false)
    setApplying(true)
    setFailure(null)
    try {
      onApplied(await applyAIConnection(bodyOf(form)))
    } catch (problem) {
      latest.current += 1
      setFailure(failureText(problem))
      setApplying(false)
    }
  }

  async function removeKey() {
    const updatedAt = own?.updated_at
    if (updatedAt == null || deleting) return
    setDeleting(true)
    try {
      onDeleted(await deleteAIConnection(updatedAt))
      setDeleteConfirm(false)
    } catch (problem) {
      setFailure(failureText(problem))
      setDeleting(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (!ready || busy) return
    // Only when it replaces the teacher's own key in use (第一次設定、從系統提供換過來不確認).
    if (view.mode === 'own' && own) {
      setConfirm(true)
      return
    }
    void apply()
  }

  // A key the service turns away already fails the model list, before 測試 can be pressed (it needs a
  // model): said on the key field, not only inside the model menu.
  const refusedKey = list.state === 'failed' && FIELD_OF[list.code ?? ''] === 'apiKey' ? list.message : null
  const fieldWithError = failure ? FIELD_OF[failure.code] : undefined
  const errorOn = (name: FieldName) => (fieldWithError === name ? failure?.message ?? '' : name === 'apiKey' ? refusedKey : null)
  // A02：沒選服務時提醒步驟；留空可沿用已存的金鑰時說一聲（A04–A07）；失敗時說這把金鑰還沒存（A10、A12）。
  const keyHint = errorOn('apiKey') ? null
    : failure ? (form.apiKey.trim() ? t('aiSettings.keyNotSaved') : null)
      : !form.adapter ? t('aiSettings.formHint')
        : keepsKey ? t('aiSettings.keepKeyHint') : null
  const title = t(failure ? 'aiSettings.checkTitle' : own ? 'aiSettings.formTitle' : 'aiSettings.setupTitle')

  return <>
    <form aria-label={title} autoComplete="off" className={`${styles.card} ${styles.form}`} onSubmit={submit}>
      <div className={styles.cardHead}>
        <h2 className={styles.cardTitle}>{title}</h2>
        {own && <Menu
          label={t('aiSettings.connectionActions')}
          trigger={<span aria-hidden="true">⋮</span>}
          align="end"
          triggerClassName={iconButtonClass('quiet')}
          disabled={busy || deleting}
          items={[{ key: 'delete-key', label: t('aiSettings.deleteKey'), danger: true, onSelect: () => setDeleteConfirm(true) }]}
        />}
      </div>
      <div className={styles.fields} data-compatible={form.adapter === COMPATIBLE}>
        <Field id="ai-adapter" label={t('aiSettings.serviceLabel')} invalid={Boolean(errorOn('adapter'))}>
          <Select
            id="ai-adapter"
            className={styles.select}
            value={form.adapter}
            listLabel={t('aiSettings.serviceLabel')}
            placeholder={t('aiSettings.pickService')}
            options={ADAPTERS.map(adapter => ({ value: adapter, label: serviceName(adapter) }))}
            invalid={Boolean(errorOn('adapter'))}
            describedBy={errorOn('adapter') ? 'ai-adapter-error' : undefined}
            onChange={adapter => edit('adapter', adapter)}
          />
          {errorOn('adapter') && <FieldError id="ai-adapter-error">{errorOn('adapter')}</FieldError>}
        </Field>
        {form.adapter === COMPATIBLE && <Field id="ai-baseUrl" className={styles.urlField} label={t('aiSettings.baseUrl')} invalid={Boolean(errorOn('baseUrl'))}>
          <input
            id="ai-baseUrl"
            className={styles.input}
            value={form.baseUrl}
            placeholder="https://"
            spellCheck={false}
            onChange={event => edit('baseUrl', event.target.value)}
            aria-invalid={errorOn('baseUrl') ? true : undefined}
            aria-describedby={errorOn('baseUrl') ? 'ai-baseUrl-error' : undefined}
          />
          {errorOn('baseUrl') && <FieldError id="ai-baseUrl-error">{errorOn('baseUrl')}</FieldError>}
        </Field>}
        <Field id="ai-model" className={styles.modelField} label={t('aiSettings.modelLabel')} invalid={Boolean(errorOn('model'))}>
          <ConnectionModelPicker
            id="ai-model"
            value={form.model}
            list={list}
            service={form.adapter ? service : ''}
            disabled={!canList}
            invalid={Boolean(errorOn('model'))}
            effort={{
              value: form.effort,
              adjustable: effortAdjustable(form.adapter, form.model, list.state === 'ready' ? list.models : [], own),
              onChange: effort => edit('effort', effort),
            }}
            describedBy={describedBy(errorOn('model') && 'ai-model-error', hasSource && !canList && 'ai-model-hint')}
            onChange={modelId => edit('model', modelId)}
          />
          {errorOn('model') && <FieldError id="ai-model-error">{errorOn('model')}</FieldError>}
          {hasSource && !canList && <FieldHint id="ai-model-hint">{t('aiSettings.needKeyForModels')}</FieldHint>}
        </Field>
      <Field id="ai-apiKey" className={styles.keyField} label={t(own && !failure ? 'aiSettings.pasteKey' : 'aiSettings.keyLabel')} invalid={Boolean(errorOn('apiKey'))}>
        <div className={styles.keyRow}>
          <PasswordInput
            id="ai-apiKey"
            value={form.apiKey}
            placeholder={keepsKey ? `•••• •••• ${own?.key_last4 ?? ''}`
              : !form.adapter ? t('aiSettings.keyPlaceholderNoService') : form.adapter === COMPATIBLE ? t('aiSettings.keyPlaceholderAny') : t('aiSettings.keyPlaceholder', { service })}
            disabled={!form.adapter}
            kind="apiKey"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            {...NOT_A_LOGIN}
            onChange={event => edit('apiKey', event.target.value)}
            aria-invalid={errorOn('apiKey') ? true : undefined}
            aria-describedby={describedBy(errorOn('apiKey') && 'ai-apiKey-error', keyHint && 'ai-apiKey-hint')}
          />
          <Button variant="primary" className={styles.smallButton} loading={testing} disabled={!ready || busy} onClick={() => { void runTest() }}>{t(testing ? 'aiSettings.testing' : 'aiSettings.test')}</Button>
        </div>
        {errorOn('apiKey') && <FieldError id="ai-apiKey-error">{errorOn('apiKey')}</FieldError>}
        {keyHint && <FieldHint id="ai-apiKey-hint">{keyHint}</FieldHint>}
        {tested && <div className={styles.tested}><ConnectionAlert tone="done" role="status">{t('aiSettings.tested')}</ConnectionAlert></div>}
      </Field>
      </div>
      {/* The circle turns on the button that was pressed (Fizzy 12/16); the row itself stays put. */}
      <div className={styles.actions}>
        <span className={styles.spacer} />
        {busy && <span className={styles.meta}>{t('aiSettings.waiting')}</span>}
        {onCancel && <Button variant="outline" className={styles.smallButton} disabled={busy} onClick={onCancel}>{t('aiSettings.cancel')}</Button>}
        <Button type="submit" variant="primary" className={styles.smallButton} loading={applying} disabled={!ready || Boolean(failure) || busy}>{t(applying ? 'aiSettings.applying' : 'aiSettings.apply')}</Button>
      </div>
    </form>
    {confirm && <Dialog
      title={t('aiSettings.confirmReplaceTitle')}
      onClose={() => setConfirm(false)}
      footer={<>
        <Button variant="outline" onClick={() => setConfirm(false)}>{t('aiSettings.cancel')}</Button>
        <Button variant="primary" data-autofocus onClick={() => { void apply() }}>{t('aiSettings.confirm')}</Button>
      </>}
    >
      <div className={styles.dialogBody}>
        <p className={styles.dialogStrong}>{t('aiSettings.confirmStrong')}</p>
        <p>{t('aiSettings.confirmBody')}</p>
      </div>
    </Dialog>}
    {deleteConfirm && <Dialog
      title={t('aiSettings.deleteDialog.title')}
      tone="danger"
      onClose={() => { if (!deleting) setDeleteConfirm(false) }}
      closeOnBackdrop={!deleting}
      footer={<>
        <Button variant="quiet" disabled={deleting} data-autofocus onClick={() => setDeleteConfirm(false)}>{t('aiSettings.cancel')}</Button>
        <Button variant="danger" disabled={deleting} onClick={() => { void removeKey() }}>{t(deleting ? 'aiSettings.deleting' : 'aiSettings.deleteKey')}</Button>
      </>}
    >
      <div className={styles.dialogBody}>
        <p>{t('aiSettings.deleteDialog.body')}</p>
      </div>
    </Dialog>}
  </>
}
