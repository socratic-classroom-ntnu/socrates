import { useEffect, useState } from 'react'
import type { components } from '../../../../contract/classroomTypes'
import { useResource } from '../../../../contract/useResource'
import { RereadNotice } from '../../../../shared/RereadNotice'
import { errorMessage } from '../../../../i18n/errors'
import { useT } from '../../../../i18n/useT'
import { FormError } from '../../../../ui'
import { useOriginalLang, useReading, viewpointKeys, WordsOf } from '../transcript/translation'
import { StudentName } from '../StudentName'
import styles from './analysis.module.css'

type Analysis = components['schemas']['SoloActivityAnalysisView']

const FIRST_SHOWN = 4
const REFRESH_MS = 10_000

/** 學生確認過的想法：沒有立場可以分類時，老師照樣看得到每個人怎麼想；點姓名看這位學生。 */
export function ConfirmedViewpoints({ activityId, onOpenStudent }: { activityId: string; onOpenStudent(enrollmentId: string): void }) {
  const { t } = useT('teach')
  const analysis = useResource<Analysis>(`/solo/activities/${activityId}/analysis`, { keep: true })
  const [showAll, setShowAll] = useState(false)

  useEffect(() => {
    const timer = window.setInterval(() => { void analysis.reload() }, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [analysis.reload])

  if (!analysis.data) return analysis.error ? <FormError role="alert">{errorMessage(t, analysis.error)}</FormError> : <div aria-busy="true" />
  // Only viewpoints a student has confirmed are shown; someone still on their first answer has none yet.
  const confirmed = analysis.data.students.filter(student => student.confirmed_scenarios > 0)
  const visible = showAll ? confirmed : confirmed.slice(0, FIRST_SHOWN)

  return <section className={styles.viewpoints} aria-labelledby="viewpoints-title">
    <header>
      <h3 id="viewpoints-title">{t('analysis.viewpoints.title')}</h3>
      <span className={styles.muted}>{t('analysis.viewpoints.count', { count: confirmed.length })}</span>
    </header>
    {analysis.stale && <RereadNotice error={analysis.error} retry={analysis.reload} />}
    {visible.map(student => <article key={student.enrollment_id} className={styles.viewpoint}><WordsOf student={student.enrollment_id}><Viewpoint student={student} onOpenStudent={onOpenStudent} /></WordsOf></article>)}
    {confirmed.length === 0 && <p className={styles.muted}>{t('analysis.viewpoints.empty')}</p>}
    {!showAll && confirmed.length > FIRST_SHOWN && <button type="button" className={styles.link} onClick={() => setShowAll(true)}>{t('analysis.viewpoints.showAll', { count: confirmed.length })}</button>}
  </section>
}

function Viewpoint({ student, onOpenStudent }: { student: Analysis['students'][number]; onOpenStudent(enrollmentId: string): void }) {
  const { t } = useT('teach')
  const read = useReading()
  const langOf = useOriginalLang()
  const keys = viewpointKeys('latest', student.final_status)
  // A field the student has not written yet (some models leave it empty): grey words in its place.
  const written = (text: string) => text.trim() ? <span lang={langOf(text)}>{text}</span> : <span className={styles.muted}>{t('analysis.viewpoints.blank')}</span>
  return <>
    <div>
      <button type="button" className={styles.link} onClick={() => onOpenStudent(student.enrollment_id)}><StudentName student={student} /></button>
      <span className={styles.status}>{t('analysis.viewpoints.confirmedScenarios', { count: student.confirmed_scenarios })}</span>
    </div>
    <p className={styles.viewpointPosition}>{written(read(student.current_position, keys.position, 'current_position'))}</p>
    <p>{written(read(student.reason_summary, keys.reason, 'reason_summary'))}</p>
    {student.relevant_conditions.length > 0 && <div className={styles.viewpointConditions}>
      <span className={styles.muted}>{t('analysis.student.result.conditions')}</span>
      <ul>{student.relevant_conditions.map((condition, index) => <li key={index} lang={langOf(condition)}>{read(condition, keys.conditions, `relevant_conditions.${index}`)}</li>)}</ul>
    </div>}
  </>
}
