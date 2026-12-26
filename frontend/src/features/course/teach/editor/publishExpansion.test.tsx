import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError } from '../../../../contract/classroomClient'
import { applyLocale } from '../../../../i18n'
import { mockApi, renderAt, signedIn } from '../../../../testing/pageHarness'
import { EXPANSION_WAIT_MS } from '../prepareActivity'
import { ActivityEditorPage } from './ActivityEditorPage'
import { memoryKV, setDraftBackend } from './draftStorage'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

beforeEach(() => setDraftBackend(memoryKV()))
afterAll(() => setDraftBackend(null))
afterEach(() => { jest.useRealTimers(); void applyLocale('zh-Hant') })

const now = Math.floor(Date.now() / 1000)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 1, available_actions: [],
}
const draft = { title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: now + 86400 }
const expansion = { stances: [{ id: 's1', label: '拉桿', description: '救五人' }], tutor_goal: '分辨', probe_hints: ['為什麼？'], reasons: [] }
const view = (extra: Record<string, unknown> = {}) => ({
  id: 'a-1', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null, expansion: null,
  draft, starts_at: null, ends_at: draft.ends_at, available_actions: ['update', 'publish', 'copy', 'delete'], ...extra,
})
const published = view({ status: 'open', revision: 1, expansion, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] })

function open(v: ReturnType<typeof view>, routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /activities/a-1': v, 'GET /activities/a-1/materials': { items: [] }, 'GET /courses/c-1?role=teacher': course,
    'PUT /activities/a-1': v, 'POST /activities/a-1/publish': view({ status: 'open' }), ...routes,
  })
  renderAt('/teach/activities/a-1/edit', '/__none', null, <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />)
  return calls
}
const posts = (calls: { key: string }[]) => calls.map(call => call.key).filter(key => key.startsWith('POST'))
const where = () => screen.getByTestId('where').textContent
const button = (name: string | RegExp) => screen.getByRole('button', { name })
async function press(name: string | RegExp) {
  await screen.findByLabelText(/^活動名稱|^活动名称|^Activity name|^Nombre/)
  await act(async () => { fireEvent.click(button(name)) })
}
/** An expansion request that stays open until the test answers it. */
function held() {
  const gate: { finish(value: unknown): void } = { finish: () => {} }
  return { gate, route: () => new Promise(resolve => { gate.finish = resolve }) }
}
const BOTH = ['POST /activities/a-1/expansion', 'POST /activities/a-1/publish']

test('while the reasons are written the button says so, everything else is disabled and nothing else is added', async () => {
  const { gate, route } = held()
  const calls = open(view(), { 'POST /activities/a-1/expansion': route })
  await press('建立活動')
  const preparing = button('準備中…')
  expect(preparing).toBeDisabled()
  expect(preparing.querySelector('svg')).not.toBeNull()
  for (const name of ['取消', '儲存變更', '刪除活動']) expect(button(name)).toBeDisabled()
  expect(screen.getByText('準備中…', { selector: '[role=status]' })).toBeInTheDocument()
  expect(screen.getByLabelText(/^情境描述/).closest('.editor-columns')).toHaveAttribute('inert')
  expect(posts(calls)).toEqual(['POST /activities/a-1/expansion'])
  await act(async () => { gate.finish(view({ expansion })) })
  expect(posts(calls)).toEqual(BOTH)
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test.each([
  ['no AI connection', new ApiError(424, 'EXPANSION_UNAVAILABLE')],
  ['gateway timeout', new ApiError(504, 'timeout')],
  ['network lost', new ApiError(0, 'Network Error')],
])('publishes anyway when the reasons cannot be written: %s', async (_, failure) => {
  const calls = open(view(), { 'POST /activities/a-1/expansion': () => { throw failure } })
  await press('建立活動')
  expect(posts(calls)).toEqual(BOTH)
  expect(screen.queryByRole('alert')).toBeNull()
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test('publishes after 135 seconds without an answer, and a late answer does nothing more', async () => {
  const { gate, route } = held()
  const calls = open(view(), { 'POST /activities/a-1/expansion': route })
  await screen.findByLabelText(/^活動名稱/)
  jest.useFakeTimers()
  await act(async () => { fireEvent.click(button('建立活動')) })
  await act(async () => { await jest.advanceTimersByTimeAsync(EXPANSION_WAIT_MS - 1) })
  expect(posts(calls)).toEqual(['POST /activities/a-1/expansion'])
  await act(async () => { await jest.advanceTimersByTimeAsync(1) })
  expect(posts(calls)).toEqual(BOTH)
  await act(async () => { gate.finish(view({ expansion })) })
  expect(posts(calls)).toEqual(BOTH)
  expect(EXPANSION_WAIT_MS).toBe(135_000)
})

test('the reasons written too late show up as unpublished changes; saving publishes them without writing again', async () => {
  const late = view({ ...published, has_unpublished_changes: true })
  const calls = open(late, { 'PUT /activities/a-1': late })
  expect(await screen.findByText(/有未發布的變更/)).toBeInTheDocument()
  await press('儲存變更')
  expect(posts(calls)).toEqual(['POST /activities/a-1/publish'])
})

test('does not write again while the saved activity still has them', async () => {
  const calls = open(view({ expansion }))
  await press('建立活動')
  expect(posts(calls)).toEqual(['POST /activities/a-1/publish'])
})

test('a published activity whose narrative changed is written again before it is published', async () => {
  // 後端在情境改變時清掉 expansion，PUT 回來就是 null
  const calls = open(published, { 'PUT /activities/a-1': { ...published, expansion: null }, 'POST /activities/a-1/expansion': published })
  fireEvent.change(await screen.findByLabelText(/^情境描述/), { target: { value: '換了一個情境。' } })
  await press('儲存變更')
  expect(posts(calls)).toEqual(BOTH)
})

test('saving a draft does not call the AI', async () => {
  const calls = open(view())
  await press('儲存變更')
  expect(posts(calls)).toEqual([])
})

test('a double press writes and publishes once', async () => {
  const { gate, route } = held()
  const calls = open(view(), { 'POST /activities/a-1/expansion': route })
  await screen.findByLabelText(/^活動名稱/)
  const create = button('建立活動')
  await act(async () => { create.click(); create.click() })
  expect(calls.filter(call => call.key === 'PUT /activities/a-1')).toHaveLength(1)
  await act(async () => { gate.finish(view({ expansion })) })
  expect(posts(calls)).toEqual(BOTH)
})

test.each(['EXPANSION_LOCKED', 'EXPANSION_STALE', 'ACTIVITY_ACTION_UNAVAILABLE'])('409 %s does not publish and reloads', async code => {
  const calls = open(view(), { 'POST /activities/a-1/expansion': () => { throw new ApiError(409, code) } })
  await press('建立活動')
  expect(posts(calls)).toEqual(['POST /activities/a-1/expansion'])
  expect(calls.filter(call => call.key === 'GET /activities/a-1')).toHaveLength(2)
  expect(await screen.findByText(/已重新/)).toBeInTheDocument()
})

test('leaving while the reasons are written still publishes and does not pull the teacher back', async () => {
  const { gate, route } = held()
  const calls = open(view(), { 'POST /activities/a-1/expansion': route })
  await press('建立活動')
  await act(async () => { fireEvent.click(within(screen.getByRole('navigation')).getByRole('link', { name: '我教的課' })) })
  expect(where()).toBe('/?tab=teach')
  await act(async () => { gate.finish(view({ expansion })) })
  expect(posts(calls)).toEqual(BOTH)
  expect(where()).toBe('/?tab=teach')
})

test.each([
  ['zh-Hans', '创建活动', '准备中…'], ['en', 'Create activity', 'Preparing…'], ['es', 'Crear actividad', 'Preparando…'],
])('the waiting label in %s', async (locale, create, label) => {
  const { gate, route } = held()
  open(view(), { 'GET /auth/me': { ...signedIn, locale }, 'POST /activities/a-1/expansion': route })
  await screen.findByRole('button', { name: create })
  await press(create)
  expect(screen.getByRole('button', { name: label })).toBeDisabled()
  await act(async () => { gate.finish(view({ expansion })) })
})
