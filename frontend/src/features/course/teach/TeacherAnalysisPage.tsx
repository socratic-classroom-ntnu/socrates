import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { FormError } from '../../../ui'
import { RereadNotice } from '../../../shared/RereadNotice'
import '../../../styles/teach.css'
import '../../../styles/teacher-live.css'
import '../../../styles/teacher-analysis.css'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'
import { ActivityGone, isNotFound } from './ActivityGone'
import { ActivityPageHeader } from './ActivityPageHeader'
import { factorNamer, inTeachersLanguage } from './analysis/analysisText'
import { ClassAnalysisView } from './analysis/ClassAnalysisView'
import { StudentAnalysisView } from './analysis/StudentAnalysisView'
import { currentStudent, StudentPicker } from './analysis/StudentPicker'
import type { DecisionFactors, Progress } from './analysis/types'
import { studentName, type T } from './transcript/transcriptText'
import { anyPending, anyReady, ClassTranslationContext, Originals, TranslationBar } from './transcript/translation'

const REFRESH_MS = 10_000

/** 統計分析：全班（論點分佈）與個別學生。網址記住看的是哪一位、哪一個分頁。 */
export function TeacherAnalysisPage() {
  const { activityId } = useParams()
  const { t } = useT('teach')
  const [params, setParams] = useSearchParams()
  const progress = useLocalizedResource<Progress>(activityId ? `/solo/activities/${activityId}/progress` : null, { keep: true })
  const factors = useLocalizedResource<DecisionFactors>(activityId ? `/solo/activities/${activityId}/decision-factors` : null, { keep: true })

  useEffect(() => {
    const timer = window.setInterval(() => { void progress.reload(); void factors.reload() }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [progress.reload, factors.reload])

  const names = useMemo(() => new Map(progress.data?.students.map(student => [student.enrollment_id, studentName(t as T, student)])), [progress.data, t])
  const nameOf = useCallback((enrollmentId: string) => names.get(enrollmentId) ?? '', [names])
  // 立場照學生作答的那一版（0 人的也算），不讀草稿：草稿之後可能改過或清掉。每十秒重讀，內容沒變就同一份
  const [original, setOriginal] = useState(false)
  const read = useMemo(() => factors.data && (original ? factors.data : inTeachersLanguage(factors.data)), [factors.data, original])
  const space = JSON.stringify(read?.stance_space ?? [])
  const stances = useMemo(() => (JSON.parse(space) as DecisionFactors['stance_space']).map(item => ({ id: item.stance_id, label: item.stance_label })), [space])

  // 頁面開著時被刪掉也一樣：重讀得到 404 就不再顯示舊資料
  if (isNotFound(progress.error) || isNotFound(factors.error)) return <ActivityGone />
  const failed = [progress, factors].find(resource => !resource.data && resource.error)
  if (failed) return <main className="teach-page teach-page--message"><FormError role="alert">{errorMessage(t, failed.error)}</FormError></main>
  if (!progress.data || !factors.data || !read) return <div aria-busy="true" />

  const view = progress.data
  const scope = params.get('view') === 'students' ? 'students' : 'class'
  const student = currentStudent(view, params.get('student'))
  const go = (next: Record<string, string | null>) => {
    const merged = new URLSearchParams(params)
    for (const [key, value] of Object.entries(next)) if (value === null) merged.delete(key); else merged.set(key, value)
    setParams(merged, { replace: true })
  }

  const labelNames = factors.data.label_translations ?? {}
  // 題庫寫好的名字不算機器翻譯
  const labels = { translated: Object.values(labelNames).some(name => name.status === 'ready' && name.origin === 'ai'), pending: anyPending(labelNames) }
  const students = factors.data.student_translations ?? {}
  const words = Object.values(students)
  const state = factors.data.translation

  return <Originals shown={original}><ClassTranslationContext.Provider value={state && !original ? { students, locale: state.locale } : null}><main className="teach-page teacher-live teacher-analysis" data-testid="teacher-analysis-page">
    <ActivityPageHeader activity={view} current="analysis" onEnded={progress.reload} />
    {(progress.stale || factors.stale) && <RereadNotice error={(progress.stale && progress.error) || (factors.stale && factors.error) || null} retry={() => Promise.all([progress.reload(), factors.reload()])} />}

    <div className="analysis-toolbar">
      <div className="analysis-scope" role="tablist" aria-label={t('analysis.views.label')}>
        <button type="button" role="tab" aria-selected={scope === 'class'} onClick={() => go({ view: null, student: null, tab: null })}>{t('analysis.views.class')}</button>
        <button type="button" role="tab" aria-selected={scope === 'students'} onClick={() => go({ view: 'students' })}>{t('analysis.views.students')}</button>
      </div>
      {scope === 'students' && <StudentPicker progress={view} factors={read} stances={stances} nameOf={nameOf} selected={params.get('student')} onSelect={id => go({ student: id })} />}
    </div>

    {scope === 'class' && state && <TranslationBar path={`/solo/activities/${view.activity_id}/decision-factors`} state={state}
      translated={labels.translated || words.some(anyReady)} pending={labels.pending || words.some(anyPending)} original={original} onOriginal={setOriginal} reload={factors.reload} />}

    {scope === 'class'
      ? <ClassAnalysisView factors={read} progress={view} stances={stances} nameOf={nameOf} onOpenStudent={id => go({ view: 'students', student: id, tab: null })} />
      : student
        ? <StudentAnalysisView key={student.enrollment_id} activityId={view.activity_id} student={student} name={nameOf(student.enrollment_id)} hasStances={stances.length > 0} factorName={factorNamer(t, read)}
          scenarios={read.students.find(item => item.enrollment_id === student.enrollment_id)?.scenarios ?? []}
          labels={labels} reloadLabels={factors.reload} original={original} onOriginal={setOriginal}
          tab={params.get('tab')} onTab={tab => go({ tab })} />
        : <p>{t('live.empty')}</p>}
  </main></ClassTranslationContext.Provider></Originals>
}
