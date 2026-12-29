import { useEffect, useRef, useState } from 'react'
import { Dialog } from '../../components/Dialog'
import { Menu } from '../../components/Menu'
import {
  ApiError,
  deleteTeacherVoiceConnection,
  getTeacherVoiceConnection,
  listTeacherVoiceModels,
  saveTeacherVoiceConnection,
  setTeacherVoiceMode,
  testTeacherVoiceConnection,
  type TeacherVoiceConnectionInput,
  type TeacherVoiceConnectionView,
} from '../../contract/classroomClient'
import { isLiveVoiceModel, voiceChoices } from '../../contract/voiceModels'
import { useT } from '../../i18n/useT'
import { Button, Field, FormError, RadioCards, VoiceChoiceField, VoiceKeyField, VoiceServiceField, iconButtonClass } from '../../ui'
import { DiscardSetupDialog } from './DiscardSetupDialog'
import styles from './AIConnection.module.css'
import { ConnectionModelPicker, type ModelList } from './ConnectionModelPicker'

type Adapter = 'gemini' | 'openai'
type Draft = { adapter: Adapter; apiKey: string; model: string; voiceName: string }
const SERVICE: Record<Adapter, string> = { gemini: 'Google Gemini Live', openai: 'OpenAI' }
const NOT_A_LOGIN = { 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true } as const

export function TeacherVoiceConnection() {
  const { t } = useT('teach')
  const [view, setView] = useState<TeacherVoiceConnectionView | null>(null)
  const [error, setError] = useState('')
  const [confirmMode, setConfirmMode] = useState<'system' | 'own' | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  // What the form opened with: going back to the system asks first only once something was changed.
  const [draftStart, setDraftStart] = useState<Draft | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [choosingOwn, setChoosingOwn] = useState(false)
  const [tested, setTested] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [models, setModels] = useState<Array<{ id: string; name: string }>>([])
  const [modelsState, setModelsState] = useState<'idle' | 'loading' | 'loaded' | 'empty' | 'error'>('idle')
  const [modelsError, setModelsError] = useState('')
  const modelRequest = useRef(0)
  const keepsKey = Boolean(draft && view?.key_usable && view.adapter === draft.adapter)
  const canList = Boolean(draft && (draft.apiKey.trim() || keepsKey))
  const modelSource = draft && canList
    ? { adapter: draft.adapter, ...(draft.apiKey.trim() ? { api_key: draft.apiKey.trim() } : {}) }
    : null
  const sourceKey = JSON.stringify(modelSource)
  useEffect(() => { getTeacherVoiceConnection().then(setView).catch(() => setError('load')) }, [])
  useEffect(() => {
    const mine = ++modelRequest.current
    setError('')
    // Like the admin voice form: the list loads from a pasted key (after a pause in typing) or,
    // when the form keeps the saved key, right away from that key.
    if (!canList || !modelSource) {
      setModelsState('idle')
      setModelsError('')
      return
    }
    setModelsState('loading')
    setModelsError('')
    const timeout = window.setTimeout(() => {
      if (mine !== modelRequest.current) return
      listTeacherVoiceModels(JSON.parse(sourceKey) as { adapter: Adapter; api_key?: string })
        .then(result => {
          if (mine !== modelRequest.current) return
          setModels(result.models)
          setModelsState(result.models.length ? 'loaded' : 'empty')
          setDraft(current => current && JSON.stringify({ adapter: current.adapter, ...(current.apiKey.trim() ? { api_key: current.apiKey.trim() } : {}) }) === sourceKey
            // A new key may reach other models, so a model it does not list is cleared; the saved
            // key keeps the saved model even when the list leaves it out (it may have been typed in).
            ? { ...current, model: !current.apiKey.trim() || result.models.some(model => model.id === current.model) ? current.model : '' }
            : current)
        })
        .catch(problem => {
          if (mine === modelRequest.current) {
            setModelsState('error')
            setModelsError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'models')
          }
        })
    }, draft?.apiKey.trim() ? 500 : 0)
    return () => window.clearTimeout(timeout)
  }, [canList, sourceKey, draft?.apiKey])

  function startEdit(selectOwn = false) {
    if (!view) return
    const adapter: Adapter = view.adapter === 'openai' ? 'openai' : 'gemini'
    const start = { adapter, apiKey: '', model: view.model ?? '', voiceName: view.voice_name ?? view.default_voices[adapter] ?? '' }
    setDraft(start)
    setDraftStart(start)
    setChoosingOwn(selectOwn)
    setTested(false)
    setModels([]); setModelsError('')
    setModelsState('idle')
  }
  function body(): TeacherVoiceConnectionInput | null {
    if (!draft) return null
    return { adapter: draft.adapter, model: draft.model.trim(), voice_name: draft.voiceName, ...(draft.apiKey.trim() ? { api_key: draft.apiKey.trim() } : {}) }
  }
  async function test() {
    const value = body()
    if (!value) return
    setBusy(true); setTesting(true); setError(''); setTested(false)
    try { await testTeacherVoiceConnection(value); setTested(true) }
    catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'test') }
    finally { setBusy(false); setTesting(false) }
  }
  async function save() {
    const value = body()
    if (!value) return
    setBusy(true); setSaving(true); setError('')
    try { setView(await saveTeacherVoiceConnection(value)); setDraft(null); setChoosingOwn(false); setTested(false) }
    catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'save') }
    finally { setBusy(false); setSaving(false) }
  }
  function choose(mode: 'system' | 'own') {
    if (!view || mode === selectedMode) return
    // Still on the system until Apply: an empty setup just closes, a filled one asks before it is thrown away.
    if (mode === 'system' && view.mode === 'system' && choosingOwn) {
      if (JSON.stringify(draft) !== JSON.stringify(draftStart)) setConfirmDiscard(true)
      else discardSetup()
      return
    }
    setConfirmMode(mode)
  }
  function discardSetup() {
    setConfirmDiscard(false)
    setDraft(null); setChoosingOwn(false); setError('')
  }
  async function confirmModeChange() {
    if (!view || !confirmMode || busy) return
    const mode = confirmMode
    setConfirmMode(null)
    if (mode === 'own' && !view.key_usable) { startEdit(true); return }
    setBusy(true); setError('')
    try { setView(await setTeacherVoiceMode(mode)); setDraft(null); setChoosingOwn(false) }
    catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'mode') }
    finally { setBusy(false) }
  }
  async function removeKey() {
    if (view.updated_at == null || deleting) return
    setDeleting(true)
    setError('')
    try {
      setView(await deleteTeacherVoiceConnection(view.updated_at))
      setDraft(null)
      setChoosingOwn(false)
      setTested(false)
      setModels([])
      setModelsState('idle')
      setModelsError('')
      setDeleteConfirm(false)
    } catch (problem) {
      const detail = problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : ''
      setError(detail === 'AI_CONNECTION_VOICE_CHANGED' ? detail : 'delete')
    } finally {
      setDeleting(false)
    }
  }

  if (error === 'load') return <FormError role="alert">{t('aiSettings.voice.loadFailed')}</FormError>
  if (!view) return <div aria-busy="true" />
  if (!view.platform_enabled) return <section className={styles.card + ' ' + styles.voiceNotice} role="status">{t('aiSettings.voice.platformOff')}</section>
  const voiceKeyActions = view.key_last4 && view.updated_at != null ? <Menu
    label={t('aiSettings.voice.connectionActions')}
    trigger={<span aria-hidden="true">⋮</span>}
    align="end"
    triggerClassName={iconButtonClass('quiet')}
    disabled={busy || deleting}
    items={[{ key: 'delete-key', label: t('aiSettings.deleteKey'), danger: true, onSelect: () => setDeleteConfirm(true) }]}
  /> : null
  const ownFlow = Boolean(draft || (view.mode === 'own' && view.key_usable))
  const selectedMode = choosingOwn ? 'own' : view.mode
  const modelList: ModelList = modelsState === 'loading'
    ? { state: 'loading' }
    : modelsState === 'loaded' || modelsState === 'empty'
        ? { state: 'ready', models: models.map(model => ({ ...model, provider: SERVICE[draft?.adapter ?? 'gemini'], free: false, effort_adjustable: false })) }
        : { state: 'idle' }
  const modeCards = <RadioCards<'system' | 'own'>
    className={styles.modes}
    legend={t('aiSettings.modeLabel')}
    name="voice-mode"
    value={selectedMode}
    disabled={busy}
    onChange={mode => { void choose(mode) }}
    options={[
      { value: 'system', label: t('aiSettings.system'), description: t(view.system_available ? 'aiSettings.voice.systemChoiceDescription' : 'aiSettings.voice.systemUnavailable'), disabled: !view.system_available },
      { value: 'own', label: t('aiSettings.own'), description: t('aiSettings.voice.ownChoiceDescription') },
    ]}
  />
  return <section className={styles.voiceSection} aria-label={t('aiSettings.voice.title')}>
    {error && error !== 'load' && <FormError role="alert">{t(`aiSettings.voice.errors.${error}`, { defaultValue: t('aiSettings.voice.errors.test') })}</FormError>}
    {/* As on the general AI tab: the source cards stay on top in every state; the panel below shows that state. */}
    {modeCards}
    <section className={`${styles.card} ${styles.voiceForm}`}>
      {!ownFlow && <header className={styles.voiceIntro}>
        <h2 className={styles.voicePanelTitle}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8"/></svg>
          {t('aiSettings.voice.title')}
        </h2>
        <p>{t('aiSettings.voice.serviceDescription')}</p>
      </header>}
      {draft ? <div className={styles.voiceFormBody}>
      <div className={styles.voiceHead}><h2 className={styles.cardTitle}>{t('aiSettings.voice.formTitle')}</h2>{voiceKeyActions}</div>
      <VoiceServiceField id="teacher-voice-service" label={t('aiSettings.voice.service')} value={draft.adapter} disabled={busy} options={Object.entries(SERVICE).map(([value, label]) => ({ value, label }))} onChange={value => {
          const adapter = value as Adapter
          setDraft({ adapter, apiKey: '', model: '', voiceName: view.default_voices[adapter] ?? '' }); setModels([]); setModelsState('idle'); setModelsError(''); setTested(false)
        }} />
      <div className={styles.voiceKeyRow}>
        <VoiceKeyField id="teacher-voice-key" label={t('aiSettings.voice.apiKey')} value={draft.apiKey} disabled={busy} placeholder={t('aiSettings.voice.keyPlaceholder')} inputProps={{ spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off', ...NOT_A_LOGIN }} onChange={apiKey => { setDraft({ ...draft, apiKey, model: '' }); setModels([]); setModelsState('idle'); setModelsError(''); setTested(false) }} />
        <Button variant="outline" loading={testing} disabled={busy || !draft.model.trim()} onClick={() => { void test() }}>{testing ? t('aiSettings.voice.testing') : t('aiSettings.voice.test')}</Button>
      </div>
      <div className={styles.voiceFields}>
        <Field id="teacher-voice-model" label={t('aiSettings.voice.model')}>
          <ConnectionModelPicker
            id="teacher-voice-model"
            value={draft.model}
            list={modelList}
            service={SERVICE[draft.adapter]}
            disabled={!canList || busy}
            invalid={modelsState === 'error'}
            plain
            onChange={model => { setDraft({ ...draft, model, voiceName: voiceChoices(view, draft.adapter, model, draft.voiceName).voiceName }); setTested(false) }}
          />
          {modelsState === 'loading' && <p className={styles.meta} role="status">{t('aiSettings.voice.loadingModels')}</p>}
          {modelsState === 'empty' && <p className={styles.voiceModelNotice} role="status">{t('aiSettings.voice.modelsEmpty')}</p>}
          {modelsState === 'error' && <p className={styles.voiceModelError} role="alert">
            {t(modelsError === 'AI_CONNECTION_VOICE_KEY_INVALID' ? 'aiSettings.voice.modelsKeyRejected' : 'aiSettings.voice.modelsError')}
          </p>}
        </Field>
        <VoiceChoiceField id="teacher-voice-name" label={t('aiSettings.voice.voice')} value={draft.voiceName} disabled={busy} options={voiceChoices(view, draft.adapter, draft.model, draft.voiceName).names.map(name => ({ value: name, label: name }))} onChange={voiceName => { setDraft({ ...draft, voiceName }); setTested(false) }} />
      </div>
      {isLiveVoiceModel(draft.adapter, draft.model) && <p className={styles.meta}>{t('aiSettings.voice.liveNote')}</p>}
      <p className={styles.meta}>{t('aiSettings.voice.formNote')}</p>
      {tested && <p className={styles.voiceSuccess} role="status">{t('aiSettings.voice.testSucceeded')}</p>}
      <div className={styles.voiceActions}>
        <Button variant="outline" disabled={busy} onClick={() => { setDraft(null); setChoosingOwn(false); setError('') }}>{t('aiSettings.cancel')}</Button>
        <Button variant="primary" loading={saving} disabled={busy || !tested} onClick={() => { void save() }}>{t(saving ? 'aiSettings.applying' : 'aiSettings.apply')}</Button>
      </div>
    </div> : view.mode === 'own' && !view.key_usable ? <div className={styles.voiceFormBody}>
      <p className={styles.voiceModelError} role="status">{t('aiSettings.voice.studentsCannotUseVoice')}</p>
      {view.key_last4 && <p role="status">{t('aiSettings.voice.keyBroken', { last4: view.key_last4 })}</p>}
      <Button variant="outline" onClick={() => startEdit(true)}>{t('aiSettings.replace')}</Button>
    </div> : view.mode === 'own' && view.key_usable ? <div className={styles.voiceFormBody}>
      <div className={styles.voiceHead}><h2 className={styles.cardTitle}>{t('aiSettings.voice.title')}</h2><Button variant="outline" onClick={() => startEdit()}>{t('aiSettings.replace')}</Button></div>
      <p className={styles.voiceSuccess} role="status">{t('aiSettings.voice.configured')}</p>
      <dl className={styles.voiceFacts}>
        <div><dt>{t('aiSettings.voice.service')}</dt><dd>{SERVICE[view.adapter as Adapter]}</dd></div>
        <div><dt>{t('aiSettings.voice.model')}</dt><dd>{view.model}</dd></div>
        <div><dt>{t('aiSettings.voice.voice')}</dt><dd>{view.voice_name}</dd></div>
        <div><dt>{t('aiSettings.voice.apiKey')}</dt><dd>•••• •••• {view.key_last4}</dd></div>
      </dl>
      {isLiveVoiceModel(view.adapter ?? '', view.model ?? '') && <p className={styles.meta}>{t('aiSettings.voice.liveNote')}</p>}
      <p className={styles.meta}>{t('aiSettings.voice.encrypted')}</p>
    </div> : <div className={styles.voiceFormBody}>
      {/* Switching source happens only through the mode cards and their confirm dialog, as on the general AI tab. */}
      {view.system_available
        ? <p className={styles.voiceSystemStatus} role="status">{t('aiSettings.voice.systemCardTitle')}</p>
        : <p className={styles.voiceModelError} role="status">{t('aiSettings.voice.studentsCannotUseVoice')}</p>}
      {view.key_last4 && <p role="status">
        {t(view.key_usable ? 'aiSettings.voice.keyKept' : 'aiSettings.voice.keyBroken', { last4: view.key_last4 })}
      </p>}
      <p className={styles.meta}>{t('aiSettings.voice.systemDescription')}</p>
    </div>}
    </section>
    <p className={styles.meta}>{t('aiSettings.voice.keyFootnote')}</p>
    {deleteConfirm && <Dialog
      title={t('aiSettings.voice.deleteDialog.title')}
      tone="danger"
      onClose={() => { if (!deleting) setDeleteConfirm(false) }}
      closeOnBackdrop={!deleting}
      footer={<>
        <Button variant="quiet" disabled={deleting} data-autofocus onClick={() => setDeleteConfirm(false)}>{t('aiSettings.cancel')}</Button>
        <Button variant="danger" disabled={deleting} onClick={() => { void removeKey() }}>{t(deleting ? 'aiSettings.deleting' : 'aiSettings.deleteKey')}</Button>
      </>}
    >
      <p>{t('aiSettings.voice.deleteDialog.body')}</p>
    </Dialog>}
    {confirmDiscard && <DiscardSetupDialog onKeep={() => setConfirmDiscard(false)} onDiscard={discardSetup} />}
    {confirmMode && <Dialog
      title={t(confirmMode === 'system' ? 'aiSettings.voice.confirmToSystemTitle' : 'aiSettings.voice.confirmToOwnTitle')}
      onClose={() => { if (!busy) setConfirmMode(null) }}
      closeOnBackdrop={!busy}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={() => setConfirmMode(null)}>{t('aiSettings.cancel')}</Button>
        <Button variant="primary" disabled={busy} data-autofocus onClick={() => { void confirmModeChange() }}>{t('aiSettings.confirm')}</Button>
      </>}
    >
      <div className={styles.dialogBody}>
        <p>{t(confirmMode === 'system' ? 'aiSettings.voice.confirmToSystemBody' : 'aiSettings.voice.confirmToOwnBody')}</p>
      </div>
    </Dialog>}
  </section>
}
