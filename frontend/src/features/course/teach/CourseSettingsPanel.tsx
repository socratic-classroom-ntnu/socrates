import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { ApiError, api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, describedBy, Field as FormField, FieldError, FieldHint, FormError } from '../../../ui'
import { TranslationsCard } from '../translations/TranslationsCard'
import { DeleteCourseDialog, type CourseDeleted } from './DeleteCourseDialog'
import { fieldProblemsFrom422, type FieldProblem } from './fieldErrors'
import styles from './CourseSettingsPanel.module.css'

type Course = components['schemas']['CourseTeacherView']
type Field = 'name' | 'teacher_name' | 'intro' | 'goals'
type Values = Record<Field, string>
const FIELDS: readonly Field[] = ['name', 'teacher_name', 'intro', 'goals']
const REQUIRED: readonly Field[] = ['name', 'teacher_name']
// 上限與後端 CourseUpdate 一致
const MAX: Record<Field, number> = { name: 120, teacher_name: 64, intro: 4000, goals: 4000 }

function valuesOf(course: Course): Values {
  return { name: course.name, teacher_name: course.teacher_name, intro: course.intro, goals: course.goals }
}

/** 課程設定: the course's own texts with one 儲存, and 刪除課程 at the bottom. The course code and
 * 免註冊 stay in 邀請學生. Both parts show only what available_actions offers. */
export function CourseSettingsPanel({ course, backfilled = 0, onChanged }: { course: Course; backfilled?: number; onChanged(): void }) {
  const { t } = useT('teach')
  const navigate = useNavigate()
  const [stored, setStored] = useState(() => valuesOf(course))
  const [values, setValues] = useState(stored)
  const [problems, setProblems] = useState<Partial<Record<Field, FieldProblem>>>({})
  const [failure, setFailure] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [deleting, setDeleting] = useState(false)
  // 名稱或簡介存了新的就加一：多語版本區塊接著補翻
  const [translationRound, setTranslationRound] = useState(0)
  const canUpdate = course.available_actions.includes('update')
  const changed = FIELDS.filter(field => values[field] !== stored[field])

  function set(field: Field, value: string) {
    setValues(current => ({ ...current, [field]: value }))
    setProblems(current => ({ ...current, [field]: undefined }))
    setSaved(false)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    const missing: Partial<Record<Field, FieldProblem>> = {}
    for (const field of REQUIRED) if (!values[field].trim()) missing[field] = { kind: 'required' }
    setProblems(missing)
    setFailure(null)
    setSaved(false)
    if (Object.keys(missing).length > 0) return
    setBusy(true)
    try {
      // 只送改過的欄位：另一個分頁改的其他欄位不會被蓋回去
      const body: components['schemas']['CourseUpdate'] = Object.fromEntries(changed.map(field => [field, values[field]]))
      const next = valuesOf(await api(`/courses/${course.id}`, 'PATCH', body) as Course)
      setStored(next)
      setValues(next)
      setSaved(true)
      if (body.name !== undefined || body.intro !== undefined) setTranslationRound(round => round + 1)
      onChanged()
    } catch (error) {
      const fields = error instanceof ApiError && error.status === 422 ? fieldProblemsFrom422(error.detail, FIELDS) : {}
      if (Object.keys(fields).length > 0) setProblems(fields)
      else setFailure(error)
    } finally {
      setBusy(false)
    }
  }

  function message(problem: FieldProblem) {
    return problem.kind === 'tooLong' ? t('fieldErrors.tooLong', { max: problem.max }) : t(`fieldErrors.${problem.kind}`)
  }

  function field(name: Field, label: string, options: { multiline?: boolean; hint?: string } = {}) {
    const problem = problems[name]
    const id = 'course-settings-' + name
    const common = {
      id, value: values[name], maxLength: MAX[name], disabled: busy || !canUpdate,
      'aria-invalid': problem ? true : undefined,
      'aria-describedby': describedBy(options.hint && id + '-hint', problem && id + '-error'),
      onChange: (event: { target: { value: string } }) => set(name, event.target.value),
    }
    return <FormField id={id} label={label} required={REQUIRED.includes(name)} requiredText={t('create.required')} invalid={Boolean(problem)}>
      {options.multiline ? <textarea rows={5} {...common} /> : <input {...common} />}
      {options.hint && <FieldHint id={id + '-hint'}>{options.hint}</FieldHint>}
      {problem && <FieldError id={id + '-error'}>{message(problem)}</FieldError>}
    </FormField>
  }

  function deleted() {
    const state: CourseDeleted = { deletedCourse: course.translated_name ?? stored.name }
    navigate('/?tab=teach', { replace: true, state })
  }

  return <div className={styles.panel}>
    <form className={styles.card} aria-labelledby="course-settings-title" onSubmit={event => void submit(event)} noValidate>
      <h2 id="course-settings-title">{t('settings.title')}</h2>
      {field('name', t('create.name'))}
      {field('teacher_name', t('settings.teacherName'), { hint: t('settings.teacherHint') })}
      {field('intro', t('create.intro'), { multiline: true })}
      {field('goals', t('create.goals'), { multiline: true })}
      {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
      {canUpdate && <div className={styles.actions}>
        <Button type="submit" variant="primary" disabled={busy || changed.length === 0}>{busy ? t('settings.saving') : t('settings.save')}</Button>
        <p className={styles.saved} role="status">{saved ? t('settings.saved') : ''}</p>
      </div>}
    </form>
    {canUpdate && <TranslationsCard kind="courses" id={course.id} round={translationRound} version={`${stored.name}\n${stored.intro}\n${backfilled}`}
      dirty={values.name !== stored.name || values.intro !== stored.intro} busy={busy} onChanged={onChanged}
      changing={(['name', 'intro'] as const).filter(field => values[field].trim() !== stored[field].trim())} />}
    {course.available_actions.includes('delete') && <section className={`${styles.card} ${styles.danger}`} aria-labelledby="course-delete-title">
      <h2 id="course-delete-title">{t('settings.delete.title')}</h2>
      <p>{t('settings.delete.body')}</p>
      {/* 人數與活動數重新讀一次，確認視窗才會是現在的數字 */}
      <Button variant="danger" onClick={() => { onChanged(); setDeleting(true) }}>{t('settings.delete.open')}</Button>
    </section>}
    {deleting && <DeleteCourseDialog course={course} onCancel={() => setDeleting(false)} onDeleted={deleted} />}
  </div>
}
