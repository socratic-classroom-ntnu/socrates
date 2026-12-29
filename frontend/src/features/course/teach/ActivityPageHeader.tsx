import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { Dialog } from '../../../components/Dialog'
import { errorMessage } from '../../../i18n/errors'
import { formatDateTime } from '../../../i18n/format'
import { RereadNotice } from '../../../shared/RereadNotice'
import { useReloadAt } from '../../../shared/useReloadAt'
import { useT } from '../../../i18n/useT'
import { Button, FormError, StatusPill } from '../../../ui'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { OriginalName } from '../reading'
import { useShownName } from './transcript/translation'
import { InviteDialog } from './InviteDialog'
import { prefetchActivityPage } from './prefetchActivityPage'

type Activity = Pick<components['schemas']['SoloActivityProgressView'],
  'activity_id' | 'title' | 'course_id' | 'course_name' | 'original_title' | 'original_course_name' | 'status' | 'ends_at'>
type ActivityView = components['schemas']['ActivityTeacherView']

export function ActivityPageHeader({ activity, current, onEnded }: {
  activity: Activity
  current: 'live' | 'analysis'
  onEnded(): Promise<void> | void
}) {
  const { t, locale } = useT('teach')
  const shownName = useShownName()
  const title = shownName(activity.title, activity.original_title)
  const course = shownName(activity.course_name, activity.original_course_name)
  const detail = useLocalizedResource<ActivityView>(`/activities/${activity.activity_id}`, { keep: true })
  // 時間到自己結束時，按鈕要跟著狀態一起換：兩份資料都重讀
  const reloadDetail = detail.reload
  useReloadAt(activity.status === 'open' ? activity.ends_at : null, onEnded)
  const read = useRef(activity.status)
  useEffect(() => {
    if (read.current === activity.status) return
    read.current = activity.status
    void reloadDetail()
  }, [activity.status, reloadDetail])
  const [inviting, setInviting] = useState(false)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  // 結束後不再更新：跟課程頁的卡片一樣只寫哪天結束
  const meta = activity.status === 'ended'
    ? activity.ends_at === null ? '' : t('cards.endedMeta', { end: formatDateTime(activity.ends_at, locale, 'weekdayDate') })
    : activity.ends_at === null ? t('live.metaNoEnd')
    : t('live.meta', { end: formatDateTime(activity.ends_at, locale, 'weekdayDateTime') })
  const canEnd = detail.data?.available_actions.includes('end_now') ?? false

  async function endActivity() {
    if (working || detail.stale) return
    setConfirmEnd(false)
    setWorking(true)
    setNotice(null)
    try {
      await api(`/activities/${activity.activity_id}/end_now`, 'POST')
      await Promise.all([detail.reload(), onEnded()])
    } catch (error) {
      setNotice(errorMessage(t, error))
    } finally {
      setWorking(false)
    }
  }

  return <>
    <header className="teach-head teacher-live__head">
      <div className="teach-head__title">
        <nav className="teach-head__crumb" aria-label={t('live.breadcrumbLabel')}>
          <Link to={`/teach/courses/${activity.course_id}`}>{t('course.breadcrumb')}</Link>
          <span aria-hidden="true"> / </span>
          <span lang={course.lang}>{course.text}</span>
        </nav>
        <div className="teacher-live__title-row">
          <h1 lang={title.lang}>{title.text}</h1>
          <StatusPill tone={activity.status}>{t(`status.${activity.status}`)}</StatusPill>
        </div>
        <span className="teach-head__meta">{meta}</span>
      </div>
      <div className="teacher-live__actions">
        <Button variant="quiet" onClick={() => setInviting(true)}>{t('live.qr')}</Button>
        {canEnd && <Button variant="dark" disabled={working || detail.stale} onClick={() => setConfirmEnd(true)}>{t('live.endEarly')}</Button>}
      </div>
    </header>

    <nav className="teach-tabs" aria-label={t('live.tabsLabel')}>
      <Link to={`/teach/activities/${activity.activity_id}`} aria-current={current === 'live' ? 'page' : undefined}
        onPointerEnter={() => prefetchActivityPage(activity.activity_id, 'live')} onPointerDown={() => prefetchActivityPage(activity.activity_id, 'live')} onFocus={() => prefetchActivityPage(activity.activity_id, 'live')}>{t('live.tabs.live')}</Link>
      <Link to={`/teach/activities/${activity.activity_id}/analysis`} aria-current={current === 'analysis' ? 'page' : undefined}
        onPointerEnter={() => prefetchActivityPage(activity.activity_id, 'analysis')} onPointerDown={() => prefetchActivityPage(activity.activity_id, 'analysis')} onFocus={() => prefetchActivityPage(activity.activity_id, 'analysis')}>{t('live.tabs.analysis')}</Link>
    </nav>

    {detail.stale && Boolean(detail.error) && <RereadNotice error={detail.error} retry={detail.reload} />}
    {notice && <FormError role="alert">{notice}</FormError>}

    {inviting && <InviteDialog
      kind="activity"
      name={activity.title}
      url={`${window.location.origin}/activities/${activity.activity_id}/join`}
      projectorTo={`/teach/activities/${activity.activity_id}/projector`}
      onClose={() => setInviting(false)}
    />}

    {confirmEnd && <Dialog
      title={t('live.endDialog.title')}
      onClose={() => setConfirmEnd(false)}
      footer={<>
        <Button variant="quiet" onClick={() => setConfirmEnd(false)}>{t('live.endDialog.cancel')}</Button>
        <Button variant="primary" onClick={() => void endActivity()}>{t('live.endDialog.confirm')}</Button>
      </>}
    ><p className="dialog__text">{t('live.endDialog.body', { title: activity.title })}</p>
      <OriginalName original={detail.data?.translated_title ? detail.data.draft.title : null} /></Dialog>}
  </>
}
