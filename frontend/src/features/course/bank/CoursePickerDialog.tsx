import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { components } from '../../../contract/classroomTypes'
import { useResource } from '../../../contract/useResource'
import { Dialog } from '../../../components/Dialog'
import { errorMessage } from '../../../i18n/errors'
import { RereadNotice } from '../../../shared/RereadNotice'
import { useT } from '../../../i18n/useT'
import { Button, FormError, RadioCards } from '../../../ui'
import { shownName } from '../reading'
import { BookmarkIcon } from './icons'
import styles from './CoursePickerDialog.module.css'

type CourseLists = components['schemas']['CourseLists']
type Course = components['schemas']['CourseTeachingCard']

/** 題目從哪來：題庫商店帶 `?topic=`，個人題庫帶 `?bankItem=` */
export type PickSource = { kind: 'topic' | 'bankItem'; id: string; title: string }

/** 只有題庫商店有：「還沒有課程」裡的「先存到個人題庫」 */
export type PickSave = { saved: boolean; busy: boolean; error: unknown; onSave(): void }

type Props = { source: PickSource; save?: PickSave; onClose(): void }

/** 預選最近建過活動的那門課；都沒建過就第一門 */
export function preselect(courses: readonly Course[]): string | null {
  let best: Course | null = null
  for (const course of courses) {
    if (course.last_activity_created_at !== null && (best === null || course.last_activity_created_at > (best.last_activity_created_at ?? -Infinity))) best = course
  }
  return (best ?? courses[0])?.id ?? null
}

/**
 * 「使用這題」→ 選課視窗（題庫 1/3〈使用這題 → 選課〉；Figma 1691-5073），
 * 老師一門課都沒有時是「還沒有課程」（Figma 1691-5172）。視窗不換網址。
 */
export function CoursePickerDialog({ source, save, onClose }: Props) {
  const { t } = useT('teacherBank')
  const navigate = useNavigate()
  const lists = useResource<CourseLists>('/courses', { keep: true })
  const courses = lists.data?.teaching ?? null
  const [picked, setPicked] = useState<string | null>(null)
  const chosen = picked ?? (courses ? preselect(courses) : null)
  const query = `${source.kind}=${encodeURIComponent(source.id)}`
  // 上次讀到的課程先照常用，重讀失敗才說
  const rereadFailed = lists.stale && lists.error != null && <RereadNotice error={lists.error} retry={lists.reload} />

  if (courses !== null && courses.length === 0) {
    return <Dialog
      title={t('picker.noCourseTitle')}
      onClose={onClose}
      footer={<>
        {save && <Button variant="outline" className={styles.iconButton} disabled={save.saved || save.busy} onClick={save.onSave}>
          {save.saved ? t('store.saved') : <><BookmarkIcon />{t('picker.saveFirst')}</>}
        </Button>}
        <Button variant="dark" onClick={() => navigate(`/?tab=teach&create=1&${query}`)}>{t('picker.createCourse')}</Button>
      </>}
    >
      {rereadFailed}
      <p className="dialog__text">{t('picker.noCourseBody', { title: source.title })}</p>
      {save?.error != null && <FormError role="alert">{errorMessage(t, save.error)}</FormError>}
    </Dialog>
  }

  return <Dialog
    title={t('picker.title')}
    description={t('picker.quoted', { title: source.title })}
    onClose={onClose}
    footer={<>
      <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
      <Button variant="dark" disabled={chosen === null}
        onClick={() => navigate(`/teach/courses/${encodeURIComponent(chosen ?? '')}/activities/new?${query}`)}>
        {t('picker.go')}
      </Button>
    </>}
  >
    {rereadFailed}
    {lists.error != null && courses === null && <div className={styles.loadError}>
      <FormError role="alert">{t('picker.loadFailed')}</FormError>
      <Button variant="outline" onClick={() => void lists.reload()}>{t('retry')}</Button>
    </div>}
    {lists.error == null && courses === null && <p className="dialog__text">{t('loading')}</p>}
    {courses !== null && chosen !== null && <RadioCards
      className={styles.courses}
      legend={t('picker.legend')}
      name="bank-course"
      value={chosen}
      onChange={setPicked}
      options={courses.map(course => ({
        value: course.id,
        label: shownName(course),
        description: t('picker.counts', {
          students: t('picker.students', { count: course.student_count }),
          activities: t('picker.activities', { count: course.activity_count }),
        }),
      }))}
    />}
  </Dialog>
}
