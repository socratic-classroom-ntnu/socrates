import { act, fireEvent, render, screen } from '@testing-library/react'
import { fullPage, listenForPreloadErrors } from '../../app/chunkLoad'
import { ApiError, api } from '../../contract/classroomClient'
import i18n, { localeLoaders } from '../../i18n'
import { NAMESPACES, resources } from '../../i18n/resources'
import { AuthProvider } from './AuthContext'
import { LanguageSwitcher } from './LanguageSwitcher'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

test('a language file that fails to download does not reload the page, and can be tried again', async () => {
  jest.mocked(api).mockRejectedValue(new ApiError(401, 'LOGIN_REQUIRED'))
  const reload = jest.spyOn(fullPage, 'reload').mockImplementation(() => undefined)
  const stop = listenForPreloadErrors()
  const original = localeLoaders.en
  NAMESPACES.forEach(ns => i18n.removeResourceBundle('en', ns))
  // what Vite's preload helper does when the file of a dynamic import does not arrive
  localeLoaders.en = () => {
    const error = new Error('Failed to fetch dynamically imported module')
    window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }))
    return Promise.reject(error)
  }
  render(<AuthProvider><input aria-label="name" /><LanguageSwitcher /></AuthProvider>)
  fireEvent.change(screen.getByLabelText('name'), { target: { value: 'typed' } })
  await act(async () => { fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en' } }) })

  expect(reload).not.toHaveBeenCalled()
  expect(screen.getByRole('alert')).toBeInTheDocument()
  expect(i18n.language).toBe('zh-Hant')
  expect(screen.getByLabelText('name')).toHaveValue('typed')

  localeLoaders.en = () => Promise.resolve({ default: resources.en })
  await act(async () => { fireEvent.change(screen.getByRole('combobox'), { target: { value: 'en' } }) })
  expect(i18n.language).toBe('en')
  localeLoaders.en = original
  stop()
  reload.mockRestore()
})
