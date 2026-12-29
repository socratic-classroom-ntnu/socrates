import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Dialog } from '../../../components/Dialog'
import { typedApi } from '../../../contract/classroomClient'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { SoloDialoguePage, type SoloDialogueFrame } from '../../solo-activity/SoloDialoguePage'
import { trialPath, type FromTrialState } from './Trial'
import { LockIcon } from './icons'
import styles from './TrialPage.module.css'

export const DEFAULT_RETURN = '/teach/bank/store'

/** 只回站內、而且不是另一場試答：以 / 開頭、不是 //、沒有 \。其他的一律回題庫商店。 */
export function safeReturnTo(value: string | null): string {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return DEFAULT_RETURN
  if (value === '/teach/trials' || value.startsWith('/teach/trials/') || value.startsWith('/teach/trials?')) return DEFAULT_RETURN
  return value
}

/**
 * 試答頁（題庫 3/3；Figma 5-1 · 1718-1865）：學生的單人對話畫面，加上「試答」頁首、右上「結束試答」
 * 和左下說明框。?record=1 是看試答紀錄：同一場對話唯讀，右上改「返回」。
 * 結束只是回到原頁，不改變對話，再試同一題就接回這一場；「重新開始」才另開一場。原頁選中的題目在網址上，回去還是同一題。
 */
export function TrialPage() {
  const { t } = useT('teacherBank')
  const navigate = useNavigate()
  const { state } = useLocation()
  const materialsExpired = (state as { materialsExpired?: boolean } | null)?.materialsExpired === true
  const { trialId = '' } = useParams()
  const [params] = useSearchParams()
  const record = params.get('record') === '1'
  const returnTo = safeReturnTo(params.get('returnTo'))
  const leave = () => navigate(returnTo, { state: { fromTrial: true } satisfies FromTrialState })
  const [asking, setAsking] = useState(false)
  const end = <Button variant={record ? 'outline' : 'primary'} className={record ? undefined : styles.end} onClick={leave}>
    {t(record ? 'trial.back' : 'trial.end')}
  </Button>
  const exit = record ? end : <div className={styles.exits}>
    <Button variant="outline" className={styles.restart} onClick={() => setAsking(true)}>{t('trial.restart')}</Button>
    {end}
  </div>

  const frame: SoloDialogueFrame = {
    path: `/solo/trials/${encodeURIComponent(trialId)}${record ? '?record=1' : ''}`,
    still: record,
    heading: view => <>
      <div className={styles.titleRow}>
        <strong>{t('trial.label')} · {view.activity_title}</strong>
        <b className={styles.tag}>{t(record ? 'trial.recordTag' : 'trial.running')}</b>
      </div>
    </>,
    exit,
    boardNote: <p className={styles.boardNote}><LockIcon />{t('trial.boardNote')}</p>,
    aside: <section className={styles.explain} aria-labelledby="trial-explain-title">
      <h2 id="trial-explain-title">{t('trial.explainTitle')}</h2>
      <p>{t('trial.explainPrivate')}</p>
    </section>,
    missing: <>
      <h1>{t('trial.notFound')}</h1>
      <Button variant="outline" onClick={leave}>{t('trial.back')}</Button>
    </>,
    finished: { noSummaryTitle: t('trial.doneNoSummary') },
    resumedNote: t(materialsExpired ? 'trial.materialsExpired' : 'trial.resumed'),
    // 看試答紀錄只是回顧那場對話：不再查一查，也不開資料
    side: !record,
  }
  // 換一場試答（或切換唯讀）就是另一份資料：重新掛上，不沿用上一場的畫面狀態
  return <>
    <SoloDialoguePage key={frame.path} frame={frame} />
    {asking && <RestartDialog
      trialId={trialId}
      onClose={() => setAsking(false)}
      onRestarted={(started, expired) => {
        setAsking(false)
        // 取代這一頁：上一頁回到原頁，不是回到放下的那一場
        // 資料已過期的提示放在接回提示的位置（resumed 讓它顯示，送出第一句後收起）
        navigate(trialPath(started, returnTo), { replace: true, state: expired ? { resumed: true, materialsExpired: true } : null })
      }}
    />}
  </>
}

/** 重新開始之前先確認：新的一場開好後，再按「先試一次」接回的是新的，這一場接不回來。 */
function RestartDialog({ trialId, onClose, onRestarted }: {
  trialId: string
  onClose(): void
  onRestarted(trialId: string, materialsExpired: boolean): void
}) {
  const { t } = useT('teacherBank')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => { open.current = false }
  }, [])
  async function restart() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const started = await typedApi('/solo/trials', 'POST', { body: { restart_of: trialId } })
      if (open.current) onRestarted(started.trial_id, started.materials_expired)
    } catch (failure) {
      if (!open.current) return
      setError(failure)
      setBusy(false)
    }
  }
  return <Dialog
    title={t('trial.restartTitle')}
    onClose={onClose}
    // 伺服器已經在開新的一場，這時關掉會讓老師以為沒有重新開始
    locked={busy}
    footer={<>
      <Button variant="outline" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
      <Button disabled={busy} aria-busy={busy || undefined} onClick={() => { void restart() }}>
        {t(busy ? 'trial.preparing' : 'trial.restart')}
      </Button>
    </>}
  >
    <p>{t('trial.restartBody')}</p>
    {error ? <FormError role="alert">{errorMessage(t, error)}</FormError> : null}
  </Dialog>
}
