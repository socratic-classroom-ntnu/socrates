import { useCallback, useEffect, useMemo } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { useResource } from '../../../contract/useResource'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { FormError } from '../../../ui'
import '../../../styles/teach.css'
import '../../../styles/teacher-live.css'
import '../../../styles/teacher-analysis.css'
import { ActivityPageHeader } from './ActivityPageHeader'
import { ClassAnalysisView } from './analysis/ClassAnalysisView'
import { StudentAnalysisView } from './analysis/StudentAnalysisView'
import { currentStudent, StudentPicker } from './analysis/StudentPicker'
import type { Activity, DecisionFactors, Progress } from './analysis/types'
import { studentName, type T } from './transcript/transcriptText'

const REFRESH_MS = 10_000

/** 統計分析：全班（論點分佈）與個別學生。網址記住看的是哪一位、哪一個分頁。 */
export function TeacherAnalysisPage() {
  const { activityId } = useParams()
  const { t } = useT('teach')
  const [params, setParams] = useSearchParams()
  const progress = useResource<Progress>(activityId ? `/solo/activities/${activityId}/progress` : null)
  const factors = useResource<DecisionFactors>(activityId ? `/solo/activities/${activityId}/decision-factors` : null)
  // 老師設定了哪些立場（0 人的也算）；統計的 stances 只有已經有人的立場
  const activity = useResource<Activity>(activityId ? `/activities/${activityId}` : null)

  useEffect(() => {
    const timer = window.setInterval(() => { void progress.reload(); void factors.reload() }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [progress.reload, factors.reload])

  const names = useMemo(() => new Map(progress.data?.students.map(student => [student.enrollment_id, studentName(t as T, student)])), [progress.data, t])
  const nameOf = useCallback((enrollmentId: string) => names.get(enrollmentId) ?? '', [names])
  const stances = useMemo(() => activity.data?.expansion?.stances ?? [], [activity.data])

  const failed = [progress, factors, activity].find(resource => !resource.data && resource.error)
  if (failed) return <main className="teach-page teach-page--message"><FormError role="alert">{errorMessage(t, failed.error)}</FormError></main>
  if (!progress.data || !factors.data || !activity.data) return <div aria-busy="true" />

  const view = progress.data
  const scope = params.get('view') === 'students' ? 'students' : 'class'
  const student = currentStudent(view, params.get('student'))
  const go = (next: Record<string, string | null>) => {
    const merged = new URLSearchParams(params)
    for (const [key, value] of Object.entries(next)) if (value === null) merged.delete(key); else merged.set(key, value)
    setParams(merged, { replace: true })
  }

  return <main className="teach-page teacher-live teacher-analysis" data-testid="teacher-analysis-page">
    <ActivityPageHeader activity={view} current="analysis" onEnded={progress.reload} />

    <div className="analysis-toolbar">
      <div className="analysis-scope" role="tablist" aria-label={t('analysis.views.label')}>
        <button type="button" role="tab" aria-selected={scope === 'class'} onClick={() => go({ view: null, student: null, tab: null })}>{t('analysis.views.class')}</button>
        <button type="button" role="tab" aria-selected={scope === 'students'} onClick={() => go({ view: 'students' })}>{t('analysis.views.students')}</button>
      </div>
      {scope === 'students' && <StudentPicker progress={view} factors={factors.data} stances={stances} nameOf={nameOf} selected={params.get('student')} onSelect={id => go({ student: id })} />}
    </div>

    {scope === 'class'
      ? <ClassAnalysisView factors={factors.data} progress={view} stances={stances} nameOf={nameOf} onOpenStudent={id => go({ view: 'students', student: id, tab: null })} />
      : student
        ? <StudentAnalysisView key={student.enrollment_id} activityId={view.activity_id} student={student} name={nameOf(student.enrollment_id)} hasStances={stances.length > 0}
          scenarios={factors.data.students.find(item => item.enrollment_id === student.enrollment_id)?.scenarios ?? []}
          tab={params.get('tab')} onTab={tab => go({ tab })} />
        : <p>{t('live.empty')}</p>}
  </main>
}
