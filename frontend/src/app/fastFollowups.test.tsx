import fs from 'node:fs'
import path from 'node:path'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { api, getEvalReport, getInteractionLog, getSystemAI, getVoiceAI, getVoiceReport } from '../contract/classroomClient'
import { keepResource, peekResource, resourceGeneration } from '../contract/resourceCache'
import { ReportsTab } from '../features/admin/ReportsTab'
import { SystemAITab } from '../features/admin/SystemAITab'
import { TeacherCoursePage } from '../features/course/teach/TeacherCoursePage'
import { CourseProjectorPage } from '../features/course/teach/ProjectorPages'
import { SETTLE_MS, TranslationBar } from '../features/course/teach/transcript/translation'
import { RereadNotice } from '../shared/RereadNotice'
import { mockApi, renderAt, signedIn, signedInTeacher } from '../testing/pageHarness'
import { AppShell } from './AppShell'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return {
    ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), typedApi: jest.fn(),
    getSystemAI: jest.fn(), getVoiceAI: jest.fn(), listSystemAIModels: jest.fn(), listVoiceAIModels: jest.fn(),
    getEvalReport: jest.fn(), getVoiceReport: jest.fn(), getInteractionLog: jest.fn(),
  }
})

const never = () => new Promise<never>(() => {})
const keep = (key: string, data: unknown) => keepResource(key, data, resourceGeneration())
const css = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')

test('rereading floats over the page, a failure stays in the page', () => {
  const view = render(<RereadNotice error={null} retry={() => {}} />)
  expect(screen.getByRole('status')).toHaveClass('loading')
  const rule = /\.loading \{[^}]*\}/.exec(css('shared/RereadNotice.module.css'))![0]
  expect(rule).toContain('position: fixed')
  expect(rule).toContain('pointer-events: none')
  view.rerender(<RereadNotice error={new Error('x')} retry={() => {}} />)
  expect(screen.getByRole('alert').closest('.loading')).toBeNull()
})

test('the projector puts no frame around the floating notice', async () => {
  keep('/courses/c-1?role=teacher', { id: 'c-1', name: '哲學導論', code: 'ABC123', code_enabled: true })
  mockApi({ 'GET /courses/c-1?role=teacher': never })
  renderAt('/teach/courses/c-1/projector', '/teach/courses/:courseId/projector', <CourseProjectorPage />)
  expect((await screen.findByRole('status')).parentElement).not.toHaveClass('reread')
})

test('the roster seen before shows at once and nobody can be removed from it until it is read again', async () => {
  keep('/courses/c-1?role=teacher', { id: 'c-1', name: '哲學導論', intro: '', code: 'ABC123', code_enabled: true, student_count: 1 })
  keep('/solo/courses/c-1/students', {
    course_id: 'c-1', course_name: '哲學導論', generated_at: 1_800_000_000, counted_activities: 0,
    summary: { total: 1, registered: 1, guests: 0, expired_guests: 0, deleted: 0 },
    students: [{ enrollment_id: 'e-1', kind: 'registered', display_name: '小美', email: null, joined_at: 1_800_000_000, last_activity_at: null, completed_activities: 0, guest_number: null }],
  })
  mockApi({ 'GET /auth/me': signedInTeacher, 'GET /courses/c-1?role=teacher': never, 'GET /solo/courses/c-1/students': never })
  renderAt('/teach/courses/c-1/students', '/teach/courses/:courseId/*', <TeacherCoursePage />)
  expect(await screen.findByRole('button', { name: /小美/ })).toBeDisabled()
})

test('system AI shows what was read before, with nothing that writes until it is read again', async () => {
  keep('/admin/system-ai', { configured: true, adapter: 'openrouter', model: 'old-model', key_last4: '7K2M', base_url: null, effort: null, effort_adjustable: false, updated_at: 1, updated_by: null, fallback_enabled: false })
  keep('/admin/voice-ai', { configured: false, voices: {}, default_voices: {}, updated_at: null, updated_by: null })
  let answer!: (value: unknown) => void
  jest.mocked(getSystemAI).mockReturnValue(new Promise(done => { answer = done }) as never)
  jest.mocked(getVoiceAI).mockReturnValue(never())
  render(<MemoryRouter><SystemAITab onError={() => {}} /></MemoryRouter>)
  expect(screen.getByText('old-model')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '更換' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '設定' })).toBeDisabled()
  await act(async () => { answer({ ...peekResource<object>('/admin/system-ai'), model: 'new-model' }) })
  expect(screen.getByText('new-model')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '更換' })).toBeEnabled()
})

test('system AI never fills a form from what was read before', () => {
  keep('/admin/system-ai', { configured: false, adapter: null, model: null, effort: null, fallback_enabled: false })
  jest.mocked(getSystemAI).mockReturnValue(never())
  jest.mocked(getVoiceAI).mockReturnValue(never())
  render(<MemoryRouter><SystemAITab onError={() => {}} /></MemoryRouter>)
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.getByRole('status')).toBeInTheDocument()
})

test('another range leaves the old report up until the new one is all there', async () => {
  const report = (scenario: string) => ({ scenario, runs: 0, leaked: 0, totals: [], cases: [] })
  const usage = { costed: true, sessions: [], totals: { sessions: 0, input_tokens: 0, output_tokens: 0, cost: null } }
  let answer!: (value: unknown) => void
  jest.mocked(getEvalReport).mockImplementation((days: number) => (days === 7 ? Promise.resolve(report('七天')) : new Promise(done => { answer = done })) as never)
  jest.mocked(getVoiceReport).mockResolvedValue(usage as never)
  jest.mocked(getInteractionLog).mockResolvedValue({ enabled: true, total: 0, subjects: 0, counts: [] } as never)
  render(<ReportsTab onError={() => {}} />)
  await screen.findByText('七天')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /30/ })) })
  expect(screen.getByText('七天')).toBeInTheDocument()
  await act(async () => { answer(report('三十天')) })
  expect(screen.getByText('三十天')).toBeInTheDocument()
  expect(screen.queryByText('七天')).toBeNull()
})

test('translating in the background drops only this activity\'s translated pages', async () => {
  jest.useFakeTimers()
  const attempt = '/solo/activities/a-1/students/e-1/attempt'
  const dropped = [attempt, `${attempt}?scope=analysis`, '/solo/activities/a-1/students/e-2/attempt', '/solo/activities/a-1/decision-factors']
  const kept = ['/solo/activities/a-1/progress', '/solo/activities/a-2/decision-factors', '/activities/a-1', '/courses']
  for (const key of [...dropped, ...kept]) keep(key, {})
  jest.mocked(api).mockReset().mockResolvedValue({ remaining_batches: 0 })
  const state = { locale: 'en', enabled: true, connected: true, available: true, untranslated_count: 1, failed_count: 0 }
  render(<TranslationBar path={attempt} state={state} translated={false} pending={false} original={false} onOriginal={() => {}} reload={async () => {}} />)
  await act(async () => { await jest.advanceTimersByTimeAsync(SETTLE_MS) })
  expect(api).toHaveBeenCalledWith(`${attempt}/translations`, 'POST', { retry: false }, undefined, { keepsCache: true })
  expect(dropped.filter(key => peekResource(key))).toEqual([])
  expect(kept.filter(key => peekResource(key))).toEqual(kept)
  jest.useRealTimers()
})

describe('the phone bottom bar reads a page ahead when it is pressed or focused', () => {
  const desktop = window.matchMedia
  const media = (matches: boolean) => Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: matches && query.includes('max-width'), media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  }) })
  afterEach(() => media(false) ?? Object.defineProperty(window, 'matchMedia', { configurable: true, value: desktop }))

  test.each(['pointerDown', 'focus'] as const)('%s', async event => {
    media(true)
    const calls = mockApi({ 'GET /auth/me': signedIn, 'GET /courses': { teaching: [], learning: [] } })
    renderAt('/learn/x', '/learn/x', <AppShell><p>page</p></AppShell>)
    const home = await screen.findByRole('link', { name: '首頁' })
    expect(calls.map(call => call.key)).not.toContain('GET /courses')
    await act(async () => { fireEvent[event](home) })
    expect(calls.map(call => call.key)).toContain('GET /courses')
  })
})
