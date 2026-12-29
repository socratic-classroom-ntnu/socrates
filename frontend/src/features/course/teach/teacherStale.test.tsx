import { act, render, screen } from '@testing-library/react'
import { AdminPage } from '../../admin/AdminPage'
import { MemoryRouter } from 'react-router-dom'
import { api, listToggles } from '../../../contract/classroomClient'
import { keepResource, resourceGeneration } from '../../../contract/resourceCache'
import { ActivityPageHeader } from './ActivityPageHeader'
import { prefetchActivityPage } from './prefetchActivityPage'

jest.mock('../../../contract/classroomClient', () => ({
  ...jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient'),
  api: jest.fn(), listToggles: jest.fn(),
}))
jest.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ refresh: jest.fn() }) }))

const request = api as jest.Mock
const keep = (path: string, data: unknown) => keepResource(path, data, resourceGeneration())
const setConnection = (value: unknown) => Object.defineProperty(navigator, 'connection', { configurable: true, value })

beforeEach(() => { request.mockReset().mockReturnValue(new Promise(() => {})) })
afterEach(() => setConnection(undefined))

test('end early is disabled until the activity has been read again', async () => {
  const detail = { available_actions: ['end_now'], draft: { title: 'T' }, translated_title: null }
  keep('/activities/a-1', detail)
  let answer!: (value: unknown) => void
  request.mockReturnValue(new Promise(resolve => { answer = resolve }))
  render(<MemoryRouter><ActivityPageHeader current="live" onEnded={() => {}} activity={{
    activity_id: 'a-1', title: 'T', original_title: null, course_id: 'c-1', course_name: 'C', original_course_name: null, status: 'open', ends_at: null,
  }} /></MemoryRouter>)
  const end = screen.getByRole('button', { name: '提早結束' })
  expect(end).toBeDisabled()
  await act(async () => { answer(detail) })
  expect(end).toBeEnabled()
})

test('admin switches are disabled while the list shown is the kept one', async () => {
  const row = { key: 'group_mode', name: '多人模式', description: '', enabled: false, updated_at: null, updated_by_name: null, disable_warning: null, enable_blocked: null }
  keep('/admin/toggles', [row])
  let answer!: (value: unknown) => void
  ;(listToggles as jest.Mock).mockReturnValue(new Promise(resolve => { answer = resolve }))
  render(<MemoryRouter><AdminPage tab="toggles" /></MemoryRouter>)
  const toggle = screen.getByRole('switch', { name: '多人模式' })
  expect(toggle).toBeDisabled()
  expect(screen.getByRole('status')).toBeInTheDocument()
  await act(async () => { answer([row]) })
  expect(toggle).toBeEnabled()
})

test('pointing at an activity reads its page ahead', () => {
  prefetchActivityPage('a-2')
  expect(request.mock.calls.map(call => call[0])).toEqual(['/solo/activities/a-2/progress', '/activities/a-2'])
})

test('nothing is read ahead when saving data', () => {
  setConnection({ saveData: true })
  prefetchActivityPage('a-3')
  expect(request).not.toHaveBeenCalled()
})
