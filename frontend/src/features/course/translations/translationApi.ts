import { api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'
import { errorCode } from '../../../i18n/errors'

export type Translations = components['schemas']['TranslationsView']
export type TranslationLocale = components['schemas']['TranslationLocaleView']
export type TranslationKind = 'activities' | 'courses'

export const translationsPath = (kind: TranslationKind, id: string) => `/${kind}/${id}/translations`

const UNWRITTEN = ['missing', 'stale', 'failed']

/** untranslated: languages left without a translation; pending: some are still being written;
 * refused: the languages whose request came back with an error, and one of the errors. */
export type Translated = { untranslated: number; pending: boolean; refused?: { locales: string[]; error: unknown } }

/**
 * Asks for every language that has no translation yet, and returns where that left them.
 * A language that fails is not thrown here: its readers see the original. A read that fails is:
 * then nothing is known.
 */
export async function translateMissing(kind: TranslationKind, id: string): Promise<Translated> {
  const path = translationsPath(kind, id)
  const asked = new Set<string>()
  const errors = new Map<string, unknown>()
  let view: Translations = await api(path)
  // Twice: the first answers can tell which language the original is in, leaving another one missing.
  for (let round = 0; round < 2; round += 1) {
    const wanted = view.locales.filter(entry => entry.available_actions.includes('generate') && !asked.has(entry.locale))
    if (!wanted.length) break
    wanted.forEach(entry => asked.add(entry.locale))
    await Promise.all(wanted.map(entry => Promise.resolve(api(`${path}/${entry.locale}`, 'POST', { force: false })).catch((error: unknown) => {
      // Someone else is writing it: the view shows that
      if (errorCode(error) !== 'TRANSLATION_IN_PROGRESS') errors.set(entry.locale, error)
    })))
    view = await api(path)
  }
  const having = (statuses: string[]) => view.locales.filter(entry => entry.fields.some(field => statuses.includes(field.status)))
  // One that got written all the same (another tab) is not reported
  const still = having(UNWRITTEN).map(entry => entry.locale).filter(locale => errors.has(locale))
  const refused = still.length ? { refused: { locales: still, error: errors.get(still[0]) } } : {}
  if (!view.enabled || !view.connected) return { untranslated: 0, pending: false, ...refused }
  return { untranslated: having(UNWRITTEN).length, pending: having(['pending']).length > 0, ...refused }
}
