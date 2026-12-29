import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { ApiError } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { useResource } from '../../../contract/useResource'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, ButtonLink } from '../../../ui'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { RereadNotice } from '../../../shared/RereadNotice'
import { shownName } from '../reading'
import { useCourseBackfill } from '../translations/useCourseBackfill'
import { ActivityCards } from './ActivityCards'
import { CourseSettingsPanel } from './CourseSettingsPanel'
import { CourseStudentsPanel } from './CourseStudentsPanel'
import { InviteDialog } from './InviteDialog'
import '../../../styles/teach.css'

type Course = components['schemas']['CourseTeacherView']
type Tab = 'activities' | 'students' | 'settings'

function tabOf(pathname: string): Tab {
  if (pathname.endsWith('/students')) return 'students'
  if (pathname.endsWith('/settings')) return 'settings'
  return 'activities'
}

/** T2／T4 frame: header, invite, the three tabs. The activity cards come from ActivityList. */
export function TeacherCoursePage() {
  const { t } = useT('teach')
  const { courseId = '' } = useParams()
  const { pathname } = useLocation()
  const tab = tabOf(pathname)
  const course = useLocalizedResource<Course>(`/courses/${courseId}?role=teacher`, { keep: true })
  const activities = useLocalizedResource<components['schemas']['ActivityTeacherList']>(
    tab === 'activities' ? `/courses/${courseId}/activities?role=teacher` : null,
    { keep: true },
  )
  const roster = useResource<components['schemas']['SoloCourseRosterView']>(
    tab === 'students' ? `/solo/courses/${courseId}/students` : null,
    { keep: true },
  )
  const [inviting, setInviting] = useState(false)
  // 補翻寫好幾次就加幾次：設定頁的多語版本區塊跟著重讀
  const [backfilled, setBackfilled] = useState(0)
  useCourseBackfill(course.data?.id ?? null, () => {
    setBackfilled(count => count + 1)
    void course.reload()
  })

  if (course.loading && !course.data) return <main className="teach-page" aria-busy="true" />
  if (!course.data) {
    const notFound = course.error instanceof ApiError && course.error.status === 404
    return <main className="teach-page teach-page--message">
      <h1>{notFound ? t('course.notFound.title') : errorMessage(t, course.error)}</h1>
      {notFound && <p>{t('course.notFound.body')}</p>}
      <ButtonLink variant="outline" to="/">{t('course.notFound.back')}</ButtonLink>
    </main>
  }

  const data = course.data
  const base = `/teach/courses/${data.id}`
  const tabs: { key: Tab; to: string; label: string; count?: number }[] = [
    { key: 'activities', to: base, label: t('course.tabs.activities') },
    { key: 'students', to: base + '/students', label: t('course.tabs.students'), count: data.student_count },
    { key: 'settings', to: base + '/settings', label: t('course.tabs.settings') },
  ]

  return <main className="teach-page">
    <header className="teach-head">
      <div className="teach-head__title">
        <nav className="teach-head__crumb" aria-label={t('course.breadcrumbLabel')}>
          <Link to="/?tab=teach">{t('course.breadcrumb')}</Link> <span aria-hidden="true">/</span> <span aria-current="page">{shownName(data)}</span>
        </nav>
        <h1>{shownName(data)}</h1>
        <span className="teach-head__meta">{t('course.meta', { teacher: data.teacher_name, count: data.student_count })}</span>
      </div>
      <Button variant="outline" disabled={course.stale} onClick={() => setInviting(true)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M14 14h3v3M21 14v7h-7" /></svg>
        {t('course.invite')}
      </Button>
    </header>
    <nav className="teach-tabs" aria-label={t('course.tabsLabel')}>
      {tabs.map(item => <Link key={item.key} to={item.to} aria-current={tab === item.key ? 'page' : undefined}>
        {item.label}{item.count !== undefined && <span className="teach-tabs__count"> {item.count}</span>}
      </Link>)}
    </nav>
    {tab !== 'settings' && course.stale && course.error !== null && <RereadNotice error={course.error} retry={course.reload} />}
    {tab === 'activities' && <ActivityCards courseId={data.id} canCreate={data.available_actions.includes('create_activity')} resource={activities} />}
    {tab === 'students' && <CourseStudentsPanel courseId={data.id} onChanged={() => { void course.reload() }} resource={roster} />}
    {/* 設定頁是表單，不能拿上次的內容起草：新的回來才開 */}
    {tab === 'settings' && (course.stale
      ? <RereadNotice error={course.error} retry={course.reload} />
      : <CourseSettingsPanel key={data.id} course={data} backfilled={backfilled} onChanged={() => { void course.reload() }} />)}
    {inviting && <InviteDialog
      kind="course"
      name={shownName(data)}
      code={data.code}
      url={`${window.location.origin}/join?code=${data.code}`}
      projectorTo={base + '/projector'}
      disabled={!data.code_enabled}
      guest={{ courseId: data.id, allowed: data.allow_guest, onSaved: () => { void course.reload() } }}
      onClose={() => setInviting(false)}
    />}
  </main>
}
