import { StrictMode } from 'react'
import { act, screen, waitFor } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { TeacherCoursePage } from './TeacherCoursePage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const ORIGINAL = '科技倫理', TRANSLATED = 'Technology ethics'
const course = {
  role: 'teacher', id: 'c-1', name: ORIGINAL, teacher_name: 'Wang', intro: '每週一則', goals: '',
  code: '3CKTGE7Q', code_enabled: true, allow_guest: false, student_count: 0, activity_count: 0,
  available_actions: ['update', 'create_activity'],
}

type Fields = { name: string; intro: string }
type Setup = { enabled?: boolean; connected?: boolean; en?: Fields; es?: Fields; post?: () => unknown; strict?: boolean }

/** A course page over a server that keeps the translations between openings, as the real one does. */
function server({ enabled = true, connected = true, en = { name: 'missing', intro: 'missing' }, es = { name: 'ready', intro: 'ready' }, post, strict }: Setup = {}) {
  const state: Record<string, Fields> = { en: { ...en }, es: { ...es } }
  const view = () => ({
    enabled, connected,
    locales: Object.entries(state).map(([locale, fields]) => {
      const statuses = Object.values(fields)
      const wanted = statuses.some(status => ['missing', 'stale', 'failed'].includes(status))
      return {
        locale,
        fields: Object.entries(fields).map(([field, status]) => ({ field, status })),
        available_actions: enabled && connected && wanted && !statuses.includes('pending') ? ['generate'] : ['edit'],
      }
    }),
  })
  const generate = (locale: string) => async () => {
    if (post) await post()
    for (const field of ['name', 'intro'] as const) if (state[locale][field] === 'missing') state[locale][field] = 'ready'
    return view()
  }
  const open = () => {
    const calls = mockApi({
      'GET /auth/me': { ...signedInTeacher, locale: 'zh-Hant' },
      'GET /courses/c-1?role=teacher': () => state.en.name === 'ready' ? { ...course, translated_name: TRANSLATED } : course,
      'GET /courses/c-1/activities?role=teacher': { role: 'teacher', items: [] },
      'GET /courses/c-1/translations': view,
      'POST /courses/c-1/translations/en': generate('en'),
      'POST /courses/c-1/translations/es': generate('es'),
    })
    const page = <TeacherCoursePage />
    const shown = renderAt('/teach/courses/c-1', '/teach/courses/:courseId/*', strict ? <StrictMode>{page}</StrictMode> : page)
    return { calls, close: shown.unmount, posts: () => calls.filter(call => call.key.startsWith('POST ')) }
  }
  return { state, open }
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name })
/** The page is up and the background work has had every chance to send something. */
async function settled(calls: { key: string }[]) {
  await heading(ORIGINAL)
  await waitFor(() => expect(calls.map(call => call.key)).toContain('GET /courses/c-1/translations'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
}

test('the first opening fills a language never translated, the second asks for nothing', async () => {
  const { open } = server()
  const first = open()
  expect(await heading(TRANSLATED)).toBeInTheDocument()
  expect(first.posts()).toEqual([{ key: 'POST /courses/c-1/translations/en', body: { force: false, missing_only: true } }])
  first.close()

  const second = open()
  await heading(TRANSLATED)
  await waitFor(() => expect(second.calls.map(call => call.key)).toContain('GET /courses/c-1/translations'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(second.posts()).toHaveLength(0)
})

test('the page is there while the translation is still being written', async () => {
  let finish = () => {}
  const { open } = server({ post: () => new Promise<void>(resolve => { finish = resolve }) })
  const { posts } = open()
  expect(await heading(ORIGINAL)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '新增活動' })).toBeInTheDocument()
  await waitFor(() => expect(posts()).toHaveLength(1))
  await act(async () => finish())
  expect(await heading(TRANSLATED)).toBeInTheDocument()
})

test('a page mounted twice asks once', async () => {
  const { open } = server({ strict: true })
  const { posts } = open()
  await heading(TRANSLATED)
  expect(posts()).toHaveLength(1)
})

test('one language missing only its description is filled although its name failed', async () => {
  const { open } = server({ en: { name: 'failed', intro: 'missing' } })
  const { posts } = open()
  await waitFor(() => expect(posts()).toHaveLength(1))
  expect(posts()[0].body).toEqual({ force: false, missing_only: true })
})

test.each<[string, Setup]>([
  ['everything is translated', { en: { name: 'ready', intro: 'same' } }],
  ['the earlier try failed', { en: { name: 'failed', intro: 'failed' } }],
  ['the original changed since', { en: { name: 'stale', intro: 'ready' } }],
  ['the teacher has no AI connection', { connected: false }],
  ['translation is turned off', { enabled: false }],
])('nothing is sent and nothing is said when %s', async (_, setup) => {
  const { open } = server(setup)
  const { calls, posts } = open()
  await heading(setup.en?.name === 'ready' ? TRANSLATED : ORIGINAL)
  await waitFor(() => expect(calls.map(call => call.key)).toContain('GET /courses/c-1/translations'))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(posts()).toHaveLength(0)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('a language another tab is writing is waited for, not asked for', async () => {
  jest.useFakeTimers()
  try {
    const { open, state } = server({ en: { name: 'pending', intro: 'pending' } })
    const { posts } = open()
    await act(async () => { await jest.advanceTimersByTimeAsync(3100) })
    expect(await heading(ORIGINAL)).toBeInTheDocument()
    state.en = { name: 'ready', intro: 'ready' }
    await act(async () => { await jest.advanceTimersByTimeAsync(3100) })
    expect(await heading(TRANSLATED)).toBeInTheDocument()
    expect(posts()).toHaveLength(0)
  } finally {
    jest.useRealTimers()
  }
})

test('a refused request leaves the page as it was and is not repeated', async () => {
  const { open } = server({ post: () => { throw new ApiError(429, 'RATE_LIMITED') } })
  const { calls, posts } = open()
  await settled(calls)
  expect(posts()).toHaveLength(1)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('someone who cannot open the course as its teacher asks for nothing', async () => {
  const calls = mockApi({
    'GET /auth/me': signedInTeacher,
    'GET /courses/c-1?role=teacher': () => { throw new ApiError(404, 'COURSE_NOT_FOUND') },
    'GET /courses/c-1/activities?role=teacher': () => { throw new ApiError(404, 'COURSE_NOT_FOUND') },
  })
  renderAt('/teach/courses/c-1', '/teach/courses/:courseId/*', <TeacherCoursePage />)
  await screen.findByRole('heading', { name: '找不到這門課' })
  expect(calls.filter(call => call.key.includes('/translations'))).toHaveLength(0)
})
