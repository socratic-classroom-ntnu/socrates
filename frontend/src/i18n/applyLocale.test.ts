import i18n, { applyLocale, localeLoaders } from './index'
import { NAMESPACES, resources } from './resources'
import type { Locale } from './locale'

const original = { ...localeLoaders }
// setupTests 把四種語言都放好了：拿掉要測的，才會走真的非同步下載
const forget = (...locales: Locale[]) => locales.forEach(locale => NAMESPACES.forEach(ns => i18n.removeResourceBundle(locale, ns)))
function held(locale: 'en' | 'es') {
  let arrive: () => void = () => undefined
  localeLoaders[locale] = () => new Promise(resolve => { arrive = () => resolve({ default: resources[locale] }) })
  return () => arrive()
}

afterEach(() => { Object.assign(localeLoaders, original) })

test('a language that is not there yet is downloaded before the switch', async () => {
  forget('es')
  const done = applyLocale('es')
  expect(i18n.language).toBe('zh-Hant')
  await done
  expect(i18n.language).toBe('es')
  expect(i18n.t('common:loading')).not.toBe('loading')
})

test('a failed download keeps the current language', async () => {
  forget('es')
  localeLoaders.es = () => Promise.reject(new Error('offline'))
  await expect(applyLocale('es')).rejects.toThrow('offline')
  expect(i18n.language).toBe('zh-Hant')
  expect(document.documentElement.lang).toBe('zh-Hant')
})

test.each([['es', 'en'], ['en', 'es']] as const)('the last choice wins when %s arrives first', async (first, second) => {
  forget('en', 'es')
  const arrive = { es: held('es'), en: held('en') }
  const older = applyLocale('es')
  const newer = applyLocale('en')
  arrive[first]()
  await Promise.resolve()
  arrive[second]()
  await Promise.all([older, newer])
  expect(i18n.language).toBe('en')
})

test('going back to a loaded language is not undone by the download still on its way', async () => {
  forget('es')
  const arrive = held('es')
  const older = applyLocale('es')
  await applyLocale('zh-Hant')
  arrive()
  await older
  expect(i18n.language).toBe('zh-Hant')
})
