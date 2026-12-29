import { act, fireEvent, screen, within } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { keepResource, resourceGeneration } from '../../../contract/resourceCache'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { BankPage } from './BankPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn(),
    typedApi: (path: string, method: string) => api(path, method),
  }
})

const item = (scenario: string) => ({ id: 'trolley', title: '電車難題', scenario })

/** The page opened again: the old list is kept, the new read is in our hands. */
async function editOld() {
  keepResource('/teacher-bank/items', { items: [item('舊的情境')] }, resourceGeneration())
  const reads: { resolve(value: unknown): void; reject(error: unknown): void }[] = []
  mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /solo/trials/records': [],
    'GET /solo/practice/bank': [],
    'GET /teacher-bank/items': () => new Promise((resolve, reject) => { reads.push({ resolve, reject }) }),
  })
  renderAt('/teach/bank/mine', '/teach/bank/:tab', <BankPage />, <></>)
  fireEvent.click(await screen.findByRole('button', { name: '「電車難題」的更多動作' }))
  fireEvent.click(screen.getByRole('menuitem', { name: '編輯' }))
  return reads
}

test('editing waits for the new read and opens with its content', async () => {
  const reads = await editOld()
  expect(within(screen.getByRole('dialog')).getByRole('status')).toHaveTextContent('正在讀取最新內容')
  expect(screen.queryByDisplayValue('舊的情境')).not.toBeInTheDocument()
  await act(async () => { reads[0].resolve({ items: [item('新的情境')] }) })
  expect(await screen.findByDisplayValue('新的情境')).toBeInTheDocument()
})

test('a failed read says why and a retry opens the new content', async () => {
  const reads = await editOld()
  await act(async () => { reads[0].reject(new ApiError(0, 'Network Error')) })
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).getByRole('alert')).toHaveTextContent('讀不到最新內容')
  expect(screen.queryByDisplayValue('舊的情境')).not.toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: '重試' }))
  await act(async () => { reads[1].resolve({ items: [item('新的情境')] }) })
  expect(await screen.findByDisplayValue('新的情境')).toBeInTheDocument()
})
