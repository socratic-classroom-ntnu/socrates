// 測試用：假後端照「帳號存好的語言」回文字，跟真的後端一樣；切語言走真的 LanguageSwitcher（先換介面、再存帳號）。
import { act, fireEvent, screen } from '@testing-library/react'
import { LanguageSwitcher } from '../features/auth/LanguageSwitcher'
import { signedIn } from './pageHarness'

export { LanguageSwitcher }

export function languageServer(account: Record<string, unknown> = signedIn) {
  let saved = 'zh-Hant'
  let release: (() => void) | null = null
  let held: Promise<void> | null = null
  return {
    /** What the server answers now: `zh` until English is saved on the account. */
    say: (zh: string, en: string) => saved === 'en' ? en : zh,
    /** Keep the next saves waiting until `finishSaving`. */
    holdSaving() { held = new Promise(resolve => { release = resolve }) },
    async finishSaving() { await act(async () => { release?.(); held = null }) },
    routes: {
      'GET /auth/me': () => ({ ...account, locale: saved }),
      'PUT /account/locale': async (body: { locale: string }) => {
        await held
        saved = body.locale
        return { ...account, locale: saved }
      },
    } as Record<string, unknown>,
  }
}

/** Choose a language in the first LanguageSwitcher on the page. */
export async function switchLanguage(locale: string) {
  await act(async () => { fireEvent.change(screen.getAllByRole('combobox', { name: /^(語言|Language)$/ })[0], { target: { value: locale } }) })
}
