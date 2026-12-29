import type { components } from '../../../contract/classroomTypes'
import type { Resource } from '../../../contract/useResource'
import { useLocalizedResource } from '../../../shared/useLocalizedResource'

/** 主流程題庫（題庫商店、我的練習、老師挑題共用）；譯文由後端照帳號語言給，前端不存。 */
export function useBankTopics(): Resource<Array<components['schemas']['PracticeTopic']>> {
  return useLocalizedResource('/solo/practice/bank', { keep: true })
}
