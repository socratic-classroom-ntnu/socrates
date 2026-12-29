import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { getAIConnection, getAIConnectionUsage, setAIConnectionMode, type AIConnectionView } from '../../contract/classroomClient'
import { peekResource } from '../../contract/resourceCache'
import { applyLocale } from '../../i18n'
import { AIConnectionPage } from './AIConnectionPage'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, setCSRF: actual.setCSRF, getAIConnection: jest.fn(), setAIConnectionMode: jest.fn(), getAIConnectionUsage: jest.fn() }
})
const { setCSRF } = jest.requireMock<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')

const own = { adapter: 'openrouter', model: 'm', base_url: null, name: 'OpenRouter', key_last4: '7K2M', enabled: true, key_usable: true, effort: 'medium' as const, effort_adjustable: false }
const view: AIConnectionView = { mode: 'own', system: { available: true, model: 's', effort: 'medium', effort_adjustable: false }, own }

test.each([['another account', 'u-2', false], ['the same account', 'u-1', true]])('an answer that arrives for %s', async (_, next, kept) => {
  await applyLocale('zh-Hant')
  setCSRF('t1', 'u-1')
  jest.mocked(getAIConnection).mockResolvedValue(view)
  jest.mocked(getAIConnectionUsage).mockResolvedValue({ status: 'none', adapter: null, used: null, limit: null, remaining: null, limit_reset: null })
  let answer: (value: AIConnectionView) => void = () => undefined
  jest.mocked(setAIConnectionMode).mockImplementation(() => new Promise(resolve => { answer = resolve }))
  render(<AIConnectionPage />)
  fireEvent.click(await screen.findByRole('radio', { name: /^系統提供/ }))
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '確認' })) })

  setCSRF('t2', next)
  await act(async () => { answer({ ...view, mode: 'system' }) })
  expect(peekResource<AIConnectionView>('/ai-settings/connection')?.mode === 'system').toBe(kept)
})
