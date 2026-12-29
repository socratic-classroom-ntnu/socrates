import { api } from '../../../contract/classroomClient'
import { dropResources } from '../../../contract/resourceCache'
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

/** written: something was asked for and answered; pending: another request is still writing. */
export type Backfilled = { written: boolean; pending: boolean }

export const isPending = (view: Translations) => view.locales.some(entry => entry.fields.some(field => field.status === 'pending'))

const backfills = new Map<string, Promise<Backfilled>>()

/**
 * The course's name and description in the languages that never had them, without the teacher
 * asking. It spends their quota, so what failed and what an older original left behind are not
 * asked for (the settings have the button), and the server refuses what is being written already.
 * A page mounted twice shares one run. Refusals are not told: readers see the original.
 */
export function backfillCourse(id: string): Promise<Backfilled> {
  const running = backfills.get(id)
  if (running) return running
  const run = fillMissing(id).finally(() => backfills.delete(id))
  backfills.set(id, run)
  return run
}

// What is kept and never shows a course's name or introduction
const NO_COURSE_TEXT = /^\/(teacher-bank|solo\/practice|ai-settings)\//

/** Drops the kept pages that may show this course's name or introduction: all but those above and other courses. */
export function dropCourseReads(id: string): void {
  dropResources(path => {
    const other = /^\/courses\/([^/?]+)/.exec(path)
    return !NO_COURSE_TEXT.test(path) && (other === null || other[1] === id)
  })
}

async function fillMissing(id: string): Promise<Backfilled> {
  const path = translationsPath('courses', id)
  const asked = new Set<string>()
  let written = false
  let view: Translations = await api(path)
  // Twice, as in translateMissing
  for (let round = 0; round < 2; round += 1) {
    const wanted = view.locales.filter(entry => entry.available_actions.includes('generate') && !asked.has(entry.locale)
      && entry.fields.some(field => field.status === 'missing'))
    if (!wanted.length) break
    wanted.forEach(entry => asked.add(entry.locale))
    await Promise.all(wanted.map(entry => Promise.resolve(api(`${path}/${entry.locale}`, 'POST', { force: false, missing_only: true }, undefined, { keepsCache: true }))
      .then(() => { written = true; dropCourseReads(id) }, () => undefined)))
    view = await api(path)
  }
  return { written, pending: isPending(view) }
}
