import { api } from '../../../contract/classroomClient'
import type { components } from '../../../contract/classroomTypes'

export type Translations = components['schemas']['TranslationsView']
export type TranslationLocale = components['schemas']['TranslationLocaleView']
export type TranslationKind = 'activities' | 'courses'

export const translationsPath = (kind: TranslationKind, id: string) => `/${kind}/${id}/translations`

const UNWRITTEN = ['missing', 'stale', 'failed']

/**
 * Asks for every language that has no translation yet, and returns how many are still without one.
 * A language that fails is not an error here: its readers see the original.
 */
export async function translateMissing(kind: TranslationKind, id: string): Promise<number> {
  const path = translationsPath(kind, id)
  const asked = new Set<string>()
  let view: Translations = await api(path)
  // Twice: the first answers can tell which language the original is in, leaving another one missing.
  for (let round = 0; round < 2; round += 1) {
    const wanted = view.locales.filter(entry => entry.available_actions.includes('generate') && !asked.has(entry.locale))
    if (!wanted.length) break
    wanted.forEach(entry => asked.add(entry.locale))
    await Promise.all(wanted.map(entry => Promise.resolve(api(`${path}/${entry.locale}`, 'POST', { force: false })).catch(() => null)))
    view = await api(path)
  }
  if (!view.enabled || !view.connected) return 0
  return view.locales.filter(entry => entry.fields.some(field => UNWRITTEN.includes(field.status))).length
}
