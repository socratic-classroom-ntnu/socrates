import { act, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../../contract/classroomClient'
import { announceSessionChange } from '../../contract/sessionEvents'
import i18n, { applyLocale, localeLoaders } from '../../i18n'
import { NAMESPACES } from '../../i18n/resources'
import { mockApi, renderAt, signedIn } from '../../testing/pageHarness'
import { LanguageSwitcher, switchLanguage } from '../../testing/languageSwitch'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('../../contract/sessionEvents', () => ({
  ...jest.requireActual<typeof import('../../contract/sessionEvents')>('../../contract/sessionEvents'),
  announceSessionChange: jest.fn(),
}))

beforeEach(() => { jest.mocked(announceSessionChange).mockClear() })
afterEach(async () => { await act(async () => { await applyLocale('zh-Hant') }) })

function open(save: (body: { locale: string }) => Promise<unknown>) {
  mockApi({ 'GET /auth/me': signedIn, 'PUT /account/locale': save })
  renderAt('/', '/', <LanguageSwitcher />)
}

test('the other tabs of the account are told once the language is saved', async () => {
  let finish: () => void = () => undefined
  open(body => new Promise(resolve => { finish = () => resolve({ ...signedIn, locale: body.locale }) }))
  await screen.findByRole('combobox', { name: '語言' })
  await switchLanguage('en')
  expect(announceSessionChange).not.toHaveBeenCalled()
  await act(async () => finish())
  expect(announceSessionChange).toHaveBeenCalledTimes(1)
})

test('a failure of an older choice does not undo the newer one', async () => {
  let failFirst: () => void = () => undefined
  open(body => body.locale === 'en'
    ? new Promise((_, reject) => { failFirst = () => reject(new ApiError(500, 'BOOM')) })
    : Promise.resolve({ ...signedIn, locale: body.locale }))
  await screen.findByRole('combobox', { name: '語言' })
  await switchLanguage('en')
  await switchLanguage('es')
  await act(async () => failFirst())
  await waitFor(() => expect(announceSessionChange).toHaveBeenCalledTimes(1))
  expect(i18n.language).toBe('es')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('when the newest choice fails, the last saved language comes back', async () => {
  let finishFirst: () => void = () => undefined
  open(body => body.locale === 'en'
    ? new Promise(resolve => { finishFirst = () => resolve({ ...signedIn, locale: 'en' }) })
    : Promise.reject(new ApiError(500, 'BOOM')))
  await screen.findByRole('combobox', { name: '語言' })
  await switchLanguage('en')
  await switchLanguage('es')
  await act(async () => finishFirst())
  await waitFor(() => expect(i18n.language).toBe('en'))
  expect(screen.getByRole('alert')).toBeInTheDocument()
})

test('when the language file cannot be downloaded the language stays and an error shows', async () => {
  const save = jest.fn(() => Promise.resolve(signedIn))
  open(save)
  await screen.findByRole('combobox', { name: '語言' })
  const load = localeLoaders.es
  const spanish = NAMESPACES.map(ns => [ns, i18n.getResourceBundle('es', ns)] as const)
  NAMESPACES.forEach(ns => i18n.removeResourceBundle('es', ns))
  localeLoaders.es = () => Promise.reject(new Error('offline'))
  try {
    await switchLanguage('es')
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(i18n.language).toBe('zh-Hant')
    expect(save).not.toHaveBeenCalled()
  } finally {
    localeLoaders.es = load
    spanish.forEach(([ns, bundle]) => i18n.addResourceBundle('es', ns, bundle))
  }
})
