import { act, fireEvent, screen } from '@testing-library/react'
import { ApiError } from '../contract/classroomClient'
import { peekResource } from '../contract/resourceCache'
import { HomePage } from '../features/course/home/HomePage'
import { StudentCoursePage } from '../features/course/learn/StudentCoursePage'
import { MyDialoguesPage } from '../features/course/practice/MyDialoguesPage'
import { SoloActivityPage } from '../features/solo-activity/SoloActivityPage'
import { mockApi, renderAt, signedIn } from '../testing/pageHarness'
import { AppShell } from './AppShell'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), typedApi: jest.fn() }
})

const never = () => new Promise(() => {})
const later = Math.floor(Date.now() / 1000) + 86400
const ACTIVITY = { activity_id: 'a-1', title: '第三週倫理討論', course_id: 'c-1', course_name: '哲學導論', status: 'open', starts_at: null, ends_at: later, attempt: null, practice: false }
const COURSE = { role: 'student', id: 'c-1', name: '哲學導論', teacher_name: '王思齊', intro: '', code: null, display_name: '小美' }
const LIST = { role: 'student', items: [{ id: 'a-1', title: '第三週倫理討論', status: 'open', starts_at: null, ends_at: later, progress: 'not_started' }] }
const BANK = [{ id: 'trolley', title: '電車難題', body: '情境', category: 'life', recommended: true }]
const PRACTICE = {
  quota: { limit: 5, used_today: 1, remaining: 4 },
  dialogues: [{ activity_id: 'p-1', attempt_id: 't-1', topic_id: 'x', title: '我的那一題', body: '情境', category: 'tech', status: 'in_progress', created_at: later, updated_at: later, conclusion: null, conclusion_unconfirmed: false, available_actions: ['delete'] }],
}

const activityPage = () => renderAt('/learn/activities/a-1', '/learn/activities/:activityId', <SoloActivityPage />)
const start = () => screen.getByRole('button', { name: /開始/ })

test('the activity page seen before shows at once, and cannot be started until the new read answers', async () => {
  mockApi({ 'GET /solo/activities/a-1': ACTIVITY })
  const first = activityPage()
  await screen.findByRole('heading', { level: 1, name: '第三週倫理討論' })
  first.unmount()

  let answer!: (value: unknown) => void
  mockApi({ 'GET /solo/activities/a-1': () => new Promise(done => { answer = done }) })
  activityPage()
  expect(await screen.findByRole('heading', { level: 1, name: '第三週倫理討論' })).toBeInTheDocument()
  expect(start()).toBeDisabled()
  await act(async () => { answer(ACTIVITY) })
  expect(start()).toBeEnabled()
})

test.each([401, 403, 404, 410])('a %i on the reread takes the kept activity away', async status => {
  mockApi({ 'GET /solo/activities/a-1': ACTIVITY })
  const first = activityPage()
  await screen.findByRole('heading', { level: 1, name: '第三週倫理討論' })
  first.unmount()

  mockApi({ 'GET /solo/activities/a-1': () => Promise.reject(new ApiError(status, 'NO')) })
  activityPage()
  await act(async () => {})
  expect(screen.queryByText('第三週倫理討論')).toBeNull()
  expect(peekResource('/solo/activities/a-1')).toBeUndefined()
})

test('home and the course page seen before show at once', async () => {
  const lists = { teaching: [], learning: [{ id: 'c-1', name: '哲學導論', open_activity_count: 0, highlight: null }] }
  mockApi({ 'GET /courses': lists })
  const home = renderAt('/', '/', <HomePage />)
  await screen.findByRole('link', { name: '哲學導論' })
  home.unmount()
  mockApi({ 'GET /courses': never })
  const again = renderAt('/', '/', <HomePage />)
  expect(await screen.findByRole('link', { name: '哲學導論' })).toBeInTheDocument()
  again.unmount()

  mockApi({ 'GET /courses/c-1?role=student': COURSE, 'GET /courses/c-1/activities?role=student': LIST })
  const course = renderAt('/learn/courses/c-1', '/learn/courses/:courseId', <StudentCoursePage />)
  await screen.findByRole('link', { name: '第三週倫理討論' })
  course.unmount()
  mockApi({ 'GET /courses/c-1?role=student': never, 'GET /courses/c-1/activities?role=student': never })
  renderAt('/learn/courses/c-1', '/learn/courses/:courseId', <StudentCoursePage />)
  expect(await screen.findByRole('link', { name: '第三週倫理討論' })).toBeInTheDocument()
})

test('my practice seen before shows at once with nothing that starts or deletes; resuming stays a link', async () => {
  const open = () => renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
  mockApi({ 'GET /solo/practice/bank': BANK, 'GET /solo/practice': PRACTICE })
  const first = open()
  await screen.findByRole('link', { name: /接著聊|繼續/ })
  first.unmount()

  let answer!: (value: unknown) => void
  mockApi({ 'GET /solo/practice/bank': BANK, 'GET /solo/practice': () => new Promise(done => { answer = done }) })
  open()
  expect(await screen.findByRole('heading', { name: '我的那一題' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /接著聊|繼續/ })).toHaveAttribute('href', '/learn/activities/p-1/dialogue')
  expect(screen.getByRole('button', { name: /開始練習/ })).toBeDisabled()
  expect(screen.getByRole('button', { name: /我的那一題/ })).toBeDisabled()
  await act(async () => { answer(PRACTICE) })
  expect(screen.getByRole('link', { name: /接著聊|繼續/ })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /開始練習/ })).toBeEnabled()
})

test.each([
  ['/learn/courses/c-9', ['/courses/c-9?role=student', '/courses/c-9/activities?role=student']],
])('a student pointing at %s reads it ahead', async (href, paths) => {
  const calls = mockApi({ 'GET /auth/me': signedIn, ...Object.fromEntries(paths.map(path => [`GET ${path}`, {}])) })
  renderAt('/', '/', <AppShell><a href={href}>go</a></AppShell>)
  const link = await screen.findByRole('link', { name: 'go' })
  await act(async () => { fireEvent.pointerOver(link) })
  expect(calls.map(call => call.key)).toEqual(expect.arrayContaining(paths.map(path => `GET ${path}`)))
  expect(calls.map(call => call.key).filter(key => key.includes('attempts'))).toEqual([])
})

test.each(['pointerOver', 'pointerDown', 'focus'] as const)('%s on an activity link reads nothing of the activity', async event => {
  const calls = mockApi({ 'GET /auth/me': signedIn })
  renderAt('/', '/', <AppShell><a href="/learn/activities/a-9">go</a></AppShell>)
  const link = await screen.findByRole('link', { name: 'go' })
  await act(async () => { fireEvent[event](link) })
  expect(calls.map(call => call.key).filter(key => key.startsWith('GET /solo/activities/'))).toEqual([])
})

test('a guest pointing at 我的練習 does not ask for a list they do not have', async () => {
  const calls = mockApi({ 'GET /auth/me': { ...signedIn, kind: 'guest' } })
  renderAt('/', '/', <AppShell>x</AppShell>)
  const link = await screen.findByRole('link', { name: '我的練習' })
  await act(async () => { fireEvent.pointerEnter(link) })
  expect(calls.map(call => call.key)).not.toContain('GET /solo/practice')
})
