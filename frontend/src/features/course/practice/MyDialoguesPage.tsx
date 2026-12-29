import { type ReactNode, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, api, typedApi } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useResource } from '../../../contract/useResource'
import { errorMessage } from '../../../i18n/errors'
import { formatDateTime } from '../../../i18n/format'
import { useT } from '../../../i18n/useT'
import { RereadNotice } from '../../../shared/RereadNotice'
import { useIsPhone } from '../../../shared/useIsPhone'
import { Button, ButtonLink, Chip, ChipGroup, FormError, iconButtonClass } from '../../../ui'
import { Dialog } from '../../../components/Dialog'
import { Menu } from '../../../components/Menu'
import { useAuth } from '../../auth/AuthContext'
import { useBankTopics } from '../bank/useLocalized'
import { JoinCodeForm } from '../home/JoinCodeForm'
import { TopicPicker } from './TopicPicker'
import styles from './MyDialogues.module.css'

export type Topic = components['schemas']['PracticeTopic']
export type Dialogue = components['schemas']['PracticeDialogue']
type PracticeList = components['schemas']['PracticeList']

// 訪客註冊升級頁由免註冊需求做（這裡只連過去）
const GUEST_REGISTER = '/guest/register'
// 「還可以聊這些」在電腦上只放兩張，其餘從「看全部題目」挑（畫布 MyDialogList）
const DESKTOP_MORE = 2
// 手機的「還可以聊這些」最多放幾張推薦題；題庫比這多時，每次進頁面隨機換一批。
// 第一次進來和訪客則照題庫順序列出全部推薦題，六題裡沒有想聊的也能往下找
const FEATURED = 6

/** Up to `count` topics picked at random, kept in bank order; all of them when they fit. */
function pickFeatured(topics: Topic[], count: number): Topic[] {
  if (topics.length <= count) return topics
  const indexes = topics.map((_, index) => index)
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(Math.random() * (indexes.length - i))
    ;[indexes[i], indexes[j]] = [indexes[j], indexes[i]]
  }
  return indexes.slice(0, count).sort((a, b) => a - b).map(index => topics[index])
}

/**
 * 學生「我的練習」（spec §10 M15、M17、M19；畫布 MyDialogFirst／List／Quota／Guest＋Phone）。
 * 卡片的狀態（練習中／已完成）由後端給，前端不從作答狀態推導。
 */
export function MyDialoguesPage() {
  const { t } = useT('practice')
  const { account } = useAuth()
  const phone = useIsPhone()
  const navigate = useNavigate()
  const guest = account?.kind === 'guest'
  const bank = useBankTopics()
  const list = useResource<PracticeList>(guest ? null : '/solo/practice', { keep: true })
  // 上次讀到的清單：次數、對話可能已經變了，新的回來前不能開始、接著聊或刪除
  const stale = Boolean(list.stale)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [deleteFailed, setDeleteFailed] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<Dialogue | null>(null)
  const deleting = useRef(new Set<string>())
  const [deletingIds, setDeletingIds] = useState<ReadonlySet<string>>(new Set())
  const [removedIds, setRemovedIds] = useState<ReadonlySet<string>>(new Set())

  async function remove(attemptId: string) {
    if (deleting.current.has(attemptId)) return
    deleting.current.add(attemptId)
    setDeletingIds(new Set(deleting.current))
    setDeleteFailed(false)
    try {
      await typedApi('/solo/practice/{attempt_id}', 'DELETE', { path: { attempt_id: attemptId } })
    } catch {
      setDeleteFailed(true)
      return
    } finally {
      deleting.current.delete(attemptId)
      setDeletingIds(new Set(deleting.current))
    }
    setRemovedIds(previous => new Set(previous).add(attemptId))
    await list.reload()
  }

  async function start(topic: Topic) {
    setBusy(true)
    setError(null)
    try {
      const started = await api('/solo/practice', 'POST', { bank_item_id: topic.id })
      navigate(`/learn/activities/${started.activity_id}/dialogue`, { state: { resumed: started.resumed } })
    } catch (failure) {
      setPicking(false)
      // 次數剛好用完：重讀額度，畫面上的提示會說明；其他錯誤直接說
      if (failure instanceof ApiError && failure.detail === 'PRACTICE_DAILY_LIMIT') await list.reload()
      else setError(failure)
    } finally {
      setBusy(false)
    }
  }

  // 卡片只放推薦題；「看全部題目」的挑題視窗列整個題庫
  const allTopics = bank.data ?? []
  // Kept while the bank is the same, so the random picks below hold for the whole visit.
  const topics = useMemo(() => (bank.data ?? []).filter(topic => topic.recommended), [bank.data])
  // 題庫和列表都要回來才畫；任一支失敗就說沒載入成功，不留一片空白
  const data = useMemo(() => list.data && {
    ...list.data,
    dialogues: list.data.dialogues.filter(dialogue => !removedIds.has(dialogue.attempt_id)),
  }, [list.data, removedIds])
  const loading = (bank.loading && !bank.data) || (!guest && list.loading && !list.data)
  const failed = !loading && (!bank.data || (!guest && !list.data))

  return <main className={styles.page + (phone ? ' ' + styles.phone : '')}>
    <h1 className={styles.title}>{t('title')}</h1>
    {phone && <JoinCodeForm variant="phone" />}
    {/* 載入中這句放在忙碌區塊外：aria-busy 裡的內容報讀器會先不念，status 才會主動播報 */}
    {loading && <p role="status" className="sr-only">{t('loading')}</p>}
    <section className={styles.panel} aria-label={t('title')} aria-busy={loading}>
      {stale && <RereadNotice error={list.error} retry={list.reload} />}
      {guest
        ? <GuestView topics={topics} loading={loading} failed={failed} />
        : <>
          {loading && <LoadingCards />}
          {failed && <FormError role="alert">{t('loadFailed')}</FormError>}
          {!loading && !failed && data && (data.dialogues.length === 0
            ? <FirstTime topics={topics} quota={data.quota} busy={busy || stale} onStart={start}
                onPick={allTopics.length > topics.length ? () => setPicking(true) : undefined} stale={stale} />
            : <WithDialogues data={data} topics={topics} phone={phone} busy={busy} stale={stale} onStart={start}
                onPick={() => setPicking(true)} deletingIds={deletingIds} onRemove={setPendingDelete} />)}
          {deleteFailed && <FormError role="alert">{t('deleteFailed')}</FormError>}
          {data && !stale && list.error !== null && <FormError role="alert">{t('refreshFailed')}</FormError>}
        </>}
    </section>
    {/* 開始失敗跳提示：放在卡片下面的話，題目一多就要往下捲才看得到（回饋：沒有系統 AI 金鑰時像是沒反應） */}
    {error !== null && <Dialog
      title={t('startFailed.title')}
      onClose={() => setError(null)}
      footer={<Button variant="primary" data-autofocus onClick={() => setError(null)}>{t('startFailed.ok')}</Button>}
    >
      <p className="dialog__text">{errorMessage(t, error)}</p>
    </Dialog>}
    {pendingDelete && <Dialog
      title={t('deleteDialog.title')}
      tone="danger"
      onClose={() => setPendingDelete(null)}
      footer={<>
        <Button variant="quiet" data-autofocus onClick={() => setPendingDelete(null)}>{t('cancel')}</Button>
        <Button variant="danger" onClick={() => {
          setPendingDelete(null)
          void remove(pendingDelete.attempt_id)
        }}>{t('deleteDialog.confirm')}</Button>
      </>}
    >
      <p className="dialog__question">{t('deleteDialog.question', { title: pendingDelete.title })}</p>
      <p className="dialog__text">{t('deleteDialog.body')}</p>
    </Dialog>}
    {picking && data && <TopicPicker
      topics={allTopics}
      dialogues={data.dialogues}
      remaining={data.quota.remaining}
      phone={phone}
      busy={busy || stale}
      onStart={start}
      onClose={() => setPicking(false)}
    />}
  </main>
}

function FirstTime({ topics, quota, busy, stale, onStart, onPick }: {
  topics: Topic[]; quota: PracticeList['quota']; busy: boolean; stale: boolean; onStart(topic: Topic): void; onPick?(): void
}) {
  const { t } = useT('practice')
  return <>
    <div className={styles.board}>
      <span className={styles.seal} aria-hidden="true">問</span>
      <h2>{t('start')}</h2>
    </div>
    {quota.remaining <= 0 && <p role="status" className={styles.quota}>{t('quotaUsed', { limit: quota.limit })}</p>}
    {onPick && <Button variant="quiet" className={styles.pickAll} disabled={stale || quota.remaining <= 0} aria-haspopup="dialog" onClick={onPick}>{t('seeAll')}</Button>}
    <div className={styles.grid}>
      {topics.map(topic => <TopicCard key={topic.id} topic={topic} state={quota.remaining > 0 ? 'open' : 'tomorrow'} busy={busy} onStart={onStart} />)}
    </div>
  </>
}

type StatusFilter = 'all' | Dialogue['status']
type CategoryFilter = 'all' | Topic['category']
type TimeFilter = 'any' | 'last7' | 'last30' | 'custom'
type Order = 'newest' | 'oldest'
const STATUSES: StatusFilter[] = ['all', 'in_progress', 'completed']
const STATUS_LABEL = { all: 'filter.all', in_progress: 'inProgress', completed: 'completed' } as const
const CATEGORIES: CategoryFilter[] = ['all', 'life', 'honesty', 'self', 'tech']
const TIMES: TimeFilter[] = ['any', 'last7', 'last30', 'custom']
const ORDERS: Order[] = ['newest', 'oldest']

/** The reader's own calendar day, as the `yyyy-mm-dd` a date input gives. */
function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** First day of the last `days` calendar days; today is one of them. */
function firstDayOfLast(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - (days - 1))
  return localDay(date)
}

/**
 * 「最近的練習」的篩選與排序（使用者回饋 fb009）：狀態、標籤、開始日期，依開始時間新到舊或舊到新。
 * 全部在前端做；後端一次給齊這個學生的練習對話。
 */
function useDialogueFilter(dialogues: Dialogue[]) {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [time, setTime] = useState<TimeFilter>('any')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo] = useState('')
  const [order, setOrder] = useState<Order>('newest')
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLDivElement>(null)
  const from = time === 'last7' ? firstDayOfLast(7) : time === 'last30' ? firstDayOfLast(30) : time === 'custom' ? customFrom : ''
  const to = time === 'custom' ? customTo : ''
  // 狀態按鈕上的數字要跟著標籤和時間變，所以先算出不看狀態的結果
  const matching = useMemo(() => dialogues
    .filter(dialogue => category === 'all' || dialogue.category === category)
    .filter(dialogue => {
      const day = localDay(new Date(dialogue.created_at * 1000))
      return (!from || day >= from) && (!to || day <= to)
    })
    .sort((a, b) => order === 'newest' ? b.created_at - a.created_at : a.created_at - b.created_at),
  [dialogues, category, from, to, order])
  const withStatus = (value: StatusFilter) => value === 'all' ? matching : matching.filter(dialogue => dialogue.status === value)
  // 選了「自訂日期」但還沒填日期，等於沒有套用
  const applied = (category !== 'all' ? 1 : 0) + (from || to ? 1 : 0)
  const active = status !== 'all' || applied > 0
  function clear() {
    setStatus('all'); setCategory('all'); setTime('any'); setCustomFrom(''); setCustomTo('')
    // 「清除篩選」按完就消失，焦點回到「篩選」按鈕，鍵盤才不會跳回頁首
    toggle.current?.querySelector('button')?.focus()
  }
  return {
    shown: withStatus(status), countOf: (value: StatusFilter) => withStatus(value).length, applied, active, clear, open, setOpen, toggle,
    status, setStatus, category, setCategory, time, setTime, customFrom, setCustomFrom, customTo, setCustomTo, order, setOrder,
  }
}

/** 面板裡的一組選項；下面的 children 是跟著這組的欄位（自訂日期） */
function FilterOptions<T extends string>({ label, options, value, labelOf, onChange, children }: {
  label: string; options: T[]; value: T; labelOf(option: T): string; onChange(option: NoInfer<T>): void; children?: ReactNode
}) {
  return <div className={styles.filterRow}>
    <span className={styles.filterLabel} aria-hidden="true">{label}</span>
    <div className={styles.filterChoices}>
      <ChipGroup label={label}>
        {options.map(option => <Chip key={option} className={styles.option} pressed={value === option} onClick={() => onChange(option)}>{labelOf(option)}</Chip>)}
      </ChipGroup>
      {children}
    </div>
  </div>
}

function DialogueFilters({ filter, total }: { filter: ReturnType<typeof useDialogueFilter>; total: number }) {
  const { t } = useT('practice')
  const { open, setOpen, toggle } = filter
  const panelId = useId()
  const shown = t('filter.shown', { shown: filter.shown.length, total })
  return <div className={styles.filters} role="group" aria-label={t('filter.label')}>
    <div className={styles.filterBar}>
      <ChipGroup label={t('filter.status')} className={styles.segments}>
        {STATUSES.map(status => <Chip key={status} className={styles.segment} pressed={filter.status === status} onClick={() => filter.setStatus(status)}>
          {t(STATUS_LABEL[status])} <span className={styles.segmentCount}>{filter.countOf(status)}</span>
        </Chip>)}
      </ChipGroup>
      <div ref={toggle} className={styles.filterToggleBox}>
        <Button variant="quiet" className={styles.filterToggle + (filter.applied > 0 ? ' ' + styles.filterApplied : '')}
          aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}
          aria-label={filter.applied > 0 ? t('filter.toggleApplied', { count: filter.applied }) : undefined}>
          <span>{t('filter.toggle')}{filter.applied > 0 && ` ${filter.applied}`}</span>
          <svg className={styles.chevron} width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" /></svg>
        </Button>
      </div>
    </div>
    {/* 在面板外：面板收著時按狀態按鈕，報讀器也聽得到結果。面板裡看得到的那一句就不再唸一次 */}
    <p role="status" className={styles.srOnly}>{shown}</p>
    <div id={panelId} className={styles.filterPanel} hidden={!open}>
      <FilterOptions label={t('filter.category')} options={CATEGORIES} value={filter.category} onChange={filter.setCategory}
        labelOf={category => category === 'all' ? t('filter.allTags') : t(`category.${category}`)} />
      <FilterOptions label={t('filter.time')} options={TIMES} value={filter.time} onChange={filter.setTime} labelOf={time => t(`filter.${time}`)}>
        {filter.time === 'custom' && <div className={styles.dates}>
          <label className={styles.dateField}>{t('filter.from')}
            <input type="date" value={filter.customFrom} max={filter.customTo || undefined} onChange={event => filter.setCustomFrom(event.target.value)} />
          </label>
          <label className={styles.dateField}>{t('filter.to')}
            <input type="date" value={filter.customTo} min={filter.customFrom || undefined} onChange={event => filter.setCustomTo(event.target.value)} />
          </label>
        </div>}
      </FilterOptions>
      <FilterOptions label={t('filter.order')} options={ORDERS} value={filter.order} onChange={filter.setOrder} labelOf={order => t(`filter.${order}`)} />
      <div className={styles.filterFoot}>
        <p aria-hidden="true" className={styles.filterCount}>{shown}</p>
        {filter.active && <button type="button" className={styles.linkButton} onClick={filter.clear}>{t('filter.clear')}</button>}
      </div>
    </div>
  </div>
}

function WithDialogues({ data, topics, phone, busy, stale, onStart, onPick, deletingIds, onRemove }: {
  data: PracticeList; topics: Topic[]; phone: boolean; busy: boolean; stale: boolean; onStart(topic: Topic): void; onPick(): void
  deletingIds: ReadonlySet<string>; onRemove(dialogue: Dialogue): void
}) {
  const { t } = useT('practice')
  const { quota, dialogues } = data
  // M17：只列還沒做答過的題目；手機一次抽好，不在每次重畫時換題
  const more = useMemo(() => {
    const started = new Set(dialogues.map(dialogue => dialogue.topic_id))
    const unstarted = topics.filter(topic => !started.has(topic.id))
    return phone ? pickFeatured(unstarted, FEATURED) : unstarted.slice(0, DESKTOP_MORE)
  }, [topics, dialogues, phone])
  const exhausted = quota.remaining <= 0
  const filter = useDialogueFilter(dialogues)
  return <>
    <div className={styles.bar}>
      <h2 className={styles.recentTitle}>{t('recent')} <span className={styles.count}>{dialogues.length}</span></h2>
      <span className={styles.barEnd}>
        {!exhausted && <span className={styles.remaining}>{t('remaining', { count: quota.remaining })}</span>}
        <Button variant="primary" disabled={stale || exhausted} aria-haspopup="dialog" onClick={onPick}><span aria-hidden="true">+</span>{t('newDialogue')}</Button>
      </span>
    </div>
    {exhausted && <p role="status" className={styles.quota}>{t('quotaUsed', { limit: quota.limit })}</p>}
    <DialogueFilters filter={filter} total={dialogues.length} />
    {filter.shown.length === 0
      ? <div className={styles.noMatch}>
        <p>{t('filter.none')}</p>
        {/* 面板開著時裡面已經有一顆，不重複放 */}
        {!filter.open && <button type="button" className={styles.linkButton} onClick={filter.clear}>{t('filter.clear')}</button>}
      </div>
      : <ul className={styles.grid} aria-label={t('recent')}>
        {filter.shown.map(dialogue => <li key={dialogue.activity_id}><DialogueCard dialogue={dialogue} stale={stale} deleting={deletingIds.has(dialogue.attempt_id)} onRemove={onRemove} /></li>)}
      </ul>}
    {more.length > 0 && <section className={styles.more} aria-labelledby="practice-more">
      <div className={styles.moreBar}>
        <h3 id="practice-more">{t('more')}</h3>
        <button type="button" className={styles.linkButton} onClick={onPick} disabled={stale || exhausted}>{t(phone ? 'seeAllPhone' : 'seeAll')}</button>
      </div>
      <div className={phone ? styles.row : styles.grid}>
        {more.map(topic => <TopicCard key={topic.id} topic={topic} state={exhausted ? 'tomorrow' : 'open'} busy={busy || stale} onStart={onStart} />)}
      </div>
    </section>}
  </>
}

function DialogueCard({ dialogue, stale, deleting, onRemove }: { dialogue: Dialogue; stale: boolean; deleting: boolean; onRemove(dialogue: Dialogue): void }) {
  const { t, locale } = useT('practice')
  const done = dialogue.status === 'completed'
  // During a rolling deploy an older backend can still omit the action list.
  const canDelete = dialogue.available_actions?.includes('delete')
  const to = `/learn/activities/${dialogue.activity_id}/dialogue`
  return <article className={`${styles.card} ${styles[`cat-${dialogue.category ?? 'none'}`]}`}>
    <div className={styles.dialogueHead}>
      <div className={styles.cardHead}>
        <h3>{dialogue.title}</h3>
        <span className={done ? styles.pillDone : styles.pillOpen}>{t(done ? 'completed' : 'inProgress')}</span>
      </div>
      {canDelete && <Menu
        label={t('manage', { title: dialogue.title })}
        trigger={<span aria-hidden="true">⋮</span>}
        align="end"
        triggerClassName={iconButtonClass('quiet')}
        disabled={stale || deleting}
        items={[{
          key: 'delete',
          label: t('delete'),
          ariaLabel: t('deleteNamed', { title: dialogue.title }),
          danger: true,
          onSelect: () => onRemove(dialogue),
        }]}
      />}
    </div>
    <div className={styles.cardBody}>
      <span className={styles.excerpt}>{dialogue.body}</span>
      <span className={styles.date}>{t('startedAt', { at: formatDateTime(dialogue.created_at, locale, 'yearWeekdayDateTime') })}</span>
      {/* fb014: a finished dialogue says what it concluded, without opening it. */}
      {done && dialogue.conclusion && <span className={styles.conclusion}>{t(dialogue.conclusion_unconfirmed ? 'conclusionUnconfirmed' : 'conclusion', { text: dialogue.conclusion })}</span>}
    </div>
    {stale
      // 連結不能停用，先換成按不下去的按鈕
      ? <Button variant={done ? 'quiet' : 'primary'} className={styles.action} disabled>{t(done ? 'review' : 'resume')}<span aria-hidden="true">→</span></Button>
      : done
      ? <ButtonLink variant="quiet" className={styles.action} to={to}>{t('review')}<span aria-hidden="true">→</span></ButtonLink>
      : <ButtonLink variant="primary" className={styles.action} to={to}>{t('resume')}<span aria-hidden="true">→</span></ButtonLink>}
  </article>
}

/** 題庫和列表還沒回來時的骨架卡：慢網路下看得出正在載入，而不是一片空白。只是畫面，報讀器聽的是頁面上的載入狀態 */
function LoadingCards() {
  return <div className={styles.loading}>
    <div className={styles.grid} aria-hidden="true">
      {[0, 1].map(index => <div key={index} className={`${styles.card} ${styles.skeleton}`}>
        <span className={styles.skeletonTitle} />
        <span className={styles.cardBody}><span className={styles.skeletonLine} /></span>
        <span className={styles.skeletonAction} />
      </div>)}
    </div>
  </div>
}

type CardState = 'open' | 'tomorrow' | 'locked'

export function TopicCard({ topic, state, busy = false, onStart }: { topic: Topic; state: CardState; busy?: boolean; onStart?(topic: Topic): void }) {
  const { t } = useT('practice')
  const categoryId = useId()
  const bodyId = useId()
  const open = state === 'open'
  const waiting = t(state === 'locked' ? 'guestLocked' : 'tomorrow')
  const footer = open ? <>{t('startDialogue')}<span aria-hidden="true">→</span></> : waiting
  // 整張卡是一顆按鈕：名稱只放動作和標題，分類和情境全文改當描述，不然報讀器會把數百字當成按鈕名稱；
  // 名稱用了 aria-label，卡片內文就不算進名稱，分類一定要接進描述才念得到
  return <button
    type="button"
    className={`${styles.card} ${styles.topic} ${open ? styles[`cat-${topic.category}`] : styles.disabledCard}`}
    disabled={!open || busy}
    aria-label={open ? t('startTopic', { title: topic.title }) : t('waitingTopic', { title: topic.title, reason: waiting })}
    aria-describedby={`${categoryId} ${bodyId}`}
    onClick={() => onStart?.(topic)}
  >
    <span className={styles.cardHead}>
      <b>{topic.title}</b>
      <span id={categoryId} className={`${styles.categoryPill} ${styles[`pill-${topic.category}`]}`}>{t(`category.${topic.category}`)}</span>
    </span>
    <span className={styles.cardBody}><span id={bodyId} className={styles.excerpt}>{topic.body}</span></span>
    <span className={open ? styles.start : styles.waiting}>{footer}</span>
  </button>
}

function GuestView({ topics, loading, failed }: { topics: Topic[]; loading: boolean; failed: boolean }) {
  const { t } = useT('practice')
  return <>
    <div className={styles.guest}>
      <span className={styles.guestIcon} aria-hidden="true">
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 5h16v11H9l-5 4z" /><path d="M8 9h8M8 12h5" /></svg>
      </span>
      <span className={styles.guestText}><b>{t('guestTitle')}</b><span>{t('guestBody')}</span></span>
      <ButtonLink variant="primary" className={styles.guestButton} to={GUEST_REGISTER}>{t('guestRegister')}</ButtonLink>
    </div>
    {loading && <LoadingCards />}
    {failed && <FormError role="alert">{t('loadFailed')}</FormError>}
    {!loading && !failed && <section aria-labelledby="practice-guest-topics" className={styles.more}>
      <h3 id="practice-guest-topics">{t('guestTopics')}</h3>
      <div className={styles.grid}>
        {topics.map(topic => <TopicCard key={topic.id} topic={topic} state="locked" />)}
      </div>
    </section>}
  </>
}
