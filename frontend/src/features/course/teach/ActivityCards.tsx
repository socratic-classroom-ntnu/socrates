import { Fragment, type MouseEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ApiError, api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useResource, type Resource } from '../../../contract/useResource'
import { Dialog } from '../../../components/Dialog'
import { Menu, type MenuItem } from '../../../components/Menu'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { formatDateTime } from '../../../i18n/format'
import { RereadNotice } from '../../../shared/RereadNotice'
import { nextChange } from '../../../shared/useReloadAt'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink, Chip, ChipGroup, FormError, iconButtonClass, StatusPill } from '../../../ui'
import { OriginalName, shownTitle } from '../reading'
import { ActivityCardStats } from './ActivityCardStats'
import { DeleteActivityDialog } from './DeleteActivityDialog'
import { InviteDialog } from './InviteDialog'
import { prefetchActivityPage } from './prefetchActivityPage'
import { NoReasonsNote } from './NoReasonsNote'
import { dismissPublishing, isRunning, publishActivity, type Publishing, retryReasons, usePublishing } from './publishActivity'

type Card = components['schemas']['ActivityTeacherCard']
type List = components['schemas']['ActivityTeacherList']
type Action = Card['available_actions'][number]
type Filter = 'all' | 'open' | 'upcoming' | 'ended'

const FILTERS: Record<Filter, (status: Card['status']) => boolean> = {
  all: () => true,
  open: status => status === 'open',
  upcoming: status => status === 'draft' || status === 'scheduled',
  ended: status => status === 'ended',
}
const isFilter = (value: string | null): value is Filter => value !== null && value in FILTERS

/** Read a little after the moment itself, so the server's clock is past it too. */
const AFTER_CHANGE_MS = 1000
/** Past it on this clock and the server still has the old status: its clock is behind, look again. */
const CLOCK_BEHIND_MS = 5000
// setTimeout holds a signed 32-bit delay; a later change is read when the page is opened again.
const MAX_TIMER_MS = 2 ** 31 - 1

/** 連點「確認結束」：第一下關掉視窗，第二下落在視窗後面的卡片上，不該因此跳進別的活動。 */
function ignoreSecondClick(event: MouseEvent) {
  if (event.detail > 1) event.preventDefault()
}

type Confirm = { kind: 'end' | 'cancel' | 'delete'; card: Card }

/** T4: filter chips and activity cards; every state change is gated by the card's available_actions. */
export function ActivityCards({
  courseId,
  canCreate,
  resource,
}: {
  courseId: string
  canCreate: boolean
  resource?: Resource<List>
}) {
  const { t, locale } = useT('teach')
  const navigate = useNavigate()
  const fetched = useResource<List>(resource ? null : `/courses/${courseId}/activities?role=teacher`)
  const list = resource ?? fetched
  const [params, setParams] = useSearchParams()
  const raw = params.get('filter')
  const filter: Filter = isFilter(raw) ? raw : 'all'
  const [notice, setNotice] = useState<ReactNode>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [inviting, setInviting] = useState<Card | null>(null)
  // 一張卡同時只送一個動作：連點「開始活動」不會送兩次（ref 擋同一個 tick 內的第二下）
  // 每張卡片各自忙：一張在等 AI 寫理由時，其他卡片照常能用
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set())
  const workingRef = useRef(new Set<string>())
  const publishing = usePublishing()
  const busy = (card: Card) => working.has(card.id) || isRunning(publishing.get(card.id))
  // 發布的結果，不管從這裡還是編輯頁按的：說一次，並換成新的狀態
  useEffect(() => {
    const done = [...publishing].filter(([, item]) => item.courseId === courseId && !isRunning(item))
    if (!done.length) return
    done.forEach(([id]) => dismissPublishing(id))
    void list.reload()
    const told = done.map(([id, item]) => ({ id, item, text: outcome(item) })).filter(({ text }) => text)
    if (told.length) setNotice(told.map(({ id, item, text }, index) => <Fragment key={id}>
      {index > 0 && ' '}{text}
      {item.step === 'noReasons' && <NoReasonsNote why={item.why} onRetry={() => { setNotice(null); void retryReasons(id, item) }} />}
    </Fragment>))
  }, [publishing, courseId])

  // 到了開始或結束的時間就重讀，狀態、按鈕和篩選的數字都照後端的新狀態
  const { data, reload } = list
  useEffect(() => {
    const at = data && nextChange(data.items)
    if (at == null) return
    const left = at * 1000 - Date.now()
    const delay = left > 0 ? left + AFTER_CHANGE_MS : CLOCK_BEHIND_MS
    if (delay > MAX_TIMER_MS) return
    const timer = window.setTimeout(() => { void reload() }, delay)
    return () => window.clearTimeout(timer)
  }, [data, reload])

  /** 發布的結果記的是原文；畫面上跟卡片一樣顯示老師讀的語言 */
  const nameOf = (title: string) => list.data?.items.find(card => card.title === title)?.translated_title ?? title

  function outcome(item: Publishing): string | null {
    if (item.step === 'failed') return t('cards.notPublished', { title: nameOf(item.title), reason: reasonFor(item.error) })
    const told = [
      item.step === 'noReasons' || item.step === 'draftChanged' ? t(`cards.${item.step}`, { title: nameOf(item.title) }) : null,
      item.untranslated ? t('cards.untranslated', { count: item.untranslated }) : null,
      item.translation ? t(`cards.translation.${item.translation}`) : null,
    ].filter(Boolean)
    return told.length ? told.join(' ') : null
  }

  function isStale(error: unknown) {
    return (error instanceof ApiError && error.status === 404) || ['ACTIVITY_ACTION_UNAVAILABLE', 'ACTIVITY_LOCKED', 'EXPANSION_LOCKED'].includes(errorCode(error) ?? '')
  }

  function reasonFor(error: unknown) {
    if (isStale(error)) return t('cards.stale')
    return errorCode(error) === 'ACTIVITY_TIME_INVALID' ? t('cards.timeInvalid') : errorMessage(t, error)
  }

  if (list.loading && !list.data) return <div aria-busy="true" />
  if (!list.data) return <FormError role="alert">{errorMessage(t, list.error)}</FormError>
  if (list.data.items.length === 0) return <EmptyActivities courseId={courseId} canCreate={canCreate} />

  const items = list.data.items
  const when = (seconds: number | null, style: Parameters<typeof formatDateTime>[2]) => seconds === null ? '' : formatDateTime(seconds, locale, style)

  async function failed(error: unknown) {
    if (isStale(error)) await list.reload()
    setNotice(reasonFor(error))
  }

  async function busyWith(card: Card, work: () => Promise<void>) {
    if (list.stale || workingRef.current.has(card.id)) return
    workingRef.current.add(card.id)
    setWorking(new Set(workingRef.current))
    setNotice(null)
    try {
      await work()
    } catch (error) {
      await failed(error)
    } finally {
      workingRef.current.delete(card.id)
      setWorking(new Set(workingRef.current))
    }
  }

  function transition(card: Card, action: 'start_now' | 'end_now') {
    return busyWith(card, async () => {
      await api(`/activities/${card.id}/${action}`, 'POST')
      await list.reload()
    })
  }

  /** 發布和編輯頁一樣：還沒有立場和理由就先請 AI 寫，寫不出來照樣發布。 */
  function publish(card: Card) {
    return busyWith(card, async () => {
      await publishActivity(await api(`/activities/${card.id}`))
    })
  }

  function copy(card: Card) {
    return busyWith(card, async () => {
      const created: components['schemas']['ActivityTeacherView'] = await api(`/activities/${card.id}/copy`, 'POST')
      navigate(`/teach/activities/${created.id}/edit`, { state: { copiedFrom: shownTitle(card) } })
    })
  }

  function menuItems(card: Card): MenuItem[] {
    const can = (action: Action) => card.available_actions.includes(action)
    const editable = can('update') || can('update_details')
    const entry = (key: string, show: boolean, onSelect: () => void): MenuItem[] =>
      show ? [{ key, label: t(`cards.menu.${key}`), onSelect }] : []
    const qr = entry('qr', true, () => setInviting(card))
    const analysis = entry('analysis', true, () => navigate(`/teach/activities/${card.id}/analysis`))
    const edit = entry('edit', editable, () => navigate(`/teach/activities/${card.id}/edit`))
    const duplicate = entry('copy', can('copy'), () => void copy(card))
    const byStatus: Record<Card['status'], MenuItem[]> = {
      open: [...qr, ...analysis, ...edit, ...duplicate, ...entry('endEarly', can('end_now'), () => setConfirm({ kind: 'end', card }))],
      scheduled: [...qr, ...edit, ...entry('cancelSchedule', can('end_now'), () => setConfirm({ kind: 'cancel', card })), ...duplicate],
      draft: [...edit, ...entry('publish', can('publish'), () => void publish(card)), ...duplicate],
      ended: [...analysis, ...duplicate],
    }
    const remove = can('delete') ? [{ key: 'delete', label: t('cards.menu.delete'), danger: true, dividerBefore: true, onSelect: () => setConfirm({ kind: 'delete', card }) }] : []
    return [...byStatus[card.status], ...remove]
  }

  function meta(card: Card) {
    if (card.status === 'draft') return t('cards.draftMeta', { end: when(card.ends_at, 'dateTime') })
    if (card.status === 'scheduled') return t('cards.scheduledMeta', { start: when(card.starts_at, 'weekdayDateTime'), end: when(card.ends_at, 'dateTime') })
    if (card.status === 'open') return t('cards.openMeta', { end: when(card.ends_at, 'weekdayDateTime') })
    return t('cards.endedMeta', { end: when(card.ends_at, 'weekdayDate') })
  }

  const counts = (Object.keys(FILTERS) as Filter[]).map(key => [key, items.filter(card => FILTERS[key](card.status)).length] as const)
  const shown = items.filter(card => FILTERS[filter](card.status))

  return <section className="activity-cards">
    <div className="activity-cards__bar">
      <ChipGroup label={t('cards.filterLabel')}>
        {counts.map(([key, count]) => <Chip key={key} pressed={filter === key}
          onClick={() => setParams(key === 'all' ? {} : { filter: key }, { replace: true })}
        >{t(`cards.filters.${key}`)} {count}</Chip>)}
      </ChipGroup>
      {/* 讀取中的那句放在這一列裡：新的回來、它消失時，下面的卡片不跳動 */}
      {list.stale && !list.error && <RereadNotice error={null} retry={list.reload} />}
      {canCreate && <NewActivityLink courseId={courseId} />}
    </div>
    {/* 上次讀到的卡片先給看；狀態可能變了，新的回來前只能點進頁面，不能動它 */}
    {Boolean(list.stale && list.error) && <RereadNotice error={list.error} retry={list.reload} />}
    {notice && <FormError role="alert">{notice}</FormError>}
    {shown.length === 0 && <p className="activity-cards__none">{t('cards.noMatch')}</p>}
    <div className="activity-cards__list">
      {shown.map(card => <article key={card.id} className={`activity-card activity-card--${card.status}`}
        onPointerEnter={() => prefetchActivityPage(card.id)} onPointerDown={() => prefetchActivityPage(card.id)} onFocus={() => prefetchActivityPage(card.id)}>
        <div className="activity-card__main">
          <div className="activity-card__head">
            <h3><Link className="activity-card__link" to={`/teach/activities/${card.id}`} onClick={ignoreSecondClick}>{shownTitle(card)}</Link></h3>
            <StatusPill tone={card.status} className="activity-card__status">{t(`status.${card.status}`)}</StatusPill>
            {card.has_unpublished_changes && <StatusPill tone="quiet" className="activity-card__status">{t('cards.pending')}</StatusPill>}
          </div>
          <span className="activity-card__meta">{meta(card)}</span>
        </div>
        <div className="activity-card__side">
          <ActivityCardStats enrolled={card.enrolled} started={card.started} done={card.done} />
        </div>
        <div className="activity-card__actions">
          {card.status === 'scheduled' && card.available_actions.includes('start_now') &&
            <Button variant="dark" disabled={list.stale || busy(card)} onClick={() => void transition(card, 'start_now')}>{t('cards.start')}</Button>}
          {publishing.get(card.id)?.step === 'writing' && <span className="activity-card__preparing" role="status">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>
            {t('cards.preparing')}
          </span>}
          <Menu
            label={t('cards.more', { title: shownTitle(card) })}
            trigger={<span aria-hidden="true">⋮</span>}
            items={menuItems(card)}
            align="end"
            triggerClassName={iconButtonClass('quiet')}
            disabled={list.stale || busy(card)}
          />
        </div>
      </article>)}
    </div>
    {confirm?.kind === 'delete' && <DeleteActivityDialog
      title={shownTitle(confirm.card)}
      original={confirm.card.translated_title ? confirm.card.title : null}
      activityId={confirm.card.id}
      onCancel={() => setConfirm(null)}
      onDeleted={() => { setConfirm(null); void list.reload() }}
    />}
    {confirm && confirm.kind !== 'delete' && <Dialog
      title={t(confirm.kind === 'end' ? 'cards.endDialog.title' : 'cards.cancelDialog.title')}
      onClose={() => setConfirm(null)}
      footer={<>
        <Button variant="quiet" onClick={() => setConfirm(null)}>{t('cards.cancel')}</Button>
        <Button variant="primary" onClick={() => { const card = confirm.card; setConfirm(null); void transition(card, 'end_now') }}>
          {t(confirm.kind === 'end' ? 'cards.endDialog.confirm' : 'cards.cancelDialog.confirm')}
        </Button>
      </>}
    >
      <p className="dialog__text">{t(confirm.kind === 'end' ? 'cards.endDialog.body' : 'cards.cancelDialog.body', { title: shownTitle(confirm.card) })}</p>
      <OriginalName original={confirm.card.translated_title ? confirm.card.title : null} />
    </Dialog>}
    {inviting && <InviteDialog
      kind="activity"
      name={shownTitle(inviting)}
      url={`${window.location.origin}/activities/${inviting.id}/join`}
      projectorTo={`/teach/activities/${inviting.id}/projector`}
      onClose={() => setInviting(null)}
    />}
  </section>
}

function EmptyActivities({ courseId, canCreate }: { courseId: string; canCreate: boolean }) {
  const { t } = useT('teach')
  return <section className="teach-empty">
    <span className="teach-empty__icon" aria-hidden="true"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M2 5h7a3 3 0 0 1 3 3v12a2 2 0 0 0-2-2H2zM22 5h-7a3 3 0 0 0-3 3v12a2 2 0 0 1 2-2h8z" /></svg></span>
    <h2>{t('empty.title')}</h2>
    <p>{t('empty.body')}</p>
    {canCreate && <NewActivityLink courseId={courseId} />}
  </section>
}

/**
 * 「+ 新增活動」直接到新增活動頁。原本是下拉（空白活動／從題庫挑選），但新增活動頁右欄已經有
 * 題庫推薦和「查看所有題目」，挑題在那裡做就好，選單只剩一項就不要下拉。
 */
function NewActivityLink({ courseId }: { courseId: string }) {
  const { t } = useT('teach')
  return <ButtonLink variant="primary" to={`/teach/courses/${encodeURIComponent(courseId)}/activities/new`}>
    <span aria-hidden="true">+ </span>{t('empty.newActivity')}
  </ButtonLink>
}
