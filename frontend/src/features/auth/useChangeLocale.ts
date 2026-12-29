import { useState } from 'react'
import { api } from '../../contract/classroomClient'
import { announceSessionChange } from '../../contract/sessionEvents'
import { applyLocale } from '../../i18n'
import type { Locale } from '../../i18n/locale'
import { useT } from '../../i18n/useT'
import { useAuth, type Account } from './AuthContext'

// The choices made on this tab, from whichever menu: saved one after another, so the server keeps
// the last one made. `kept` is the last one saved while others were still on their way.
let latest = 0
let unsaved = 0
let queue: Promise<unknown> = Promise.resolve()
let kept: Account | null = null

/**
 * Switch the interface language. Signed in, the choice is also saved to the account and the
 * context is updated, so a later refresh does not put the old value back; if saving fails the
 * previous language comes back and `failure` explains why. A choice that a newer one has overtaken
 * changes nothing when its answer arrives. The other tabs of this account are told to read it
 * again. Resolves to whether it was kept (the phone language list closes only then).
 */
export function useChangeLocale() {
  const { locale } = useT('shell')
  const { account, replaceAccount } = useAuth()
  const [failure, setFailure] = useState<unknown>(null)
  const [saving, setSaving] = useState(false)

  async function changeLocale(value: Locale): Promise<boolean> {
    const previousLocale = account?.locale ?? locale
    const turn = ++latest
    setFailure(null)
    try {
      await applyLocale(value, { keepPage: true })
    } catch (error) {
      // 語言檔沒下載到：畫面維持原本的語言
      if (turn === latest) setFailure(error)
      return false
    }
    // 下載語言檔的期間又選了別的：以最後一次為準，這次不寫進帳號
    if (turn !== latest) return false
    if (!account) return true
    setSaving(true)
    if (unsaved++ === 0) kept = null
    const write = queue.then(() => api('/account/locale', 'PUT', { locale: value }))
    queue = write.catch(() => undefined)
    try {
      const saved: Account = await write
      kept = saved
      announceSessionChange()
      if (turn !== latest) return false
      replaceAccount(saved)
      return true
    } catch (error) {
      if (turn !== latest) return false
      if (kept) replaceAccount(kept)
      await applyLocale((kept?.locale as Locale | undefined) ?? previousLocale).catch(() => undefined)
      setFailure(error ?? new Error('locale update failed'))
      return false
    } finally {
      unsaved--
      setSaving(false)
    }
  }

  return { changeLocale, saving, failure }
}
