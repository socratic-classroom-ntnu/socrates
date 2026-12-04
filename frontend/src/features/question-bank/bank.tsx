import type { components } from '../../contract/classroomTypes'
import { useT } from '../../i18n/useT'

// 型別一律取自產生的 classroomTypes（/bank/questions 的 response_model）
export type BankQuestion = components['schemas']['Question']
/** 搜尋結果的一列；開啟預覽後會帶上完整題目（BankQuestionDetail.question）。 */
export type BankItem = components['schemas']['BankQuestionSummary'] & Partial<Pick<components['schemas']['BankQuestionDetail'], 'question'>>
export type BankPage = components['schemas']['BankSearchResult']

export const BANK_PAGE_SIZE = 12
/** 題目是誰分享的；回傳的函式依目前語言組字。 */
export function useBankByline() {
  const { t } = useT('bank')
  return (item: BankItem) => (item.mine ? t('byline.mine') : t('byline.shared', { author: item.author || t('byline.otherTeacher') }))
}
export const bankSearchPath = (term: string, offset: number, limit = BANK_PAGE_SIZE) =>
  `/bank/questions?${new URLSearchParams({ q: term, offset: String(offset), limit: String(limit) })}`

export function BankTags({ tags }: { tags: string[] }) {
  const { t } = useT('bank')
  if (!tags.length) return null
  return <ul className="bank-tags" aria-label={t('tags')}>{tags.map(tag => <li key={tag}>#{tag}</li>)}</ul>
}
