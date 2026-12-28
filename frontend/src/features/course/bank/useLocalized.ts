import { useEffect, useRef } from 'react'
import type { components } from '../../../contract/classroomTypes'
import { useResource, type Resource } from '../../../contract/useResource'
import { useAccountLocale } from '../../auth/AuthContext'

/**
 * GET something the server answers in the account's language, and read it again after the language
 * changes (the texts shown stay until the new ones arrive).
 */
export function useLocalizedResource<T>(path: string | null): Resource<T> {
  const resource = useResource<T>(path)
  const locale = useAccountLocale()
  const read = useRef(locale)
  const { reload } = resource
  useEffect(() => {
    if (read.current === locale) return
    read.current = locale
    void reload()
  }, [locale, reload])
  return resource
}

/** 主流程題庫（題庫商店、我的練習、老師挑題共用）；譯文由後端照帳號語言給，前端不存。 */
export function useBankTopics(): Resource<Array<components['schemas']['PracticeTopic']>> {
  return useLocalizedResource('/solo/practice/bank')
}
