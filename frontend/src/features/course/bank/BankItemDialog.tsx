import { useId, useRef, useState } from 'react'
import { typedApi } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { Dialog } from '../../../components/Dialog'
import { errorCode, errorMessage } from '../../../i18n/errors'
import { useT } from '../../../i18n/useT'
import { Button, Field, FieldHint, FormError, describedBy } from '../../../ui'
import { LIMITS } from '../teach/editor/editorState'
import { AiDraftPanel } from './AiDraftPanel'
import { SparkleIcon } from './icons'
import { pyStrip, type QuestionText, sameQuestion } from './sameQuestion'
import styles from './BankItemDialog.module.css'

type BankItem = components['schemas']['TeacherBankItemView']

type Props = {
  /** 沒有就是建立題目（Figma 1686-538），有就是編輯這一題（Figma 1686-782） */
  item?: BankItem
  /** 建立時焦點先放在哪一半：頁首「AI 出題」打開時是右半邊的 AI 出題 */
  startWith?: 'form' | 'ai'
  onClose(): void
  /** 存好的那一題；`moved` 為 false 表示內容沒改，不算「放進題庫」 */
  onSaved(item: BankItem, moved: boolean): void
}

/**
 * 個人題庫的建立／編輯題目視窗（題庫 1/3〈個人題庫〉）：兩欄＋字數。存之前去掉頭尾空白；
 * 建立時右半邊是「AI 出題」（跟新增活動頁同一個 AiDraftPanel，走不綁課程的端點），生成的結果只填進兩欄，
 * 按「收進我的題目」才存；存檔中不能填入。頁首的「AI 出題」打開同一個視窗，焦點先放在 AI 那一半。
 * 建立時撞到完全相同的題目，後端回那一題（created: false），一樣當作成功。
 * 編輯成跟另一題完全相同時後端回 409，錯誤顯示在欄位上方；內容沒改就直接關掉。
 */
export function BankItemDialog({ item, startWith = 'form', onClose, onSaved }: Props) {
  const { t } = useT('teacherBank')
  const formId = useId()
  const [title, setTitle] = useState(item?.title ?? '')
  const [scenario, setScenario] = useState(item?.scenario ?? '')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<unknown>(null)
  // AI 填入後兩欄高亮，老師一動手改就拿掉
  const [aiFilled, setAiFilled] = useState(false)
  const titleRef = useRef<HTMLInputElement>(null)
  const draft = { title: pyStrip(title), scenario: pyStrip(scenario) }
  const ready = draft.title !== '' && draft.scenario !== ''
  const duplicate = errorCode(failure) === 'TEACHER_BANK_DUPLICATE'

  async function submit() {
    if (!ready || busy) return
    if (item && sameQuestion(item, draft)) { onSaved(item, false); return }
    setBusy(true)
    setFailure(null)
    try {
      const saved = item
        ? await typedApi('/teacher-bank/items/{item_id}', 'PATCH', { path: { item_id: item.id }, body: draft })
        : (await typedApi('/teacher-bank/items', 'POST', { body: draft })).item
      onSaved(saved, true)
    } catch (error) {
      setFailure(error)
      setBusy(false)
    }
  }

  function applyDraft(question: QuestionText) {
    setTitle(question.title.slice(0, LIMITS.title))
    setScenario(question.scenario.slice(0, LIMITS.scenario))
    setFailure(null)
    setAiFilled(true)
    titleRef.current?.focus()
  }

  const filledClass = aiFilled ? styles.aiFilled : undefined

  const form = <form id={formId} className={styles.form} noValidate onSubmit={event => { event.preventDefault(); void submit() }}>
    {item && <p className={styles.notice}><InfoIcon />{t('form.editNotice')}</p>}
    {duplicate && <FormError role="alert" className={styles.error}>{errorMessage(t, failure)}</FormError>}
    <Field id={`${formId}-title`} label={t('title')} required requiredText={t('form.required')} className={styles.field}>
      <span id={`${formId}-title-count`} className={styles.count}>{t('form.count', { count: title.length, max: LIMITS.title })}</span>
      <input id={`${formId}-title`} ref={titleRef} className={filledClass} value={title} maxLength={LIMITS.title} data-autofocus={startWith === 'form' ? true : undefined}
        aria-describedby={`${formId}-title-count`} onChange={event => { setTitle(event.target.value); setAiFilled(false) }} />
    </Field>
    <Field id={`${formId}-scenario`} label={t('scenario')} required requiredText={t('form.required')} className={styles.field}>
      <span id={`${formId}-scenario-count`} className={styles.count}>{t('form.count', { count: scenario.length, max: LIMITS.scenario })}</span>
      <textarea id={`${formId}-scenario`} className={item ? filledClass : `${styles.scenarioCreate}${filledClass ? ` ${filledClass}` : ''}`} rows={item ? 6 : 9} value={scenario} maxLength={LIMITS.scenario}
        aria-describedby={describedBy(`${formId}-scenario-count`, `${formId}-scenario-hint`)}
        onChange={event => { setScenario(event.target.value); setAiFilled(false) }} />
      <FieldHint id={`${formId}-scenario-hint`}>{t('form.scenarioHint')}</FieldHint>
    </Field>
    {failure !== null && !duplicate && <FormError role="alert" className={styles.error}>{errorMessage(t, failure)}</FormError>}
  </form>

  return <Dialog
    title={t(item ? 'form.editTitle' : 'form.createTitle')}
    description={item ? undefined : t('form.createLead')}
    onClose={onClose}
    closeOnBackdrop={false}
    size={item ? 'medium' : 'wide'}
    footer={<>
      <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
      <Button variant="dark" type="submit" form={formId} disabled={!ready || busy}>{t(item ? 'form.save' : 'form.createSubmit')}</Button>
    </>}
  >
    {item ? form : <div className={styles.split}>
      {form}
      <section className={styles.ai} aria-labelledby={`${formId}-ai`} tabIndex={startWith === 'ai' ? -1 : undefined} data-autofocus={startWith === 'ai' ? true : undefined}>
        <header className={styles.aiHeader}>
          <h3 id={`${formId}-ai`} className={styles.aiTitle}><SparkleIcon size={16} />{t('side.ai')}</h3>
          <p className={styles.aiLead}>{t('form.aiLead')}</p>
        </header>
        <AiDraftPanel courseId={null} current={{ title, scenario }} blocked={busy} onApply={applyDraft} />
      </section>
    </div>}
  </Dialog>
}

function InfoIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="9" /><path d="M12 8v5M12 16h.01" />
  </svg>
}
