import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../contract/classroomClient'
import { applyLocale } from '../i18n'
import { mockApi, renderAt } from '../testing/pageHarness'
import { LanguageSwitcher, languageServer, switchLanguage } from '../testing/languageSwitch'
import { StaleLanguageBanner } from '../features/auth/StaleLanguageBanner'
import { useLocalizedResource } from './useLocalizedResource'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
afterEach(async () => { await act(async () => { await applyLocale('zh-Hant') }) })

function Title() {
  const { data } = useLocalizedResource<{ title: string }>('/thing')
  return <p>{data?.title}</p>
}

test('content that could not be read again is said to be in the old language, with a way to retry', async () => {
  const server = languageServer()
  let down = false
  mockApi({
    ...server.routes,
    'GET /thing': () => {
      if (down) throw new ApiError(500, 'BOOM')
      return { title: server.say('電車難題', 'The trolley problem') }
    },
  })
  renderAt('/', '/', <><StaleLanguageBanner /><LanguageSwitcher /><Title /></>)
  expect(await screen.findByText('電車難題')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()
  down = true
  await switchLanguage('en')
  expect(await screen.findByRole('alert')).toHaveTextContent('Some text is still in the previous language.')
  expect(screen.getByText('電車難題')).toBeInTheDocument()
  down = false
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
  expect(await screen.findByText('The trolley problem')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})
