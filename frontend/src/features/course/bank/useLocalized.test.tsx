import { act, render, screen } from '@testing-library/react'
import { api } from '../../../contract/classroomClient'
import { signedIn } from '../../../testing/pageHarness'
import { AuthProvider, useAuth } from '../../auth/AuthContext'
import { useBankTopics } from './useLocalized'

jest.mock('../../../contract/classroomClient', () => ({ ApiError: class extends Error {}, api: jest.fn(), setCSRF: jest.fn() }))

const topic = (title: string) => [{ id: 'trolley', title, body: title, category: 'life', recommended: true }]

function Page() {
  const topics = useBankTopics()
  const { account, replaceAccount } = useAuth()
  return <>
    <p>{topics.data?.[0].title}</p>
    <button onClick={() => replaceAccount({ ...account!, locale: 'en' })}>switch</button>
  </>
}

test('the bank is read again, from the server, once the account language changes', async () => {
  let title = '電車難題'
  jest.mocked(api).mockImplementation(async (path: string) => path === '/auth/me' ? signedIn : topic(title))
  render(<AuthProvider><Page /></AuthProvider>)
  expect(await screen.findByText('電車難題')).toBeInTheDocument()
  title = 'The trolley problem'
  await act(async () => { screen.getByText('switch').click() })
  expect(await screen.findByText('The trolley problem')).toBeInTheDocument()
})
