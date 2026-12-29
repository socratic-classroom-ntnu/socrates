import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import type { components } from '../../../contract/classroomTypes'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { FormError } from '../../../ui'
import { RereadNotice } from '../../../shared/RereadNotice'
import '../../../styles/teach.css'
import '../../../styles/teacher-live.css'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { ActivityGone, isNotFound } from './ActivityGone'
import { ActivityPageHeader } from './ActivityPageHeader'
import { StudentName } from './StudentName'
import { MarkTags } from './transcript/MarkTags'
import { dialogueLabel, studentName, type T } from './transcript/transcriptText'

type ProgressView = components['schemas']['SoloActivityProgressView']
type Student = components['schemas']['SoloStudentProgressView']
type Cell = components['schemas']['SoloProgressCellView']
type Filter = 'all' | 'inProgress' | 'attention' | 'done' | 'notStarted'

const FILTERS: Record<Filter, (student: Student) => boolean> = {
  all: () => true,
  inProgress: student => student.overall === 'in_progress',
  attention: student => student.attention,
  done: student => student.overall === 'done',
  notStarted: student => student.overall === 'not_started',
}

const filterKeys = Object.keys(FILTERS) as Filter[]

/** 比例條的三段：每位學生正好落在其中一段，寬度就是人數。需要留意疊在這三段上，不是第四段。 */
type Segment = 'done' | 'inProgress' | 'notStarted'
const SEGMENTS: Segment[] = ['done', 'inProgress', 'notStarted']

/** T5: teacher-only aggregate progress. The API deliberately contains no dialogue text. */
export function TeacherLivePage() {
  const { activityId } = useParams()
  const { t } = useT('teach')
  const progress = useLocalizedResource<ProgressView>(activityId ? `/solo/activities/${activityId}/progress` : null, { keep: true })
  const [filter, setFilter] = useState<Filter>('all')

  useEffect(() => {
    const timer = window.setInterval(() => { void progress.reload() }, 10_000)
    return () => window.clearInterval(timer)
  }, [progress.reload])

  // 頁面開著時被刪掉也一樣：重讀得到 404 就不再顯示舊資料
  if (isNotFound(progress.error)) return <ActivityGone />
  if (progress.loading && !progress.data) return <div aria-busy="true" />
  if (!progress.data) return <main className="teach-page teach-page--message"><FormError role="alert">{errorMessage(t, progress.error)}</FormError></main>

  const view = progress.data
  const shown = view.students.filter(FILTERS[filter])
  const counts = Object.fromEntries(filterKeys.map(key => [key, view.students.filter(FILTERS[key]).length])) as Record<Filter, number>
  const flagged = view.students.filter(FILTERS.attention)
  const total = view.students.length

  // 點色段只看那一群，再點一次回到全部。
  function toggle(next: Filter) {
    setFilter(current => current === next ? 'all' : next)
  }

  function minutesSince(at: number | null): number | null {
    return at === null ? null : Math.max(0, Math.floor((view.generated_at - at) / 60))
  }

  function lastActivity(student: Student) {
    const minutes = minutesSince(student.last_activity_at)
    if (minutes === null) return t('live.time.none')
    return <span className="live-time">{minutes < 1 ? t('live.time.now') : t('live.time.minutes', { count: minutes })}</span>
  }

  // The same name the row shows.
  const nameOf = (student: Student) => studentName(t as T, student)

  function cellLabel(cell: Cell) {
    if (cell.status === 'confirmed') return t('live.cells.confirmed')
    if (cell.status === 'in_dialogue') return dialogueLabel(t as T, cell.turns)
    if (cell.status === 'confirming') return t('live.cells.confirming')
    if (cell.status === 'capped') return t('live.cells.capped')
    return t('live.cells.answering')
  }

  // One cell per scenario a student has reached; the table is as wide as the furthest student.
  const scenarioCount = Math.max(1, ...view.students.map(student => student.cells.length))
  const scenarios = Array.from({ length: scenarioCount }, (_, index) => index)

  return <main className="teach-page teacher-live" data-testid="teacher-live-page">
    <ActivityPageHeader activity={view} current="live" onEnded={progress.reload} />
    {progress.stale && <RereadNotice error={progress.error} retry={progress.reload} />}

    <section className="live-share" aria-labelledby="live-share-title">
      <header className="live-share__head">
        <h2 id="live-share-title">{t('live.status.title', { count: total })}</h2>
        <span className="live-share__started">{t('live.status.started', { started: view.summary.started, enrolled: view.summary.enrolled })}</span>
      </header>
      {total > 0 && <div className="live-bar" role="group" aria-label={t('live.status.barLabel')}>
        {SEGMENTS.filter(key => counts[key] > 0).map(key => {
          const count = counts[key]
          const percent = Math.round(count / total * 100)
          const flaggedHere = flagged.filter(FILTERS[key]).length
          const label = t(`live.filters.${key}`)
          const tip = t('live.status.segmentTip', { label, count, percent })
          const dimmed = filter !== 'all' && filter !== key && !(filter === 'attention' && flaggedHere > 0)
          // 色段本身和段內的「需要留意」小膠囊是兩顆並排的按鈕（按鈕不能包按鈕）：前者篩這一段，後者篩需要留意。
          return <div key={key} className={`live-bar__seg live-bar__seg--${key}`} style={{ flexGrow: count }} data-dimmed={dimmed ? 'true' : undefined}>
            <button type="button" className="live-bar__hit" aria-pressed={filter === key} aria-label={tip} data-tip={tip} onClick={() => toggle(key)} />
            <span className="live-bar__label" aria-hidden="true">{percent >= 15 ? `${label} ${count}` : count}</span>
            {flaggedHere > 0 && <button type="button" className="live-bar__flagged" aria-pressed={filter === 'attention'} onClick={() => toggle('attention')}>
              {t('live.status.flaggedIn', { count: flaggedHere })}
            </button>}
          </div>
        })}
      </div>}
      {flagged.length > 0 && <div className="live-share__flagged" role="group" aria-label={t('live.status.flagged', { count: flagged.length })}>
        <span className="live-share__flagged-title">{t('live.status.flagged', { count: flagged.length })}</span>
        {flagged.map(student => <button key={student.enrollment_id} type="button" className="live-share__person"
          aria-pressed={filter === 'attention'} onClick={() => toggle('attention')}>
          {[nameOf(student), ...student.marks.map(mark => t(`live.marks.${mark}`))].join(' · ')}
        </button>)}
      </div>}
    </section>

    <section className="live-roster" aria-labelledby="live-roster-title">
      <header className="live-roster__head">
        <h2 id="live-roster-title">{t('live.rosterTitle')}</h2>
        <div className="live-roster__shown">
          <span>{t('live.shown', { shown: shown.length, total })}</span>
          {filter !== 'all' && <button type="button" className="live-roster__clear" onClick={() => setFilter('all')}>
            {t('live.status.filtering', { label: t(`live.filters.${filter}`) })}
            <span className="live-roster__clear-action"><span aria-hidden="true">✕</span> {t('live.status.showAll')}</span>
          </button>}
        </div>
      </header>
      <div className="live-table-wrap">
        <table className="live-table">
          <thead><tr>
            <th scope="col">{t('live.table.student')}</th>
            {scenarios.map(index => <th scope="col" key={index}>{t('live.table.scenario', { number: index + 1 })}</th>)}
            <th scope="col">{t('live.table.review')}</th>
            <th scope="col">{t('live.marks.column')}</th>
            <th scope="col">{t('live.table.lastActivity')}</th>
            <th scope="col" className="live-table__view">{t('live.table.view')}</th>
          </tr></thead>
          <tbody>
            {shown.map(student => <tr key={student.enrollment_id} className={student.attention ? 'live-table__attention' : undefined}>
              <th scope="row"><StudentName student={student} /></th>
              {scenarios.map(index => {
                const cell = student.cells[index]
                return <td key={index}>{cell
                  ? <span className={`live-cell live-cell--${cell.status}`}>{cellLabel(cell)}</span>
                  : <span className="live-cell live-cell--not_started">{t('live.cells.notStarted')}</span>}</td>
              })}
              <td><span className="live-cell live-cell--review">{t(`live.review.${reviewKey(student)}`)}</span></td>
              <td>{student.marks.length > 0 ? <MarkTags marks={student.marks} /> : t('live.time.none')}</td>
              <td>{lastActivity(student)}</td>
              <td className="live-table__view">{student.overall === 'not_started'
                // Nothing to read before the student starts: a struck-through eye, not a link.
                ? <span className="live-view live-view--off" role="img" aria-label={t('live.view.unavailable')} data-tip={t('live.view.unavailable')}><EyeIcon off /></span>
                : <Link className="live-view" to={`/teach/activities/${view.activity_id}/students/${student.enrollment_id}`} aria-label={t('live.view.openFor', { name: nameOf(student) })} data-tip={t('live.view.open')}><EyeIcon /></Link>}</td>
            </tr>)}
            {shown.length === 0 && <tr><td colSpan={scenarios.length + 5} className="live-table__empty">{t('live.empty')}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  </main>
}

/** The review column: a completed review says whether its final summary was confirmed. */
function reviewKey(student: { review_status: string; final_status: string | null }): string {
  if (student.review_status === 'completed') return student.final_status === 'unconfirmed' ? 'unconfirmed' : 'completed'
  return student.review_status === 'in_progress' ? 'inProgress' : 'notStarted'
}

/** The eye of the 檢視 column (Figma 884-15695); struck through when there is nothing to view. */
function EyeIcon({ off = false }: { off?: boolean }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
    <circle cx="12" cy="12" r="3" />
    {off && <path d="M4 4l16 16" />}
  </svg>
}
