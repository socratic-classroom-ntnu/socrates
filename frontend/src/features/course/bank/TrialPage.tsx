import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useT } from '../../../i18n/useT'
import { Button } from '../../../ui'
import { SoloDialoguePage, type SoloDialogueFrame } from '../../solo-activity/SoloDialoguePage'
import type { FromTrialState } from './Trial'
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
 * 結束只是回到原頁，不改變對話；原頁選中的題目在網址上，回去還是同一題。
 */
export function TrialPage() {
  const { t } = useT('teacherBank')
  const navigate = useNavigate()
  const { trialId = '' } = useParams()
  const [params] = useSearchParams()
  const record = params.get('record') === '1'
  const returnTo = safeReturnTo(params.get('returnTo'))
  const leave = () => navigate(returnTo, { state: { fromTrial: true } satisfies FromTrialState })
  const exit = <Button variant={record ? 'outline' : 'primary'} className={record ? undefined : styles.end} onClick={leave}>
    {t(record ? 'trial.back' : 'trial.end')}
  </Button>

  const frame: SoloDialogueFrame = {
    path: `/solo/trials/${encodeURIComponent(trialId)}${record ? '?record=1' : ''}`,
    still: record,
    heading: view => <>
      <div className={styles.titleRow}>
        <strong>{t('trial.label')} · {view.activity_title}</strong>
        <b className={styles.tag}>{t(record ? 'trial.recordTag' : 'trial.running')}</b>
      </div>
      <p className={styles.subtitle}>{t('trial.subtitle')}</p>
    </>,
    exit,
    boardNote: <p className={styles.boardNote}><LockIcon />{t('trial.boardNote')}</p>,
    aside: <section className={styles.explain} aria-labelledby="trial-explain-title">
      <h2 id="trial-explain-title">{t('trial.explainTitle')}</h2>
      <p>{t('trial.explainMethod')}</p>
      <p>{t('trial.explainPrivate')}</p>
    </section>,
    missing: <>
      <h1>{t('trial.notFound')}</h1>
      <Button variant="outline" onClick={leave}>{t('trial.back')}</Button>
    </>,
    finished: { noSummaryTitle: t('trial.doneNoSummary') },
  }
  // 換一場試答（或切換唯讀）就是另一份資料：重新掛上，不沿用上一場的畫面狀態
  return <SoloDialoguePage key={frame.path} frame={frame} />
}
