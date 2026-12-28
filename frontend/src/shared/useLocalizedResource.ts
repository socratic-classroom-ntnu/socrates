import { createContext, useContext, useEffect, useRef } from 'react'
import { useResource, type Resource } from '../contract/useResource'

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
 * changes (the texts shown stay until the new ones arrive).
 */
export function useLocalizedResource<T>(path: string | null): Resource<T> {
  const resource = useResource<T>(path)
  const locale = useAccountLocale()
  const read = useRef({ path, locale })
  const { reload } = resource
  useEffect(() => {
    const before = read.current
    read.current = { path, locale }
    // Another path is being read already, in the new language.
    if (before.path === path && before.locale !== locale) void reload()
  }, [path, locale, reload])
  return resource
}
