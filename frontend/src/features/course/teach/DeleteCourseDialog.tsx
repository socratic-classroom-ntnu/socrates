import { useState } from 'react'
import { ApiError, api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { Dialog } from '../../../components/Dialog'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { OriginalName, shownName } from '../reading'
import styles from './CourseSettingsPanel.module.css'

/** What the teacher's home gets in its navigation state, to say which course is gone. */
export type CourseDeleted = { deletedCourse: string }

type Props = {
  course: components['schemas']['CourseTeacherView']
  onCancel(): void
  onDeleted(): void
}

/** 刪除課程: says what goes with it; one press deletes, no name to type. */
export function DeleteCourseDialog({ course, onCancel, onDeleted }: Props) {
  const { t } = useT('teach')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)

  async function confirm() {
    setBusy(true)
    setFailure(null)
    try {
      await api(`/courses/${course.id}`, 'DELETE')
      onDeleted()
    } catch (error) {
      // 已經被刪掉（另一個分頁）也算完成
      if (error instanceof ApiError && error.status === 404) onDeleted()
      else { setFailure(error); setBusy(false) }
    }
  }

  // 刪除中不能關，免得課程刪掉了畫面卻還停在它的設定頁
  function cancel() {
    if (!busy) onCancel()
  }

  return <Dialog
    title={t('settings.delete.dialogTitle', { name: shownName(course) })}
    tone="danger"
    onClose={cancel}
    closeOnBackdrop={!busy}
    footer={<>
      <Button variant="quiet" disabled={busy} onClick={cancel}>{t('settings.delete.cancel')}</Button>
      <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{busy ? t('settings.delete.deleting') : t('settings.delete.confirm')}</Button>
    </>}
  >
    <OriginalName original={course.translated_name ? course.name : null} />
    <p className="dialog__text">{t('settings.delete.dialogBody')}</p>
    <ul className={styles.losses}>
      <li>{t('settings.delete.students', { count: course.student_count })}</li>
      <li>{t('settings.delete.activities', { count: course.activity_count })}</li>
    </ul>
    <p className={`dialog__text ${styles.final}`}>{t('settings.delete.final')}</p>
    {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
  </Dialog>
}
