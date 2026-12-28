import { useState } from 'react'
import { ApiError, api } from '../../../contract/classroomClient'
import { Dialog } from '../../../components/Dialog'
import { errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { OriginalName } from '../reading'

type Props = { title: string; /** The teacher's own title, when `title` is a translation */ original?: string | null; activityId: string; onCancel(): void; onDeleted(): void }

/** T4b. The activity itself is only hidden (a soft delete), so the copy does not say it is gone for
 * good; its 給學生看的資料 are really deleted with it, and the copy says so. */
export function DeleteActivityDialog({ title, original, activityId, onCancel, onDeleted }: Props) {
  const { t } = useT('teach')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)

  async function confirm() {
    setBusy(true)
    setFailure(null)
    try {
      await api(`/activities/${activityId}`, 'DELETE')
      onDeleted()
    } catch (error) {
      // 已經被刪掉（另一個分頁）也算完成
      if (error instanceof ApiError && error.status === 404) onDeleted()
      else setFailure(error)
    } finally {
      setBusy(false)
    }
  }

  return <Dialog
    title={t('cards.deleteDialog.title')}
    tone="danger"
    onClose={onCancel}
    footer={<>
      <Button variant="quiet" onClick={onCancel}>{t('cards.cancel')}</Button>
      <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{t('cards.deleteDialog.confirm')}</Button>
    </>}
  >
    <p className="dialog__question">{t('cards.deleteDialog.question', { title })}</p>
    <OriginalName original={original} />
    <p className="dialog__text">{t('cards.deleteDialog.body')}</p>
    {failure && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
  </Dialog>
}
