import { useEffect, useState } from 'react'
import {
  ApiError,
  getTeacherVoiceConnection,
  listTeacherVoiceModels,
  saveTeacherVoiceConnection,
  setTeacherVoiceMode,
  testTeacherVoiceConnection,
  type TeacherVoiceConnectionInput,
  type TeacherVoiceConnectionView,
} from '../../contract/classroomClient'
import { useT } from '../../i18n/useT'
import { Button, Field, FormError, RadioCards, VoiceChoiceField, VoiceKeyField, VoiceServiceField } from '../../ui'
import styles from './AIConnection.module.css'

type Adapter = 'gemini' | 'openai'
type Draft = { adapter: Adapter; apiKey: string; model: string; voiceName: string }
const SERVICE: Record<Adapter, string> = { gemini: 'Google Gemini Live', openai: 'OpenAI Realtime' }

export function TeacherVoiceConnection() {
  const { t } = useT('teach')
  const [view, setView] = useState<TeacherVoiceConnectionView | null>(null)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [tested, setTested] = useState(false)
  const [busy, setBusy] = useState(false)
  const [models, setModels] = useState<Array<{ id: string; name: string }>>([])
  useEffect(() => { getTeacherVoiceConnection().then(setView).catch(() => setError('load')) }, [])

  function startEdit() {
    if (!view) return
    const adapter: Adapter = view.adapter === 'openai' ? 'openai' : 'gemini'
    setDraft({ adapter, apiKey: '', model: view.model ?? '', voiceName: view.voice_name ?? view.default_voices[adapter] ?? '' })
    setTested(false)
    setModels([])
  }
  function body(): TeacherVoiceConnectionInput | null {
    if (!draft) return null
    return { adapter: draft.adapter, model: draft.model.trim(), voice_name: draft.voiceName, ...(draft.apiKey.trim() ? { api_key: draft.apiKey.trim() } : {}) }
  }
  async function test() {
    const value = body()
    if (!value) return
    setBusy(true); setError(''); setTested(false)
    try { await testTeacherVoiceConnection(value); setTested(true) }
    catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'test') }
    finally { setBusy(false) }
  }
  async function save() {
    const value = body()
    if (!value) return
    setBusy(true); setError('')
    try { setView(await saveTeacherVoiceConnection(value)); setDraft(null); setTested(false) }
    catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'save') }
    finally { setBusy(false) }
  }
  async function choose(mode: 'system' | 'own') {
    if (!view) return
    if (mode === 'own' && !view.key_usable) { startEdit(); return }
    setBusy(true); setError('')
    try { setView(await setTeacherVoiceMode(mode)); setDraft(null) }
    catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'mode') }
    finally { setBusy(false) }
  }
  async function loadModels() {
    if (!draft) return
    setBusy(true); setError('')
    try {
      const result = await listTeacherVoiceModels({ adapter: draft.adapter, ...(draft.apiKey.trim() ? { api_key: draft.apiKey.trim() } : {}) })
      setModels(result.models)
    } catch (problem) { setError(problem instanceof ApiError && typeof problem.detail === 'string' ? problem.detail : 'models') }
    finally { setBusy(false) }
  }

  if (error === 'load') return <FormError role="alert">{t('aiSettings.voice.loadFailed')}</FormError>
  if (!view) return <div aria-busy="true" />
  if (!view.platform_enabled) return <section className={styles.card + ' ' + styles.voiceNotice} role="status">{t('aiSettings.voice.platformOff')}</section>
  return <section className={styles.voiceSection} aria-label={t('aiSettings.voice.title')}>
    {error && error !== 'load' && <FormError role="alert">{t(`aiSettings.voice.errors.${error}`)}</FormError>}
    <RadioCards<'system' | 'own'>
      className={styles.modes}
      legend={t('aiSettings.modeLabel')}
      name="voice-mode"
      value={view.mode}
      disabled={busy}
      onChange={mode => { void choose(mode) }}
      options={[
        { value: 'system', label: t('aiSettings.system'), description: t(view.system_available ? 'aiSettings.systemNote' : 'aiSettings.voice.systemUnavailable'), disabled: !view.system_available },
        { value: 'own', label: t('aiSettings.own'), description: t('aiSettings.ownNote') },
      ]}
    />
    {draft ? <section className={`${styles.card} ${styles.voiceForm}`}>
      <h2 className={styles.cardTitle}>{t('aiSettings.voice.formTitle')}</h2>
      <VoiceServiceField id="teacher-voice-service" label={t('aiSettings.voice.service')} value={draft.adapter} disabled={busy} options={Object.entries(SERVICE).map(([value, label]) => ({ value, label }))} onChange={value => {
          const adapter = value as Adapter
          setDraft({ adapter, apiKey: '', model: '', voiceName: view.default_voices[adapter] ?? '' }); setModels([]); setTested(false)
        }} />
      <div className={styles.voiceKeyRow}>
        <VoiceKeyField id="teacher-voice-key" label={t('aiSettings.voice.apiKey')} value={draft.apiKey} disabled={busy} placeholder={t('aiSettings.voice.keyPlaceholder')} onChange={apiKey => { setDraft({ ...draft, apiKey }); setTested(false) }} />
        <Button variant="outline" disabled={busy || (!draft.apiKey.trim() && !(view.key_usable && view.adapter === draft.adapter))} onClick={() => { void loadModels() }}>{t('aiSettings.voice.loadModels')}</Button>
      </div>
      <div className={styles.voiceFields}>
        <Field id="teacher-voice-model" label={t('aiSettings.voice.model')}>
          {models.length ? <select id="teacher-voice-model" value={draft.model} disabled={busy} onChange={event => { setDraft({ ...draft, model: event.target.value }); setTested(false) }}>
            <option value="">{t('aiSettings.voice.chooseModel')}</option>{models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select> : <input id="teacher-voice-model" value={draft.model} disabled={busy} onChange={event => { setDraft({ ...draft, model: event.target.value }); setTested(false) }} />}
        </Field>
        <VoiceChoiceField id="teacher-voice-name" label={t('aiSettings.voice.voice')} value={draft.voiceName} disabled={busy} options={(view.voices[draft.adapter] ?? []).map(name => ({ value: name, label: name }))} onChange={voiceName => { setDraft({ ...draft, voiceName }); setTested(false) }} />
      </div>
      <p className={styles.meta}>{t('aiSettings.voice.formNote')}</p>
      {tested && <p className={styles.voiceSuccess} role="status">{t('aiSettings.voice.tested')}</p>}
      <div className={styles.voiceActions}>
        <Button variant="outline" disabled={busy} onClick={() => { setDraft(null); setError('') }}>{t('aiSettings.cancel')}</Button>
        <Button variant="outline" disabled={busy || !draft.model.trim()} onClick={() => { void test() }}>{busy ? t('aiSettings.voice.testing') : t('aiSettings.voice.test')}</Button>
        <Button variant="primary" disabled={busy || !tested} onClick={() => { void save() }}>{t('aiSettings.apply')}</Button>
      </div>
    </section> : view.mode === 'own' && view.key_usable ? <section className={`${styles.card} ${styles.voiceForm}`}>
      <div className={styles.voiceHead}><h2 className={styles.cardTitle}>{t('aiSettings.voice.title')}</h2><Button variant="outline" onClick={startEdit}>{t('aiSettings.replace')}</Button></div>
      <p className={styles.voiceSuccess} role="status">{t('aiSettings.voice.tested')}</p>
      <dl className={styles.voiceFacts}>
        <div><dt>{t('aiSettings.voice.service')}</dt><dd>{SERVICE[view.adapter as Adapter]}</dd></div>
        <div><dt>{t('aiSettings.voice.model')}</dt><dd>{view.model}</dd></div>
        <div><dt>{t('aiSettings.voice.voice')}</dt><dd>{view.voice_name}</dd></div>
        <div><dt>{t('aiSettings.voice.apiKey')}</dt><dd>•••• •••• {view.key_last4}</dd></div>
      </dl>
      <p className={styles.meta}>{t('aiSettings.voice.encrypted')}</p>
    </section> : <section className={`${styles.card} ${styles.voiceForm}`}>
      <h2 className={styles.cardTitle}>{t('aiSettings.voice.systemCardTitle')}</h2>
      {view.key_last4 && <p role="status">
        {view.key_usable
          ? <>{t('aiSettings.voice.keyKept', { last4: view.key_last4 })} <Button variant="outline" onClick={() => { void choose('own') }}>{t('aiSettings.voice.switchBack')}</Button></>
          : <>{t('aiSettings.voice.keyBroken', { last4: view.key_last4 })} <Button variant="outline" onClick={startEdit}>{t('aiSettings.replace')}</Button></>}
      </p>}
      <p className={styles.meta}>{t('aiSettings.voice.systemDescription')}</p>
    </section>}
  </section>
}
