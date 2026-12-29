import { useState } from 'react'
import { typedApi } from '../../../contract/classroomClient'
import { Dialog } from '../../../components/Dialog'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, FormError } from '../../../ui'
import { OriginalName } from '../reading'

type Props = { title: string; /** 顯示的 title 是譯文時的原文 */ original?: string | null; itemId: string; onCancel(): void; onDeleted(): void }

/** 刪除個人題庫的題目（Figma 刪除確認 1728-1000）：只刪題庫裡這一份，課程裡的活動不受影響 */
export function DeleteBankItemDialog({ title, original, itemId, onCancel, onDeleted }: Props) {
  const { t } = useT('teacherBank')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)

  async function confirm() {
    setBusy(true)
    setFailure(null)
    try {
      await typedApi('/teacher-bank/items/{item_id}', 'DELETE', { path: { item_id: itemId } })
      onDeleted()
    } catch (error) {
      // 已經被刪掉（另一個分頁）也算完成
      if (errorCode(error) === 'TEACHER_BANK_ITEM_NOT_FOUND') onDeleted()
      else { setFailure(error); setBusy(false) }
    }
  }

  return <Dialog
    title={t('deleteDialog.title')}
    tone="danger"
    onClose={onCancel}
    footer={<>
      <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
      <Button variant="danger" disabled={busy} onClick={() => void confirm()}>{t('deleteDialog.confirm')}</Button>
    </>}
  >
    <p className="dialog__question">{t('deleteDialog.question', { title })}</p>
    <OriginalName original={original} />
    <p className="dialog__text">{t('deleteDialog.body')}</p>
    {failure !== null && <FormError role="alert">{errorMessage(t, failure)}</FormError>}
  </Dialog>
}
