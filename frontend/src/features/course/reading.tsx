import { useT } from '../../i18n/useT'

/**
 * 老師端「閱讀用」的名稱：後端照帳號語言給譯文（translated_*），沒有就是原文。
 * 編輯欄位、送回後端的內容和「是不是同一題」的比對一律用原文（name、title、scenario），不要用這裡的。
 */
export const shownName = (course: { name: string; translated_name?: string | null }) => course.translated_name ?? course.name
export const shownTitle = (item: { title: string; translated_title?: string | null }) => item.translated_title ?? item.title
export const shownScenario = (item: { scenario: string; translated_scenario?: string | null }) => item.translated_scenario ?? item.scenario

/** 確認視窗上顯示的是譯文時，下面補一行原文，老師才認得出是哪一個；`original` 沒有就不顯示。 */
export function OriginalName({ original }: { original: string | null | undefined }) {
  const { t } = useT('common')
  return original ? <p className="dialog__text">{t('translation.originalName', { name: original })}</p> : null
}
