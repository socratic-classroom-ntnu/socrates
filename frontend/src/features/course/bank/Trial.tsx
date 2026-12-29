import { createContext, useContext, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError, typedApi } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { errorMessage } from '../../../i18n/errors'
import { formatDateTime } from '../../../i18n/format'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { TrialIcon } from './icons'
import { sameAsMine } from './sameQuestion'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import styles from './Trial.module.css'

type TrialRecord = components['schemas']['TrialRecord']

/**
 * 先試一次（題庫 3/3）：「先試一次」按鈕和「你試過這題 N 次」那一行，題庫商店、個人題庫、
 * 挑選視窗和新增活動頁共用。試答頁在 TrialPage.tsx。
 */

/** 用什麼內容試：題庫商店的題目、個人題庫的題目（這兩種記試答紀錄），或新增活動頁還沒存的兩欄（不記）。 */
export type TrialSource =
  | { kind: 'topic'; id: string }
  | { kind: 'bankItem'; id: string }
  | { kind: 'typed'; title: string; scenario: string; materialIds?: string[] }

/**
 * 離開這一頁去試答之前要先做完的事。新增活動頁放「把表單寫進本機暫存」，
 * 從它打開的挑選視窗也拿得到（React context 跨過 portal）。
 */
const BeforeTrial = createContext<() => Promise<void>>(async () => {})
export const BeforeTrialProvider = BeforeTrial.Provider

/** 回到原頁時帶的 navigation state：新增活動頁看到它就直接用本機暫存、不問要不要恢復。 */
export type FromTrialState = { fromTrial: true }

export function trialPath(trialId: string, returnTo: string, record = false): string {
  const query = new URLSearchParams({ returnTo })
  if (record) query.set('record', '1')
  return `/teach/trials/${encodeURIComponent(trialId)}?${query.toString()}`
}

function body(source: TrialSource) {
  if (source.kind === 'topic') return { topic_id: source.id }
  if (source.kind === 'bankItem') return { bank_item_id: source.id }
  // 新增活動頁的「給學生看的資料」：試答的「老師的資料」
  return source.materialIds?.length
    ? { title: source.title, scenario: source.scenario, material_ids: source.materialIds }
    : { title: source.title, scenario: source.scenario }
}

/** 開一場試答（同一題還沒聊完就接回那一場）再換到試答頁；開好之前不能再按，按鈕寫「準備中」（題目要先翻成老師的語言時會等一下）。錯誤由用的地方決定放哪（TrialError）。
 * beforeLeave：提供 BeforeTrialProvider 的那一頁自己的按鈕不在 provider 裡面，直接傳進來。
 * prepare：送出試答之前先做完、回傳真正要試的內容（新增活動頁要先等上傳中的附件回來，
 * 換上最新的清單；等到離頁才等就太晚，試答已經用舊清單開好了）。 */
export function useTrialStart(beforeLeaveHere?: () => Promise<void>, prepare?: (source: TrialSource) => Promise<TrialSource>) {
  const navigate = useNavigate()
  const location = useLocation()
  const fromContext = useContext(BeforeTrial)
  const beforeLeave = beforeLeaveHere ?? fromContext
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  // 每次開始、取消、離開這一頁都加一：等 prepare 的時候老師按了取消或已經走了，
  // 回來的那一次就不能再開試答、也不能把頁面帶走
  const attempt = useRef(0)
  useEffect(() => () => { attempt.current += 1 }, [])
  async function start(source: TrialSource) {
    if (busy) return
    const mine = ++attempt.current
    const current = () => attempt.current === mine
    setBusy(true)
    setError(null)
    try {
      const ready = prepare ? await prepare(source) : source
      if (!current()) return
      const started = await typedApi('/solo/trials', 'POST', { body: body(ready) })
      if (!current()) return
      await beforeLeave()
      if (!current()) return
      navigate(trialPath(started.trial_id, location.pathname + location.search), { state: { resumed: started.resumed } })
    } catch (failure) {
      if (!current()) return
      setError(failure)
      setBusy(false)
    }
  }
  /** 還在等（例如等上傳中的附件）就放棄這一次：不開試答、不換頁，按鈕恢復可按。 */
  function cancel() {
    attempt.current += 1
    setBusy(false)
  }
  return { start, cancel, busy, error }
}

export type TrialStart = ReturnType<typeof useTrialStart>

export function TrialButton({ trial, source, className }: {
  trial: TrialStart
  /** null：還不能試（新增活動頁的兩欄沒填好），滑過去提示要先填好兩欄 */
  source: TrialSource | null
  className?: string
}) {
  const { t } = useT('teacherBank')
  const blocked = source === null
  const button = <Button
    variant="outline"
    className={`${styles.button}${className ? ` ${className}` : ''}`}
    disabled={blocked || trial.busy}
    aria-busy={trial.busy || undefined}
    onClick={() => { if (source) void trial.start(source) }}
  ><TrialIcon />{t(trial.busy ? 'trial.preparing' : 'trial.start')}</Button>
  // 停用的按鈕收不到滑鼠事件，提示放在外面那一層
  return blocked ? <span className={styles.hintWrap} title={t('trial.needFields')}>{button}</span> : button
}

/** 沒有可用的 AI 連線：說明加上連到 AI 連線設定；其他錯誤照一般的錯誤文字。 */
export function TrialError({ trial, align = 'end' }: {
  trial: TrialStart
  /** end：題庫預覽右上，排在按鈕下面；start：新增活動頁，排在欄位下面 */
  align?: 'start' | 'end'
}) {
  const { t } = useT('teacherBank')
  if (!trial.error) return null
  const unavailable = trial.error instanceof ApiError && trial.error.detail === 'TRIAL_UNAVAILABLE'
  // 沒有連線時只寫一行（元件庫的提示訊息規則）：一句說明，後半是連結
  return <FormError role="alert" className={align === 'end' ? styles.errorEnd : styles.errorStart}>
    {unavailable
      ? <>{t('trial.unavailable')}<Link className={styles.link} to="/teach/ai-settings">{t('trial.settingsLink')}</Link></>
      : errorMessage(t, trial.error)}
  </FormError>
}

/** 題庫預覽右上的「先試一次」，錯誤就排在按鈕下面。 */
export function TrialAction({ source }: { source: TrialSource }) {
  const trial = useTrialStart()
  return <div className={styles.action}>
    <TrialButton trial={trial} source={source} />
    <TrialError trial={trial} />
  </div>
}

/** 這位老師從題庫試過的題目。每次打開頁面重新讀，從試答回來次數就是新的。 */
export function useTrialRecords() {
  return useLocalizedResource<TrialRecord[]>('/solo/trials/records', { keep: true })
}

type TriedQuestion = Parameters<typeof sameAsMine>[0]

/** 這一題的試答紀錄（題目名稱＋情境描述跟原文或老師看到的譯文完全相同就算同一題）；沒試過是 null。 */
export function findTrialRecord(records: TrialRecord[] | null | undefined, item: TriedQuestion): TrialRecord | null {
  const record = records?.find(entry => sameAsMine(item, entry))
  return record && record.count > 0 ? record : null
}

/** 預覽的 note：「你試過這題 N 次（M/D）・看試答紀錄」；沒試過（或還沒讀到）整行不顯示。 */
export function trialNote(records: TrialRecord[] | null | undefined, item: TriedQuestion) {
  const record = findTrialRecord(records, item)
  return record ? <TrialRecordNote record={record} /> : null
}

function TrialRecordNote({ record }: { record: TrialRecord }) {
  const { t, locale } = useT('teacherBank')
  const navigate = useNavigate()
  const location = useLocation()
  const beforeLeave = useContext(BeforeTrial)
  const to = trialPath(record.latest_trial_id, location.pathname + location.search, true)
  async function open(event: MouseEvent<HTMLAnchorElement>) {
    // 新增活動頁打開的挑選視窗：先把表單寫進本機暫存再走
    event.preventDefault()
    await beforeLeave()
    navigate(to)
  }
  return <p className={styles.record}>
    <TrialIcon size={14} />
    <span>{t('trial.record', { count: record.count, date: formatDateTime(record.last_at, locale, 'date') })}</span>
    <Link className={styles.recordLink} to={to} onClick={event => { void open(event) }}>{t('trial.viewRecord')}</Link>
  </p>
}
