import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError } from '../../../../contract/classroomClient'
import { applyLocale } from '../../../../i18n'
import { resources } from '../../../../i18n/resources'
import { mockApi, renderAt, signedIn } from '../../../../testing/pageHarness'
import { ActivityCards } from '../ActivityCards'
import { dismissPublishing, EXPANSION_WAIT_MS, TRANSLATION_WAIT_MS } from '../publishActivity'
import { ActivityEditorPage } from './ActivityEditorPage'
import { memoryKV, setDraftBackend } from './draftStorage'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

beforeEach(() => setDraftBackend(memoryKV()))
afterAll(() => setDraftBackend(null))
afterEach(() => { ['a-1', 'a-9'].forEach(dismissPublishing); jest.useRealTimers(); void applyLocale('zh-Hant') })

const now = Math.floor(Date.now() / 1000)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 1, available_actions: [],
}
const draft = { title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: now + 86400 }
const expansion = { stances: [{ id: 's1', label: '拉桿', description: '救五人' }], tutor_goal: '分辨', probe_hints: ['為什麼？'], reasons: [] }
const view = (extra: Record<string, unknown> = {}) => ({
  id: 'a-1', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null, expansion: null, draft_version: 'v1',
  draft, starts_at: null, ends_at: draft.ends_at, available_actions: ['update', 'publish', 'copy', 'delete'], ...extra,
})
const listed = { id: 'a-1', title: draft.title, status: 'draft', locked: false, has_unpublished_changes: false, starts_at: null, ends_at: draft.ends_at, available_actions: ['update', 'publish'] }
const published = view({ status: 'open', revision: 1, expansion, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] })

function open(v: ReturnType<typeof view>, routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /activities/a-1': v, 'GET /activities/a-1/materials': { items: [] }, 'GET /courses/c-1?role=teacher': course,
    'GET /courses/c-1/activities?role=teacher': { items: [listed] },
    'GET /activities/a-1/translations': { enabled: false, connected: false, locales: [] },
    'PUT /activities/a-1': v, 'POST /activities/a-1/publish': view({ status: 'open' }), ...routes,
  })
  renderAt('/teach/activities/a-1/edit', '/__none', null, <>
    <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
    <Route path="/teach/courses/:courseId" element={<ActivityCards courseId="c-1" canCreate />} />
  </>)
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

const NO_CONNECTION = '還沒有可用的 AI 連線，所以沒辦法幫這一題寫。'
const AI_FAILED = 'AI 這次沒有成功。'

test.each([
  ['no AI connection', new ApiError(424, 'EXPANSION_UNAVAILABLE'), NO_CONNECTION],
  ['every connection failed', new ApiError(424, 'EXPANSION_FAILED'), AI_FAILED],
  ['gateway timeout', new ApiError(504, 'timeout'), AI_FAILED],
  ['network lost', new ApiError(0, 'Network Error'), AI_FAILED],
])('publishes anyway when the reasons cannot be written, and says why: %s', async (_, failure, why) => {
  const calls = open(view(), { 'POST /activities/a-1/expansion': () => { throw failure } })
  await press('建立活動')
  expect(posts(calls)).toEqual(BOTH)
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(await screen.findByRole('alert')).toHaveTextContent(`「第三週倫理討論」已發布，但這次沒有產生立場與理由。 ${why}`)
  const connected = why === AI_FAILED
  expect(screen.queryAllByRole('link', { name: '前往 AI 連線設定' }).map(link => link.getAttribute('href'))).toEqual(connected ? [] : ['/teach/ai-settings'])
  expect(screen.queryAllByRole('button', { name: '再試一次' })).toHaveLength(connected ? 1 : 0)
})

test('a live question of the built-in bank gets its stances from publishing, without asking the AI', async () => {
  const live = { ...published, expansion: null }
  const calls = open(live, { 'PUT /activities/a-1': live, 'POST /activities/a-1/publish': published })
  await press('儲存變更')
  expect(posts(calls)).toEqual(['POST /activities/a-1/publish'])
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(screen.queryByRole('alert')).toBeNull()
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

test('a published activity whose narrative changed goes live first, then again with the reasons', async () => {
  // 後端在情境改變時清掉 expansion，PUT 回來就是 null
  const calls = open(published, { 'PUT /activities/a-1': { ...published, expansion: null }, 'POST /activities/a-1/expansion': published })
  fireEvent.change(await screen.findByLabelText(/^情境描述/), { target: { value: '換了一個情境。' } })
  await press('儲存變更')
  expect(posts(calls)).toEqual([BOTH[1], ...BOTH])
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(screen.queryByRole('alert')).toBeNull()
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

test.each(['EXPANSION_LOCKED', 'ACTIVITY_ACTION_UNAVAILABLE'])('409 %s does not publish and reloads', async code => {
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

const changed = { ...draft, scenario: '只想存草稿的新情境。' }

test.each([
  ['the AI failed', new ApiError(424, 'EXPANSION_UNAVAILABLE'), BOTH],
  ['the reasons came back for the older one', new ApiError(409, 'EXPANSION_STALE'), BOTH.slice(0, 1)],
])('a draft saved in another tab meanwhile is not published, and the page opens it: %s', async (_, failure, sent) => {
  let server = view()
  const calls = open(server, {
    'GET /activities/a-1': () => server,
    'POST /activities/a-1/expansion': () => { server = view({ draft: changed, draft_version: 'v2' }); throw failure },
    'POST /activities/a-1/publish': body => { if ((body as { draft_version: string }).draft_version !== server.draft_version) throw new ApiError(409, 'ACTIVITY_DRAFT_CHANGED'); return server },
  } as Record<string, unknown>)
  await press('建立活動')
  expect(posts(calls)).toEqual(sent)
  expect(await screen.findByText('沒有發布：等待期間內容又改過了。這裡是最新的草稿，請確認後再發布一次。')).toBeInTheDocument()
  expect(await screen.findByLabelText(/^情境描述/)).toHaveValue(changed.scenario)
  expect(where()).toBe('/teach/activities/a-1/edit')
  expect(button('建立活動')).toBeEnabled()
})

test('a student who starts while the reasons are written costs only the reasons, never the edit', async () => {
  const live = { ...published, draft: changed, expansion: null }
  const calls = open(published, { 'PUT /activities/a-1': live, 'POST /activities/a-1/expansion': () => { throw new ApiError(409, 'EXPANSION_LOCKED') } })
  fireEvent.change(await screen.findByLabelText(/^情境描述/), { target: { value: changed.scenario } })
  await press('儲存變更')
  expect(posts(calls)).toEqual([BOTH[1], BOTH[0]])
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(await screen.findByRole('alert')).toHaveTextContent('已發布，但這次沒有產生立場與理由。 已經有學生開始作答，這個活動不能再加上立場與理由。')
  expect(screen.queryByRole('button', { name: '再試一次' })).toBeNull()
  expect(screen.queryByText(/尚未發布|上一個版本/)).toBeNull()
})

test('a published activity that cannot go live does not ask the AI and keeps the old message', async () => {
  const calls = open(published, { 'PUT /activities/a-1': { ...published, expansion: null }, 'POST /activities/a-1/publish': () => { throw new ApiError(409, 'ACTIVITY_LOCKED') } })
  await press('儲存變更')
  expect(posts(calls)).toEqual([BOTH[1]])
  expect(await screen.findByText('變更已保留，但尚未發布；學生仍看到上一個版本')).toBeInTheDocument()
})

test('coming back while it is still publishing shows that, and the result stays on this page', async () => {
  const { gate, route } = held()
  let server = view()
  const calls = open(server, { 'GET /activities/a-1': () => server, 'POST /activities/a-1/expansion': route, 'POST /activities/a-1/publish': () => { server = view({ status: 'open', revision: 1 }); return server } })
  await press('建立活動')
  await act(async () => { fireEvent.click(screen.getByRole('link', { name: '科技倫理' })) })
  expect(await screen.findByText('準備中…')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /更多動作/ })).toBeDisabled()
  cleanup()
  renderAt('/teach/activities/a-1/edit', '/teach/activities/:activityId/edit', <ActivityEditorPage />)
  expect(await screen.findByRole('button', { name: '準備中…' })).toBeDisabled()
  expect(button('儲存變更')).toBeDisabled()
  await act(async () => { gate.finish(Promise.reject(new ApiError(424, 'EXPANSION_UNAVAILABLE'))) })
  expect(await screen.findByText(/^已發布，但這次沒有產生立場與理由。/)).toHaveTextContent(NO_CONNECTION)
  expect(screen.getByRole('link', { name: '前往 AI 連線設定' })).toHaveAttribute('href', '/teach/ai-settings')
  expect(where()).toBe('/teach/activities/a-1/edit')
  expect(posts(calls)).toEqual(BOTH)
})

test('a new activity moves to its edit page before the wait, so a refresh cannot make a second one', async () => {
  const { gate, route } = held()
  const later = Math.floor(new Date(new Date().getFullYear(), new Date().getMonth() + 1, 24, 23, 59).getTime() / 1000)
  const made = view({ id: 'a-9', draft: { ...draft, ends_at: later } })
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] },
    'GET /courses/c-1/activities?role=teacher': { items: [] },
    'POST /courses/c-1/activities': made, 'GET /activities/a-9': made, 'GET /activities/a-9/materials': { items: [] },
    'GET /activities/a-9/translations': { enabled: false, connected: false, locales: [] },
    'POST /activities/a-9/expansion': route, 'POST /activities/a-9/publish': made,
  })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, <>
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
    <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
    <Route path="/teach/courses/:courseId" element={<ActivityCards courseId="c-1" canCreate />} />
  </>)
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: draft.title } })
  fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: draft.scenario } })
  fireEvent.click(button(/^結束時間/))
  fireEvent.click(button('下個月'))
  fireEvent.click(screen.getByRole('button', { name: /月24日$/ }))
  fireEvent.click(button('確認'))
  await press('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByRole('button', { name: '準備中…' })).toBeDisabled()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue(draft.title)
  expect(posts(calls)).toEqual(['POST /courses/c-1/activities', 'POST /activities/a-9/expansion'])
  await act(async () => { gate.finish(made) })
  expect(posts(calls)).toEqual(['POST /courses/c-1/activities', 'POST /activities/a-9/expansion', 'POST /activities/a-9/publish'])
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test('every language has the new notices', () => {
  for (const locale of ['zh-Hant', 'zh-Hans', 'en', 'es'] as const) {
    const { editor, teach } = resources[locale] as unknown as { editor: { notices: Record<string, string> }; teach: { cards: Record<string, string>; noReasonsWhy: Record<string, string> } }
    for (const key of ['noConnection', 'settings', 'aiFailed', 'retry', 'locked']) expect(teach.noReasonsWhy[key]).toBeTruthy()
    for (const text of [editor.notices.noReasons, editor.notices.draftChanged, teach.cards.noReasons, teach.cards.draftChanged, teach.cards.notPublished]) expect(text).toBeTruthy()
  }
})

test('a missing translation is asked for before publishing, and publishing goes on when it fails', async () => {
  const cell = { field: 'title', status: 'missing', origin: null, text: '', source_hash: 'a'.repeat(64), previous_text: null, over_limit: false, max_length: 80, editable: true }
  const failed = { ...cell, status: 'failed' }
  const translations = (value: typeof cell) => ({ enabled: true, connected: true, locales: [{ locale: 'en', fields: [value], available_actions: ['generate', 'edit'] }] })
  let asked = false
  const calls = open(view(), {
    'GET /activities/a-1/translations': () => translations(asked ? failed : cell),
    'POST /activities/a-1/translations/en': () => { asked = true; throw new ApiError(504, 'timeout') },
    'POST /activities/a-1/expansion': view({ expansion }),
  })
  await press('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(posts(calls)).toEqual(['POST /activities/a-1/expansion', 'POST /activities/a-1/translations/en', 'POST /activities/a-1/publish'])
  expect(await screen.findByRole('alert')).toHaveTextContent('有 1 種語言沒翻成，學生會看到原文。')
})

const UNFINISHED = '翻譯還沒完成，在完成前開始作答的學生會看到原文。'
const UNKNOWN = '無法確認翻譯是否完成'
const TRANSLATIONS = 'GET /activities/a-1/translations'
const TRANSLATE = 'POST /activities/a-1/translations/en'
const english = (status: string, extra: Record<string, unknown> = {}) => ({
  enabled: true, connected: true, ...extra,
  locales: [{ locale: 'en', available_actions: status === 'missing' || status === 'failed' ? ['generate', 'edit'] : [], fields: [{
    field: 'title', status, origin: null, text: '', source_hash: 'a'.repeat(64), previous_text: null, over_limit: false, max_length: 80, editable: true,
  }] }],
})

/** The two publishes: a draft goes to the course page afterwards, a live one stays in the editor. */
const FLOWS = [
  { flow: 'a draft', saved: () => view({ expansion }), name: '建立活動' },
  { flow: 'a live activity', saved: () => view({ ...published, has_unpublished_changes: true }), name: '儲存變更' },
]

async function publishing(flow: typeof FLOWS[number], routes: Record<string, unknown>) {
  const saved = flow.saved()
  const calls = open(saved, { 'PUT /activities/a-1': saved, ...routes })
  await screen.findByLabelText(/^活動名稱/)
  jest.useFakeTimers()
  await act(async () => { fireEvent.click(button(flow.name)) })
  return calls
}
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
const sent = (calls: { key: string }[]) => calls.filter(call => call.key === 'POST /activities/a-1/publish').length
const said = () => document.body.textContent ?? ''

describe.each(FLOWS)('publishing $flow', flow => {
  test.each(['answers', 'fails'])('goes on after 30 seconds without a translation; a request that later %s changes nothing', async later => {
    const gate: { answer(): void } = { answer: () => {} }
    const calls = await publishing(flow, {
      [TRANSLATIONS]: () => new Promise((resolve, reject) => {
        gate.answer = () => later === 'answers' ? resolve(english('ready')) : reject(new ApiError(500, 'UNKNOWN'))
      }),
    })
    await pass(TRANSLATION_WAIT_MS - 1)
    // A draft waits to be published; a live activity's change is already up.
    expect(sent(calls)).toBe(flow.flow === 'a draft' ? 0 : 1)
    expect(said()).not.toContain(UNFINISHED)
    await pass(1)
    expect(sent(calls)).toBe(1)
    expect(said()).toContain(UNFINISHED)
    expect(said()).not.toContain(UNKNOWN)
    expect(said()).not.toContain('種語言沒翻成')
    await act(async () => { gate.answer() })
    await pass(0)
    expect(sent(calls)).toBe(1)
    expect(said()).toContain(UNFINISHED)
    expect(said()).not.toContain(UNKNOWN)
    expect(TRANSLATION_WAIT_MS).toBe(30_000)
  })

  test.each(['the first read', 'the read afterwards'])('says it cannot tell when %s fails', async which => {
    let reads = 0
    const calls = await publishing(flow, {
      [TRANSLATIONS]: () => {
        reads += 1
        if (which === 'the read afterwards' && reads === 1) return english('missing')
        throw new ApiError(500, 'UNKNOWN')
      },
      [TRANSLATE]: {},
    })
    await pass(0)
    expect(sent(calls)).toBe(1)
    expect(said()).toContain(UNKNOWN)
  })

  test('says it has not finished while another request is still translating', async () => {
    let reads = 0
    const calls = await publishing(flow, {
      [TRANSLATIONS]: () => english(reads++ ? 'pending' : 'missing'),
      [TRANSLATE]: () => { throw new ApiError(409, 'TRANSLATION_IN_PROGRESS') },
    })
    await pass(0)
    expect(sent(calls)).toBe(1)
    expect(said()).toContain(UNFINISHED)
  })

  test.each([
    ['everything is translated', english('ready')],
    ['translation is off', english('missing', { enabled: false, locales: [] })],
  ])('says nothing about translation when %s', async (_, answer) => {
    const calls = await publishing(flow, { [TRANSLATIONS]: answer })
    await pass(TRANSLATION_WAIT_MS)
    expect(sent(calls)).toBe(1)
    expect(said()).not.toContain(UNFINISHED)
    expect(said()).not.toContain(UNKNOWN)
    expect(said()).not.toContain('種語言沒翻成')
  })
})

test('the translation limit does not cut the wait for the reasons short', async () => {
  const { gate, route } = held()
  const calls = open(view(), { 'POST /activities/a-1/expansion': route, [TRANSLATIONS]: () => new Promise(() => {}) })
  await screen.findByLabelText(/^活動名稱/)
  jest.useFakeTimers()
  await act(async () => { fireEvent.click(button('建立活動')) })
  expect(posts(calls)).toEqual(['POST /activities/a-1/expansion'])
  await pass(EXPANSION_WAIT_MS - 1)
  expect(sent(calls)).toBe(0)
  await act(async () => { gate.finish(view({ expansion })) })
  await pass(0)
  expect(sent(calls)).toBe(1)
  expect(said()).toContain(UNFINISHED)
  expect(said()).not.toContain('沒有產生立場與理由')
})

test('every language says when a translation is unfinished or unknown', () => {
  for (const locale of ['zh-Hant', 'zh-Hans', 'en', 'es'] as const) {
    const { editor, teach } = resources[locale] as unknown as Record<'editor' | 'teach', Record<string, { translation: Record<string, string> }>>
    for (const texts of [editor.notices.translation, teach.cards.translation]) {
      expect(texts.unfinished).toBeTruthy()
      expect(texts.unknown).toBeTruthy()
    }
  }
})
