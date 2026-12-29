import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Dialog } from '../../components/Dialog'
import { getAIConnection, getAIConnectionUsage, setAIConnectionMode, type AIConnectionView } from '../../contract/classroomClient'
import { useT } from '../../i18n/useT'
import { RereadNotice } from '../../shared/RereadNotice'
import { Button, FormError, useEffortText } from '../../ui'
import { dropResource, isHandedOff, keepResource, peekResource, pendingResource, resourceGeneration, resourceOwner, takeHandOff, trackResource } from '../../contract/resourceCache'
import { DiscardSetupDialog } from './DiscardSetupDialog'
import styles from './AIConnection.module.css'
import { AIConnectionForm, type FormState } from './AIConnectionForm'
import { ConnectionAlert } from './ConnectionAlert'
import { COMPATIBLE, CONSOLES, FIELD_OF, KEY_PAGES, useFailureText, useServiceName } from './aiConnectionServices'
import { ModeChoice, type Mode } from './ModeChoice'
import { dollars, UsagePanel, usedShare, type Usage } from './UsagePanel'
import { TeacherVoiceConnection } from './TeacherVoiceConnection'

type Editing = null | 'replace'
const KEPT = '/ai-settings/connection'
const IDLE: FormState = { adapter: '', failure: null, busy: false, dirty: false }

/**
 * 老師的「AI 連線設定」（/teach/ai-settings），照 Figma「實際尺寸畫面」A01–A12、B01–B05、C01–C04。
 * 不做（需求）：「一般 AI｜語音」分頁、系統提供時的用量、A09／C05 詳情、「用量為示意數字」那行。
 */
export function AIConnectionPage() {
  const { t } = useT('teach')
  const serviceName = useServiceName()
  const failureText = useFailureText()
  // 上次讀到的先畫出來（會直接攤開設定表單的那種不用）；stale＝新的還沒回來
  // 滑到側欄連結時剛讀到的：就是現在的內容，不必再讀
  const [fresh] = useState(() => isHandedOff(KEPT) ? peekResource<AIConnectionView>(KEPT) ?? null : null)
  const [kept] = useState(() => {
    if (fresh) return fresh
    const before = peekResource<AIConnectionView>(KEPT)
    return before && (before.mode === 'own' || before.system.available) ? before : null
  })
  const [view, setView] = useState<AIConnectionView | null>(kept)
  const [stale, setStale] = useState(kept !== null && fresh === null)
  const [staleError, setStaleError] = useState<unknown>(null)
  const changed = useRef(false)
  // 打開這頁時的帳號：換人之後才回來的寫入回應不進快取
  const [owner] = useState(resourceOwner)
  const [loadFailed, setLoadFailed] = useState(false)
  const [editing, setEditing] = useState<Editing>(null)
  // After confirming own mode, show setup if there is no usable saved key; system remains active until Apply.
  const [choosingOwn, setChoosingOwn] = useState(false)
  const [confirmSystem, setConfirmSystem] = useState(false)
  const [confirmOwn, setConfirmOwn] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchFailed, setSwitchFailed] = useState<string | null>(null)
  // B06：剛從自己的金鑰改回系統提供，頁首說明換一句。
  const [backToSystem, setBackToSystem] = useState(false)
  const [form, setForm] = useState<FormState>(IDLE)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [tab, setTab] = useState<'general' | 'voice'>('general')

  const loadUsage = useCallback(() => {
    setUsage({ state: 'loading' })
    getAIConnectionUsage()
      .then(found => setUsage(found.status === 'none' ? null : { state: 'ready', usage: found }))
      .catch(() => setUsage({ state: 'ready', usage: { status: 'failed', adapter: null, used: null, limit: null, remaining: null, limit_reset: null } }))
  }, [])

  const apply = useCallback((next: AIConnectionView) => {
    setView(next)
    setStale(false)
    if (next.mode === 'own') loadUsage()
    else setUsage(null)
  }, [loadUsage])

  const show = useCallback((next: AIConnectionView) => {
    changed.current = true
    if (owner === resourceOwner()) keepResource(KEPT, next, resourceGeneration())
    apply(next)
    setEditing(null)
    setChoosingOwn(false)
    setForm(IDLE)
  }, [apply, owner])

  const load = useCallback(function load(): Promise<void> {
    const generation = resourceGeneration()
    const ahead = pendingResource<AIConnectionView>(KEPT)
    return (ahead ? ahead.catch(() => getAIConnection()) : trackResource(KEPT, getAIConnection())).then(next => {
      // Something was written (or the account changed) while the read sent ahead was on its way.
      if (ahead && generation !== resourceGeneration()) return load()
      // A change made meanwhile is newer than this answer.
      if (changed.current) return
      setStaleError(null)
      keepResource(KEPT, next, generation)
      apply(next)
    }).catch(problem => {
      const gone = [401, 403, 404, 410].includes(problem?.status)
      if (gone) dropResource(KEPT)
      // Offline or a server fault leaves what was kept on screen, saying so.
      if (gone || !kept) setLoadFailed(true)
      else setStaleError(problem)
    })
  }, [apply, kept])

  useEffect(() => {
    if (fresh && takeHandOff(KEPT)) apply(fresh)
    else void load()
  }, [load, apply, fresh])

  if (loadFailed) return <main className={styles.page}><FormError role="alert">{t('aiSettings.loadFailed')}</FormError></main>
  if (!view) return <main className={styles.page} aria-busy="true" />

  const own = view.own
  const keptUsable = Boolean(own?.key_usable)
  const systemOff = !view.system.available
  const formShown = !stale && (editing !== null || (view.mode === 'system' && (choosingOwn || (systemOff && !keptUsable))))
  const selected: Mode = view.mode === 'own' || choosingOwn || (systemOff && !own) ? 'own' : 'system'
  const ownUsage = view.mode === 'own' && usage?.state === 'ready' ? usage.usage : null
  const share = ownUsage ? usedShare(ownUsage) : null
  const service = serviceName(own?.adapter)
  const failure = formShown ? form.failure : null
  const formService = serviceName(form.adapter)

  async function switchTo(mode: Mode) {
    setConfirmSystem(false)
    setSwitching(true)
    setSwitchFailed(null)
    try {
      show(await setAIConnectionMode(mode))
      setBackToSystem(mode === 'system')
    } catch (problem) {
      setSwitchFailed(failureText(problem).message)
    } finally {
      setSwitching(false)
    }
  }

  function choose(mode: Mode) {
    if (switching || (formShown && form.busy)) return
    if (mode === 'system') {
      // System is still in use until Apply: an empty setup just closes, a filled one asks before it is thrown away.
      if (view?.mode === 'own') setConfirmSystem(true)
      else if (form.dirty) setConfirmDiscard(true)
      else discardSetup()
      return
    }
    if (view?.mode === 'system') {
      setConfirmOwn(true)
      return
    }
  }

  function discardSetup() {
    setConfirmDiscard(false)
    setChoosingOwn(false); setEditing(null); setForm(IDLE)
  }

  function continueToOwn() {
    setConfirmOwn(false)
    setBackToSystem(false)
    if (view.mode === 'system' && keptUsable) void switchTo('own')
    else setChoosingOwn(true)
  }

  // A10、A12：頁面頂端的錯誤；金鑰、模型、網址、名稱的錯誤只標在欄位上（A11）。
  const topFailure = failure && !FIELD_OF[failure.code]
    ? (failure.code === 'AI_CONNECTION_QUOTA' ? t('aiSettings.failQuota', { service: formService })
      : failure.code === 'AI_CONNECTION_UNREACHABLE' ? t('aiSettings.failUnreachable', { service: formService })
        : failure.code === 'AI_CONNECTION_TIMEOUT' ? t('aiSettings.failTimeout', { service: formService })
          : failure.message)
    : null
  const lead = failure && view.mode === 'system' ? 'aiSettings.leadNotSwitched'
    : formShown ? 'aiSettings.leadForm' : view.mode === 'own' ? 'aiSettings.leadOwn'
      : backToSystem ? 'aiSettings.leadBackToSystem' : 'aiSettings.leadSystem'
  const remaining = ownUsage?.remaining ?? 0

  return <main className={styles.page}>
    <header className={styles.header}>
      <nav className={styles.breadcrumb} aria-label={t('aiSettings.breadcrumbLabel')}>
        <span>{t('aiSettings.breadcrumbTeacher')}</span><span aria-hidden="true">/</span><span>{t('aiSettings.breadcrumbSettings')}</span>
      </nav>
      <h1 className={styles.title}>{t('aiSettings.title')}</h1>
      <p className={styles.lead}>{t(tab === 'voice' ? 'aiSettings.voice.pageLead' : lead)}</p>
    </header>

    <nav className={styles.settingsTabs} role="tablist" aria-label={t('aiSettings.tabsLabel')}>
      <Button variant="quiet" className={styles.settingsTab} role="tab" aria-selected={tab === 'general'} onClick={() => setTab('general')}>{t('aiSettings.generalTab')}</Button>
      <Button variant="quiet" className={styles.settingsTab} role="tab" aria-selected={tab === 'voice'} onClick={() => setTab('voice')}>{t('aiSettings.voiceTab')}</Button>
    </nav>

    {tab === 'voice' ? <TeacherVoiceConnection /> : <>

    <div className={styles.top}>
      {stale && <RereadNotice error={staleError} retry={load} />}
      {view.mode === 'system' && systemOff && own && <ConnectionAlert tone="warning">{t('aiSettings.systemClosed')}</ConnectionAlert>}
      {topFailure && <ConnectionAlert tone="error">{topFailure}{/[。！？]$/.test(topFailure) ? '' : ' '}{t('aiSettings.notSaved')}</ConnectionAlert>}
      {switchFailed && <ConnectionAlert tone="error">{switchFailed}</ConnectionAlert>}
      {own && (formShown || view.mode === 'system') && <ConnectionAlert tone="done">
        {t(view.mode === 'own' ? 'aiSettings.current' : 'aiSettings.kept', { service, model: own.model, last4: own.key_last4 ?? '' })}
      </ConnectionAlert>}
      {/* A test or apply on its way locks the cards too, as on the voice tab: an apply cannot be thrown away halfway. */}
      <ModeChoice value={selected} systemDisabled={systemOff} busy={stale || switching || (formShown && form.busy)} onChoose={choose} />
    </div>

    {formShown
      ? <div className={styles.columns}>
        <AIConnectionForm
          view={view}
          onApplied={show}
          onDeleted={show}
          onCancel={editing !== null || choosingOwn ? () => { setEditing(null); setChoosingOwn(false); setForm(IDLE) } : undefined}
          onState={setForm}
        />
        <FormSide view={view} form={form} />
      </div>
      : view.mode === 'own' && own
        ? <div className={styles.stack}>
          {ownUsage && share !== null && remaining <= 0 && <ConnectionAlert tone="error">
            {t('aiSettings.noQuota')} <TopUp adapter={own.adapter} />
          </ConnectionAlert>}
          {ownUsage && share !== null && remaining > 0 && share > 0.9 && <ConnectionAlert tone="warning">
            {t('aiSettings.lowQuota', { amount: dollars(remaining), percent: ((remaining / (ownUsage.limit ?? 1)) * 100).toFixed(1), service })}
          </ConnectionAlert>}
          <OwnCard view={view} stale={stale} onReplace={() => setEditing('replace')} />
          {usage && <UsagePanel usage={usage} adapter={own.adapter} onRefresh={loadUsage} />}
        </div>
        : <div className={styles.stack}><SystemCard system={view.system} /></div>}

    {confirmSystem && <Dialog
      title={t('aiSettings.confirmSystemTitle')}
      onClose={() => setConfirmSystem(false)}
      footer={<>
        <Button variant="outline" onClick={() => setConfirmSystem(false)}>{t('aiSettings.cancel')}</Button>
        <Button variant="primary" data-autofocus onClick={() => { void switchTo('system') }}>{t('aiSettings.confirm')}</Button>
      </>}
    >
      <div className={styles.dialogBody}>
        <p className={styles.dialogStrong}>{t('aiSettings.confirmSystemStrong')}</p>
        <p>{t('aiSettings.confirmSystemBody')}</p>
      </div>
    </Dialog>}
    {confirmDiscard && <DiscardSetupDialog onKeep={() => setConfirmDiscard(false)} onDiscard={discardSetup} />}
    {confirmOwn && <Dialog
      title={t('aiSettings.confirmOwnTitle')}
      onClose={() => setConfirmOwn(false)}
      footer={<>
        <Button variant="outline" onClick={() => setConfirmOwn(false)}>{t('aiSettings.cancel')}</Button>
        <Button variant="primary" data-autofocus onClick={continueToOwn}>{t('aiSettings.confirm')}</Button>
      </>}
    >
      <div className={styles.dialogBody}>
        <p className={styles.dialogStrong}>{t('aiSettings.confirmOwnStrong')}</p>
        <p>{t('aiSettings.confirmOwnBody')}</p>
      </div>
    </Dialog>}
    </>}
  </main>
}

function TopUp({ adapter, short }: { adapter: string; short?: boolean }) {
  const { t } = useT('teach')
  const serviceName = useServiceName()
  if (!CONSOLES[adapter]) return null
  return <a className={styles.link} href={CONSOLES[adapter]} target="_blank" rel="noreferrer">
    {short ? t('aiSettings.topUpShort') : t('aiSettings.topUp', { service: serviceName(adapter) })}
  </a>
}

/**
 * A01、B06：目前使用中的系統提供。說明併在卡片下半段（Fizzy 12/05）：
 * 系統提供時不顯示用量，原本右下的說明卡旁邊只剩空白。
 */
function SystemCard({ system }: { system: AIConnectionView['system'] }) {
  const { t } = useT('teach')
  const { model } = system
  const effort = useEffortText()(system.effort, system.effort_adjustable)
  return <section className={`${styles.card} ${styles.systemCard}`} aria-labelledby="ai-system-title">
    <p className={styles.inUse}>{t('aiSettings.inUse')}</p>
    <h2 id="ai-system-title" className={styles.systemTitle}>{t('aiSettings.systemCardTitle')}</h2>
    <p className={styles.systemModel}><span>{t('aiSettings.systemModel')}</span><b>{model ?? '—'}</b>{effort && <span>{effort}</span>}</p>
    <p className={styles.meta}>{t('aiSettings.systemManaged')}</p>
    {model !== null && <span className={styles.readyPill}>●  {t('aiSettings.systemReady')}</span>}
    <div className={styles.systemExplain}>
      <h3 className={styles.systemExplainTitle}>{t('aiSettings.explainTitle')}</h3>
      <p className={styles.sideText}>{t('aiSettings.explainBody')}</p>
    </div>
  </section>
}

/** A08：已連線的自己的金鑰。 */
function OwnCard({ view, stale, onReplace }: { view: AIConnectionView; stale: boolean; onReplace: () => void }) {
  const { t } = useT('teach')
  const serviceName = useServiceName()
  const own = view.own!
  const effort = useEffortText()(own.effort, own.effort_adjustable)
  return <section className={`${styles.card} ${styles.ownCard}`} aria-labelledby="ai-own-title">
    <div className={styles.cardHead}>
      <h2 id="ai-own-title" className={styles.cardTitle}>{t('aiSettings.ownCardTitle')}</h2>
      <Button variant="outline" disabled={stale} onClick={onReplace}>{t('aiSettings.replace')}</Button>
    </div>
    <dl className={styles.facts}>
      <div><dt>{t('aiSettings.service')}</dt><dd>{serviceName(own.adapter)}</dd></div>
      <div><dt>{t('aiSettings.model')}</dt><dd>{own.model}</dd>{effort && <span className={styles.small}>{effort}</span>}</div>
      <div><dt>{t('aiSettings.key')}</dt><dd>{`•••• •••• ${own.key_last4 ?? ''}`}</dd><span className={styles.small}>{t('aiSettings.encrypted')}</span></div>
    </dl>
    <div className={styles.cardFoot}>
      <p className={styles.status} data-ok={own.key_usable}>{'●  '}{t(own.key_usable ? 'aiSettings.connected' : 'aiSettings.keyBroken')}</p>
    </div>
  </section>
}

/** 說明卡：預設和左邊表單一樣高（A02–A07）；失敗時的卡片（A10–A12）只有自己的高度，compact 就跟內容一樣高。 */
function SideCard({ title, tone, fit, compact, children }: { title: string; tone?: 'soft'; fit?: boolean; compact?: boolean; children: ReactNode }) {
  return <aside className={`${styles.card} ${styles.side}`} data-tone={tone} data-fit={fit} data-compact={compact}>
    <h2 className={styles.sideTitle}>{title}</h2>
    {children}
  </aside>
}

/** 表單右側的說明卡：失敗時換成對應的那張（A10 額度、A11 金鑰、A12 連不上），自訂相容服務用 B03 那兩張。 */
function FormSide({ view, form }: { view: AIConnectionView; form: FormState }) {
  const { t } = useT('teach')
  const serviceName = useServiceName()
  const service = serviceName(form.adapter)
  const fromSystem = view.mode === 'system'
  const code = form.failure?.code
  if (code === 'AI_CONNECTION_QUOTA') {
    return <SideCard title={t('aiSettings.quotaTitle')} fit>
      <p className={styles.sideText}>{t(fromSystem ? 'aiSettings.quotaBody' : 'aiSettings.quotaBodyOwn')}</p>
      <span className={styles.sideFoot}><TopUp adapter={form.adapter} short /></span>
    </SideCard>
  }
  if (code === 'AI_CONNECTION_KEY_INVALID') {
    return <SideCard title={t('aiSettings.keySourceTitle')} fit>
      <p className={styles.sideText}>{t('aiSettings.keySourceBody', { service })}</p>
      {KEY_PAGES[form.adapter] && <span className={styles.sideFoot}>
        <a className={styles.link} href={KEY_PAGES[form.adapter]} target="_blank" rel="noreferrer">{t('aiSettings.keyPage')}</a>
      </span>}
    </SideCard>
  }
  if (code === 'AI_CONNECTION_UNREACHABLE' || code === 'AI_CONNECTION_TIMEOUT') {
    return <SideCard title={t('aiSettings.offlineTitle')} fit>
      <p className={styles.sideText}>{t(fromSystem ? 'aiSettings.offlineBody' : 'aiSettings.offlineBodyOwn')}</p>
    </SideCard>
  }
  if (form.adapter === COMPATIBLE) {
    return <div className={styles.stack}>
      <SideCard title={t('aiSettings.compatibleTitle')}>
        <p className={styles.sideText}>{t('aiSettings.compatibleBody')}</p>
        <p className={`${styles.sideFoot} ${styles.sideStrong}`}>{t('aiSettings.noBalance')}</p>
      </SideCard>
      <SideCard title={t('aiSettings.sharedTitle')} tone="soft"><p className={styles.sideText}>{t('aiSettings.sharedBody')}</p></SideCard>
    </div>
  }
  const keyPage = KEY_PAGES[form.adapter]
    && <a className={styles.link} href={KEY_PAGES[form.adapter]} target="_blank" rel="noreferrer">{t('aiSettings.getKeyShort')}</a>
  // 第一次設定時只說金鑰從哪裡來；怎麼填，左邊的表單自己會說
  if (!view.own) return <SideCard title={t('aiSettings.keyLabel')} compact>
    <p className={styles.sideText}>{form.busy ? t('aiSettings.testingNote') : !form.adapter ? t('aiSettings.keyAfterService') : keyPage}</p>
  </SideCard>
  return <SideCard title={t('aiSettings.replaceTitle')}>
    <p className={styles.sideText}>{t('aiSettings.replaceBody')}</p>
    {form.busy
      ? <div className={styles.sideFoot}><p className={styles.testingNote}>{t('aiSettings.testingNote')}</p></div>
      : !form.adapter
        ? <p className={`${styles.sideFoot} ${styles.sideHint}`}>{t('aiSettings.keyAfterService')}</p>
        : keyPage && <p className={`${styles.sideFoot} ${styles.sideHint}`}>{keyPage}</p>}
  </SideCard>
}
