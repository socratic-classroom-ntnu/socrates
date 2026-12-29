import { act, fireEvent, screen } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { keepResource, resourceGeneration } from '../../../contract/resourceCache'
import { mockApi, renderAt, signedIn } from '../../../testing/pageHarness'
import { TeacherCoursePage } from './TeacherCoursePage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '',
  code: '3CKTGE7Q', code_enabled: true, allow_guest: false, student_count: 35, activity_count: 1,
  available_actions: ['update', 'create_activity'],
}
const activities = {
  role: 'teacher',
  items: [{
    id: 'a-1', title: '電車難題', status: 'scheduled', starts_at: 1_900_000_000, ends_at: 1_900_100_000,
    has_unpublished_changes: false, available_actions: ['start_now', 'end_now', 'delete', 'update', 'copy'],
  }],
}

function open(url: string) {
  keepResource('/courses/c-1?role=teacher', { ...course, name: '舊課名' }, resourceGeneration())
  keepResource('/courses/c-1/activities?role=teacher', activities, resourceGeneration())
  const reads: Record<string, { resolve(value: unknown): void; reject(error: unknown): void }[]> = {}
  const later = (path: string) => () => new Promise((resolve, reject) => { (reads[path] ??= []).push({ resolve, reject }) })
  mockApi({
    'GET /auth/me': { ...signedIn, locale: 'zh-Hant' },
    'GET /courses/c-1?role=teacher': later('course'),
    'GET /courses/c-1/activities?role=teacher': later('activities'),
  })
  renderAt(url, '/teach/courses/:courseId/*', <TeacherCoursePage />)
  return reads
}

test('kept activity cards show at once but cannot be acted on until the new read', async () => {
  const reads = open('/teach/courses/c-1')
  const start = await screen.findByRole('button', { name: '開始活動' })
  const more = screen.getByRole('button', { name: /更多動作/ })
  expect(start).toBeDisabled()
  expect(more).toBeDisabled()
  expect(screen.getByRole('link', { name: '電車難題' })).toHaveAttribute('href', '/teach/activities/a-1')
  await act(async () => { reads.activities[0].reject(new ApiError(0, 'Network Error')) })
  expect(start).toBeDisabled()
  expect(screen.getByRole('alert')).toHaveTextContent('讀不到最新內容')
  fireEvent.click(screen.getByRole('button', { name: '重試' }))
  await act(async () => { reads.activities[1].resolve(activities) })
  expect(screen.getByRole('button', { name: '開始活動' })).toBeEnabled()
  expect(screen.getByRole('button', { name: /更多動作/ })).toBeEnabled()
})

test('the settings form opens only with the new read, after a retry if it failed', async () => {
  const reads = open('/teach/courses/c-1/settings')
  await screen.findByRole('heading', { level: 1, name: '舊課名' })
  expect(screen.queryByRole('textbox', { name: /課程名稱/ })).not.toBeInTheDocument()
  await act(async () => { reads.course[0].reject(new ApiError(0, 'Network Error')) })
  expect(screen.getByRole('alert')).toHaveTextContent('讀不到最新內容')
  expect(screen.queryByRole('textbox', { name: /課程名稱/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '重試' }))
  await act(async () => { reads.course[1].resolve(course) })
  expect(await screen.findByRole('textbox', { name: /課程名稱/ })).toHaveValue('科技倫理')
})

test('inviting waits for the new read of the course, and a failed one can be retried', async () => {
  const reads = open('/teach/courses/c-1')
  const invite = await screen.findByRole('button', { name: '邀請學生' })
  expect(invite).toBeDisabled()
  await act(async () => { reads.course[0].reject(new ApiError(0, 'Network Error')) })
  expect(invite).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: '重試' }))
  await act(async () => { reads.course[1].resolve(course) })
  expect(invite).toBeEnabled()
})
