import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useResource, type Resource } from '../contract/useResource'
import { useReportStale } from './staleContent'

/**
 * The language saved on the account: what the server writes and picks text in; null while signed
 * out. AuthProvider gives it. It changes only once a switch is saved, later than the interface
 * language, so a read made on that change gets the new language and not the old one again.
 */
export const AccountLocaleContext = createContext<string | null>(null)

export function useAccountLocale(): string | null {
  return useContext(AccountLocaleContext)
}

/**
 * GET something the server answers in the account's language, and read it again after the language
 * changes (the texts shown stay until the new ones arrive). If that read fails, the page says the
 * texts are still in the old language and offers to read them once more.
 */
export function useLocalizedResource<T>(path: string | null, options?: { keep?: boolean }): Resource<T> {
  const resource = useResource<T>(path, options)
  const locale = useAccountLocale()
  const read = useRef({ path, locale })
  const { reload, data, error } = resource
  const shown = useRef(data)
  shown.current = data
  // What was on screen when the language changed. Still there next to an error means reading it in
  // the new language failed; any later answer replaces it, and with it the notice.
  const [old, setOld] = useState<T | null>(null)
  useEffect(() => {
    const before = read.current
    read.current = { path, locale }
    // Another path is being read already, in the new language.
    if (before.path === path && before.locale !== locale) {
      setOld(shown.current)
      void reload()
    }
  }, [path, locale, reload])
  useReportStale(old !== null && old === data && error !== null, reload)
  return resource
}
