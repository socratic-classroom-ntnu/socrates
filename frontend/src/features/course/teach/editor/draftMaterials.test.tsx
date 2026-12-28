import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { addActivityMaterialLink, ApiError, uploadActivityMaterial, type ActivityMaterial } from '../../../../contract/classroomClient'
import { mockApi, renderAt } from '../../../../testing/pageHarness'
import { ActivityEditorPage } from './ActivityEditorPage'
import { type DraftMaterials, loadActivityDraft, memoryKV, saveActivityDraft, setDraftBackend } from './draftStorage'
import { emptyForm, fromDraft } from './editorState'

// 恢復這台裝置暫存的內容時，「給學生看的資料」也要回來：哪幾份、順序；以前設成學生看不到的，仍然看不到。
// 檔案本身在伺服器上（還沒存進活動的只留 2 天），本機只記 id；已經不在的要說是哪幾份。
// 這頁很大，用文字和標籤找，不用整頁的 role 查詢。

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return {
    ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), typedApi: jest.fn(),
    uploadActivityMaterial: jest.fn(), addActivityMaterialLink: jest.fn(),
  }
})

const HOUR = 3600_000
const now = Math.floor(Date.now() / 1000)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 1, available_actions: [],
}
const draft = { title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: now + 86400 }
const view = (id: string) => ({
  id, course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null,
  draft, starts_at: null, ends_at: draft.ends_at, available_actions: ['update', 'publish', 'copy', 'delete'],
})
const material = (id: string, visible = true): ActivityMaterial => ({
  id, kind: 'pdf', display: 'pdf', title: `${id}.pdf`, source: '', url: null, video_id: null, page_count: 3, visible, readable: true,
})
const NEW = 'u-1:new:c-1'
const EDIT = 'u-1:activity:a-1'
const written = { ...fromDraft(draft), title: '我寫到一半的' }
const save = (key: string, form = written, materials?: DraftMaterials) => saveActivityDraft(key, form, new Date().toISOString(), materials)
/** Each added on this page an hour ago, or (0) already on the activity. */
const kept = (items: ActivityMaterial[], added: Record<string, number> = {}): DraftMaterials =>
  ({ items, added: { ...Object.fromEntries(items.map(item => [item.id, Date.now() - HOUR])), ...added } })

beforeEach(() => {
  setDraftBackend(memoryKV())
  sessionStorage.clear()
  jest.mocked(uploadActivityMaterial).mockReset().mockImplementation(async (_course, file) => ({ ...material('x'), id: file.name.replace('.pdf', ''), title: file.name }))
  jest.mocked(addActivityMaterialLink).mockReset().mockImplementation(async (_course, url) => ({ ...material('link'), kind: 'link', display: 'embed', title: 'Trolley problem', url }))
})
afterAll(() => setDraftBackend(null))

/** The two material calls as the server answers them: PUT refuses a list with one it does not have,
 * without saying which, and otherwise replaces the activity's list. */
function server(activityId: string, attached: ActivityMaterial[], unattached: string[] = []) {
  let items = attached
  const has = (id: string) => unattached.includes(id) || items.some(item => item.id === id)
  return {
    [`GET /activities/${activityId}/materials`]: () => ({ items }),
    [`PUT /activities/${activityId}/materials`]: (body: { items: { id: string; visible: boolean }[] }) => {
      if (!body.items.every(item => has(item.id))) throw new ApiError(404, 'MATERIAL_NOT_FOUND')
      items = body.items.map(item => material(item.id, item.visible))
      return { items }
    },
  }
}

function open(url: string | { pathname: string; state?: unknown }, routes: Record<string, unknown> = {}) {
  const calls = mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [], 'GET /teacher-bank/items': { items: [] }, ...routes } as never)
  renderAt(url, '/__none', null, <>
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
    <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
  </>)
  return calls
}
const openNew = (routes?: Record<string, unknown>) => open('/teach/courses/c-1/activities/new', routes)
const openEdit = (routes: Record<string, unknown>) => open('/teach/activities/a-1/edit', { 'GET /activities/a-1': view('a-1'), 'PUT /activities/a-1': view('a-1'), ...routes })

const press = (text: string) => act(async () => { fireEvent.click(screen.getByText(text)) })
async function restore() {
  await screen.findByText('恢復')
  await press('恢復')
}
const rows = () => within(document.querySelector('[aria-labelledby="editor-materials"]') as HTMLElement).queryAllByRole('listitem')
  .map(row => [row.querySelector('strong')?.textContent, within(row).queryByText('學生看不到') === null])
const puts = (calls: { key: string; body: unknown }[]) => calls.filter(call => /^PUT .*\/materials$/.test(call.key)).map(call => (call.body as { items: unknown }).items)
const where = () => screen.getByTestId('where').textContent

test('files added to a new activity come back after a reload, in their order, and are saved for students', async () => {
  openNew()
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '我寫到一半的' } })
  const pdf = (name: string) => new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  await act(async () => { fireEvent.change(screen.getByTestId('material-file'), { target: { files: [pdf('b.pdf'), pdf('a.pdf')] } }) })
  await waitFor(() => expect(rows()).toHaveLength(2))
  await waitFor(async () => expect((await loadActivityDraft(NEW))?.materials?.items.map(item => item.visible)).toEqual([true, true]))

  cleanup()
  // 時間另外補上，存檔才過得了檢查
  await save(NEW, written, (await loadActivityDraft(NEW))?.materials)
  const calls = openNew({ 'POST /courses/c-1/activities': view('a-9'), 'GET /activities/a-9': view('a-9'), ...server('a-9', [], ['a', 'b']) })
  await restore()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('我寫到一半的')
  expect(rows()).toEqual([['b.pdf', true], ['a.pdf', true]])
  await press('儲存至活動列表')
  expect(puts(calls)).toEqual([[{ id: 'b', visible: true }, { id: 'a', visible: true }]])
})

test('files alone, with nothing written yet, are kept and offered too', async () => {
  openNew()
  await screen.findByLabelText(/^活動名稱/)
  await act(async () => { fireEvent.change(screen.getByTestId('material-file'), { target: { files: [new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' })] } }) })
  await waitFor(async () => expect((await loadActivityDraft(NEW))?.materials?.items).toHaveLength(1))
  cleanup()
  openNew()
  await restore()
  expect(rows()).toEqual([['a.pdf', true]])
})

test('files the server has deleted since are named, not listed', async () => {
  await save(NEW, written, kept([material('old'), material('fresh')], { old: Date.now() - 49 * HOUR }))
  openNew()
  await restore()
  expect(rows()).toEqual([['fresh.pdf', true]])
  expect(screen.getByText(/這些資料已經不在了，沒有放進清單：old\.pdf。/)).toBeInTheDocument()
})

test('one the server turns out not to have: the rest is saved, nothing is published, and it is named', async () => {
  await save(NEW, written, kept([material('one'), material('gone'), material('two', false)]))
  const calls = openNew({ 'POST /courses/c-1/activities': view('a-9'), 'GET /activities/a-9': view('a-9'), ...server('a-9', [], ['one', 'two']) })
  await restore()
  await press('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByText(/沒有放進清單：gone\.pdf。/)).toBeInTheDocument()
  await waitFor(() => expect(rows()).toEqual([['one.pdf', true], ['two.pdf', false]]))
  expect(puts(calls).pop()).toEqual([{ id: 'one', visible: true }, { id: 'two', visible: false }])
  expect(calls.some(call => call.key.endsWith('/publish'))).toBe(false)
})

test('an existing activity: the draft goes on top of its list, whichever arrives first', async () => {
  // Before the reload: 'removed' taken out, 'hidden' made hidden and moved last, 'added' uploaded.
  await save(EDIT, written, kept([material('added'), material('hidden', false)], { hidden: 0, removed: 0 }))
  const routes = server('a-1', [material('hidden'), material('removed'), material('elsewhere')], ['added'])
  let arrive!: () => void
  const slow = new Promise<void>(resolve => { arrive = resolve })
  const calls = openEdit({ ...routes, 'GET /activities/a-1/materials': async () => { await slow; return (routes['GET /activities/a-1/materials'] as () => unknown)() } })
  await restore()
  expect(rows()).toEqual([])
  await act(async () => { arrive() })
  // 'elsewhere' was put on the activity after the draft, on another device: it is not dropped.
  await waitFor(() => expect(rows()).toEqual([['added.pdf', true], ['hidden.pdf', false], ['elsewhere.pdf', true]]))
  await press('儲存變更')
  expect(puts(calls)).toEqual([[{ id: 'added', visible: true }, { id: 'hidden', visible: false }, { id: 'elsewhere', visible: true }]])
  expect(await loadActivityDraft(EDIT)).toBeNull()
})

test('one saved as hidden stays hidden when the list is changed and saved', async () => {
  const calls = openEdit(server('a-1', [material('handout'), material('answers', false)], ['new']))
  await waitFor(() => expect(rows()).toEqual([['handout.pdf', true], ['answers.pdf', false]]))
  await act(async () => { fireEvent.change(screen.getByTestId('material-file'), { target: { files: [new File(['%PDF-1.4'], 'new.pdf', { type: 'application/pdf' })] } }) })
  await waitFor(() => expect(rows()).toHaveLength(3))
  await press('儲存變更')
  expect(puts(calls)).toEqual([[{ id: 'handout', visible: true }, { id: 'answers', visible: false }, { id: 'new', visible: true }]])
})

test('a restored draft never shows students one that is hidden on the server', async () => {
  await save(EDIT, written, kept([material('answers', true)], { answers: 0 }))
  const calls = openEdit(server('a-1', [material('answers', false)]))
  await restore()
  await waitFor(() => expect(rows()).toEqual([['answers.pdf', false]]))
  await press('儲存變更')
  expect(puts(calls)).toEqual([[{ id: 'answers', visible: false }]])
})

test('an existing activity whose list could not be read keeps the draft’s files, and saving reads it again', async () => {
  await save(EDIT, written, kept([material('added')]))
  const routes = server('a-1', [material('there')], ['added'])
  let reads = 0
  const calls = openEdit({ ...routes, 'GET /activities/a-1/materials': () => {
    if (!reads++) throw new ApiError(500, 'INTERNAL')
    return (routes['GET /activities/a-1/materials'] as () => unknown)()
  } })
  await restore()
  expect(screen.getByText('讀不到這個活動的資料清單。')).toBeInTheDocument()
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
  expect((await loadActivityDraft(EDIT))?.materials?.items).toHaveLength(1)
  await press('儲存變更')
  expect(puts(calls)).toEqual([[{ id: 'added', visible: true }, { id: 'there', visible: true }]])
})

test('files that could not be saved stay on this device', async () => {
  await save(EDIT, written, kept([material('added')]))
  openEdit({ ...server('a-1', [], ['added']), 'PUT /activities/a-1/materials': () => { throw new ApiError(500, 'INTERNAL') } })
  await restore()
  await press('儲存變更')
  expect((await loadActivityDraft(EDIT))?.materials?.items.map(item => item.id)).toEqual(['added'])
})

test('a draft kept before files were part of it restores the form and leaves the list alone', async () => {
  await save(EDIT)
  const calls = openEdit(server('a-1', [material('there')]))
  await restore()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('我寫到一半的')
  expect(rows()).toEqual([['there.pdf', true]])
  await press('儲存變更')
  expect(puts(calls)).toEqual([])
})

test('back from 先試一次 the files come back with the form, nothing asked', async () => {
  await save(NEW, written, kept([material('b', false), material('a')]))
  open({ pathname: '/teach/courses/c-1/activities/new', state: { fromTrial: true } })
  await waitFor(() => expect(rows()).toEqual([['b.pdf', false], ['a.pdf', true]]))
  expect(screen.queryByText('恢復')).not.toBeInTheDocument()
})

test('broken materials in a snapshot are ignored, the form is still offered', async () => {
  await save(NEW, { ...emptyForm(), title: '只有表單' }, { items: [{ id: 3 }], added: {} } as never)
  expect(await loadActivityDraft(NEW)).toMatchObject({ form: { title: '只有表單' }, materials: undefined })
})

// ---- 新增活動：活動建立了，資料清單卻沒存成 ----

const EDIT9 = 'u-1:activity:a-9'
const created = (routes: Record<string, unknown>) => ({ 'POST /courses/c-1/activities': view('a-9'), 'GET /activities/a-9': view('a-9'), 'PUT /activities/a-9': view('a-9'), ...routes })
const made = (calls: { key: string }[]) => calls.filter(call => call.key === 'POST /courses/c-1/activities').length
const published = (calls: { key: string }[]) => calls.filter(call => call.key.endsWith('/publish')).length

test.each(['儲存至活動列表', '建立活動'])('%s: a list that could not be saved goes on to the created activity, and is saved from there', async button => {
  await save(NEW, written, kept([material('two', false), material('one')]))
  const routes = server('a-9', [], ['one', 'two'])
  let offline = true
  const calls = openNew(created({ ...routes, 'PUT /activities/a-9/materials': (body: never) => {
    if (offline) throw new TypeError('Failed to fetch')
    return (routes['PUT /activities/a-9/materials'] as (b: never) => unknown)(body)
  } }))
  await restore()
  await press(button)
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  await waitFor(() => expect(rows()).toEqual([['two.pdf', false], ['one.pdf', true]]))
  expect(screen.getByText(/資料」還沒存好。清單已放回下面/)).toBeInTheDocument()
  expect(published(calls)).toBe(0)
  // Nothing is left for the next 新增活動; the activity's own copy is still here.
  expect(await loadActivityDraft(NEW)).toBeNull()
  expect((await loadActivityDraft(EDIT9))?.materials?.items).toHaveLength(2)

  offline = false
  await press('儲存變更')
  expect(puts(calls).pop()).toEqual([{ id: 'two', visible: false }, { id: 'one', visible: true }])
  expect(await loadActivityDraft(EDIT9)).toBeNull()
  expect(screen.queryByText(/資料」還沒存好/)).not.toBeInTheDocument()
  expect(made(calls)).toBe(1)
})

test('closed between creating the activity and saving its list: the activity offers it, 新增活動 does not', async () => {
  await save(NEW, written, kept([material('one')]))
  openNew(created({ ...server('a-9', [], ['one']), 'PUT /activities/a-9/materials': () => new Promise(() => undefined) }))
  await restore()
  await press('建立活動')
  await waitFor(async () => expect((await loadActivityDraft(EDIT9))?.materials?.items).toHaveLength(1))
  await waitFor(async () => expect(await loadActivityDraft(NEW)).toBeNull())
  cleanup()

  const calls = open('/teach/activities/a-9/edit', created(server('a-9', [], ['one'])))
  await restore()
  await waitFor(() => expect(rows()).toEqual([['one.pdf', true]]))
  await press('儲存變更')
  expect(puts(calls)).toEqual([[{ id: 'one', visible: true }]])
})

test('a list that was saved leaves nothing on this device', async () => {
  await save(NEW, written, kept([material('one')]))
  const calls = openNew(created({ ...server('a-9', [], ['one']), 'POST /activities/a-9/publish': view('a-9') }))
  await restore()
  await press('建立活動')
  await waitFor(() => expect(published(calls)).toBe(1))
  expect(await loadActivityDraft(NEW)).toBeNull()
  expect(await loadActivityDraft(EDIT9)).toBeNull()
})

// ---- 恢復時就知道有檔案不在了：第一次按只存、不發布，再按一次才放行 ----

const expiredOne = () => kept([material('old'), material('fresh')], { old: Date.now() - 49 * HOUR })
const AGAIN = /這些資料已經不在了：old\.pdf。其他內容已儲存，但這次還沒發布。.*再按一次就會照目前的清單發布。/

test('新增活動 with a file known to be gone: saved but not published, and the next press publishes', async () => {
  await save(NEW, written, expiredOne())
  const calls = openNew(created({ ...server('a-9', [], ['fresh']), 'POST /activities/a-9/publish': view('a-9') }))
  await restore()
  await press('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  expect(puts(calls)).toEqual([[{ id: 'fresh', visible: true }]])
  expect(published(calls)).toBe(0)
  await waitFor(() => expect(rows()).toEqual([['fresh.pdf', true]]))
  await press('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect([published(calls), made(calls)]).toEqual([1, 1])
  expect(await loadActivityDraft(EDIT9)).toBeNull()
})

const LIVE = { status: 'open', starts_at: now - 60, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] }
test.each([
  ['a draft', '建立活動', {}],
  ['a published activity', '儲存變更', LIVE],
])('%s with a file known to be gone: saved but not published, and the next press publishes', async (_, button, extra) => {
  await save(EDIT, written, expiredOne())
  const activity = { ...view('a-1'), ...extra, draft: { ...draft, title: written.title } }
  const routes = { ...server('a-1', [], ['fresh']), 'GET /activities/a-1': activity, 'PUT /activities/a-1': activity, 'POST /activities/a-1/publish': activity }
  let calls = openEdit(routes)
  await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toBeInTheDocument())
  await restore()
  await press(button)
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  expect(puts(calls)).toEqual([[{ id: 'fresh', visible: true }]])
  expect(published(calls)).toBe(0)
  expect(where()).toBe('/teach/activities/a-1/edit')

  // Reloading does not lose the note (nothing else is unsaved, so nothing is asked).
  cleanup()
  calls = openEdit(routes)
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  await waitFor(() => expect(rows()).toEqual([['fresh.pdf', true]]))
  await press(button)
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(published(calls)).toBe(1)
  expect(await loadActivityDraft(EDIT)).toBeNull()
})

test('a locked activity with a file known to be gone: stays on the page once, then leaves', async () => {
  await save(EDIT, fromDraft(draft), expiredOne())
  const activity = { ...view('a-1'), ...LIVE, locked: true, available_actions: ['update_details', 'end_now', 'copy', 'delete'] }
  openEdit({ ...server('a-1', [], ['fresh']), 'GET /activities/a-1': activity })
  await restore()
  await press('儲存變更')
  expect(await screen.findByText(/不在了：old\.pdf。其他內容已儲存。.*再按一次就會照目前的清單完成。/)).toBeInTheDocument()
  expect(where()).toBe('/teach/activities/a-1/edit')
  await press('儲存變更')
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  expect(await loadActivityDraft(EDIT)).toBeNull()
})

test('saving without publishing keeps the note, a later 建立活動 still stops once', async () => {
  await save(EDIT, written, expiredOne())
  const calls = openEdit({ ...server('a-1', [], ['fresh']), 'POST /activities/a-1/publish': view('a-1') })
  await restore()
  await press('儲存變更')
  expect(screen.getByText(/沒有放進清單：old\.pdf。/)).toBeInTheDocument()
  await press('建立活動')
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  expect(published(calls)).toBe(0)
  await press('建立活動')
  await waitFor(() => expect(published(calls)).toBe(1))
})

test('another file of the same name does not count as the lost one: still stops once', async () => {
  await save(NEW, written, expiredOne())
  jest.mocked(uploadActivityMaterial).mockResolvedValue({ ...material('again'), title: 'old.pdf' })
  const calls = openNew(created({ ...server('a-9', [], ['fresh', 'again']), 'POST /activities/a-9/publish': view('a-9') }))
  await restore()
  await act(async () => { fireEvent.change(screen.getByTestId('material-file'), { target: { files: [new File(['%PDF-1.4'], 'old.pdf', { type: 'application/pdf' })] } }) })
  await waitFor(() => expect(rows()).toHaveLength(2))
  expect(screen.getByText(/沒有放進清單：old\.pdf。/)).toBeInTheDocument()
  await press('建立活動')
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  expect(published(calls)).toBe(0)
  await press('建立活動')
  await waitFor(() => expect(published(calls)).toBe(1))
})

test('the note alone comes back without asking; the list stays as another device left it since', async () => {
  // Here: 'removed' taken out, 'old' found gone, everything else saved; the first press stopped.
  const list = kept([material('a'), material('b'), material('old')], { a: 0, b: 0, removed: 0, old: Date.now() - 49 * HOUR })
  await save(EDIT, fromDraft(draft), list)
  openEdit(server('a-1', [material('a'), material('b'), material('removed')]))
  await restore()
  await press('建立活動')
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  cleanup()

  // Elsewhere: the order changed, 'a' hidden, 'removed' put back.
  const calls = openEdit({ ...server('a-1', [material('b'), material('removed'), material('a', false)]), 'POST /activities/a-1/publish': view('a-1') })
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  expect(screen.queryByText('恢復')).not.toBeInTheDocument()
  await waitFor(() => expect(rows()).toEqual([['b.pdf', true], ['removed.pdf', true], ['a.pdf', false]]))
  await press('建立活動')
  await waitFor(() => expect(published(calls)).toBe(1))
  expect(puts(calls)).toEqual([])
})

// ---- 這台裝置寫不進暫存 ----

/** Storage that is full for the created activity's copy; what is already kept stays readable. */
function fullFor(key: string) {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  const kv = memoryKV()
  setDraftBackend({ ...kv, put: async (at, value) => { if (at === key) throw new DOMException('full', 'QuotaExceededError'); await kv.put(at, value) } })
}
afterEach(() => { jest.restoreAllMocks() })

test('neither the list nor this device’s copy could be saved: the old copy stays and the page says so', async () => {
  fullFor(EDIT9)
  await save(NEW, written, kept([material('one')]))
  const calls = openNew(created({ ...server('a-9', [], ['one']), 'PUT /activities/a-9/materials': () => { throw new TypeError('Failed to fetch') } }))
  await restore()
  await press('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByText(/這台裝置也沒能暫存。.*請選捨棄，否則會多建立一個活動。/)).toBeInTheDocument()
  expect(screen.queryByText(/清單已放回下面/)).not.toBeInTheDocument()
  expect((await loadActivityDraft(NEW))?.materials?.items).toHaveLength(1)
  expect([made(calls), published(calls)]).toEqual([1, 0])
})

test('this device’s copy could not be moved but the server has everything: no old copy is left', async () => {
  fullFor(EDIT9)
  await save(NEW, written, expiredOne())
  const calls = openNew(created({ ...server('a-9', [], ['fresh']), 'POST /activities/a-9/publish': view('a-9') }))
  await restore()
  await press('建立活動')
  expect(await screen.findByText(AGAIN)).toBeInTheDocument()
  expect(await loadActivityDraft(NEW)).toBeNull()
  await press('建立活動')
  await waitFor(() => expect(published(calls)).toBe(1))
})

describe('taken out with × on the card, then dropped into AI 出題 again after a reload', () => {
  const PAGE = 'https://en.wikipedia.org/wiki/Trolley_problem'
  const pdf = (name: string) => new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  const titles = () => rows().map(([title]) => title)
  async function aiPanel() {
    const tab = (await screen.findByText('AI 出題', { selector: '[role="tab"], [role="tab"] *' })).closest('[role="tab"]') as HTMLElement
    fireEvent.click(tab)
    return document.getElementById(tab.getAttribute('aria-controls') ?? '') as HTMLElement
  }
  async function toAi(names: string[], url?: string) {
    const panel = await aiPanel()
    if (names.length) fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files: names.map(pdf) } })
    if (url) {
      fireEvent.click(within(panel).getByText(/加入連結/))
      fireEvent.change(within(panel).getByLabelText('要加入的網址'), { target: { value: url } })
      fireEvent.click(within(panel).getByText('加入'))
    }
    await settle()
  }
  const takeOut = (title: string) => fireEvent.click(within(document.querySelector('[aria-labelledby="editor-materials"]') as HTMLElement).getByLabelText(`移除「${title}」`))
  /** What was taken out has been written to this device. */
  const remembered = (count: number) => waitFor(async () => expect((await loadActivityDraft(NEW))?.materials?.dismissed?.length ?? 0).toBeGreaterThanOrEqual(count))
  const uploads = () => jest.mocked(uploadActivityMaterial).mock.calls.length

  test('the same file and the same link stay out, the others come back', async () => {
    openNew()
    fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '我寫到一半的' } })
    await toAi(['解答.pdf', '講義.pdf'], PAGE)
    expect(titles()).toEqual(['解答.pdf', '講義.pdf', 'Trolley problem'])
    takeOut('解答.pdf')
    takeOut('Trolley problem')
    await remembered(2)

    cleanup()
    openNew()
    await restore()
    expect(titles()).toEqual(['講義.pdf'])
    await toAi(['解答.pdf'], PAGE)
    expect(titles()).toEqual(['講義.pdf'])
    expect(uploads()).toBe(2)
    expect(addActivityMaterialLink).toHaveBeenCalledTimes(1)
  })

  test('the only one stays out too, and an empty page asks nothing', async () => {
    openNew()
    await toAi(['解答.pdf'])
    takeOut('解答.pdf')
    await remembered(1)

    cleanup()
    openNew()
    await aiPanel()
    await settle()
    expect(screen.queryByText('恢復')).not.toBeInTheDocument()
    await toAi(['解答.pdf'])
    expect(titles()).toEqual([])
    expect(uploads()).toBe(1)
  })

  test('the only one, with a question written: restoring remembers it', async () => {
    openNew()
    fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '我寫到一半的' } })
    await toAi(['解答.pdf'])
    takeOut('解答.pdf')
    await remembered(1)

    cleanup()
    openNew()
    await restore()
    await toAi(['解答.pdf'])
    expect(titles()).toEqual([])
  })

  test('taken out after the reload, a link the server stored under another address stays out', async () => {
    const short = 'https://youtu.be/abc'
    jest.mocked(addActivityMaterialLink).mockImplementation(async () => ({ ...material('video'), kind: 'youtube', display: 'youtube', title: '影片', url: 'https://www.youtube.com/watch?v=abc' }))
    openNew()
    await toAi([], short)
    await waitFor(async () => expect((await loadActivityDraft(NEW))?.materials?.items).toHaveLength(1))

    cleanup()
    openNew()
    await restore()
    takeOut('影片')
    await toAi([], short)
    expect(titles()).toEqual([])
    expect(addActivityMaterialLink).toHaveBeenCalledTimes(1)
  })

  test('復原 forgets it: after a reload AI 出題 may bring that file in again', async () => {
    openNew()
    await toAi(['講義.pdf'])
    takeOut('講義.pdf')
    await remembered(1)
    await press('復原')
    await waitFor(async () => expect((await loadActivityDraft(NEW))?.materials).toMatchObject({ items: [{ title: '講義.pdf' }] }))
    expect((await loadActivityDraft(NEW))?.materials?.dismissed ?? []).toEqual([])
  })

  test('the teacher can still give it to students by adding it on the card, and it stays after another reload', async () => {
    openNew()
    await toAi(['解答.pdf'], PAGE)
    takeOut('解答.pdf')
    takeOut('Trolley problem')
    await remembered(2)

    cleanup()
    openNew()
    await aiPanel()
    await settle()
    await act(async () => { fireEvent.change(screen.getByTestId('material-file'), { target: { files: [pdf('解答.pdf')] } }) })
    fireEvent.change(screen.getByLabelText('貼上網址'), { target: { value: PAGE } })
    await press('加連結')
    expect(rows()).toEqual([['解答.pdf', true], ['Trolley problem', true]])
    await waitFor(async () => expect((await loadActivityDraft(NEW))?.materials?.items).toHaveLength(2))

    cleanup()
    openNew()
    await restore()
    expect(rows()).toEqual([['解答.pdf', true], ['Trolley problem', true]])
  })

  test('a draft kept before this was remembered restores its list, and AI 出題 brings files in as before', async () => {
    await save(NEW, written, kept([material('講義')]))
    openNew()
    await restore()
    expect(titles()).toEqual(['講義.pdf'])
    await toAi(['補充.pdf'])
    expect(titles()).toEqual(['講義.pdf', '補充.pdf'])
  })
})
