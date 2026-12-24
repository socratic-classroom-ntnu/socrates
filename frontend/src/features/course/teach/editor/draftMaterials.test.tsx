import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError, uploadActivityMaterial, type ActivityMaterial } from '../../../../contract/classroomClient'
import { mockApi, renderAt } from '../../../../testing/pageHarness'
import { ActivityEditorPage } from './ActivityEditorPage'
import { type DraftMaterials, loadActivityDraft, memoryKV, saveActivityDraft, setDraftBackend } from './draftStorage'
import { emptyForm, fromDraft } from './editorState'

// 恢復這台裝置暫存的內容時，「給學生看的資料」也要回來：哪幾份、順序、「給學生看」勾選。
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
const rows = () => within(document.querySelector('[aria-labelledby="editor-materials"]') as HTMLElement).queryAllByLabelText('給學生看')
  .map(tick => [tick.closest('li')?.querySelector('strong')?.textContent, (tick as HTMLInputElement).checked])
const puts = (calls: { key: string; body: unknown }[]) => calls.filter(call => /^PUT .*\/materials$/.test(call.key)).map(call => (call.body as { items: unknown }).items)
const where = () => screen.getByTestId('where').textContent

test('files added to a new activity come back after a reload, with their order and ticks, and are saved', async () => {
  openNew()
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '我寫到一半的' } })
  const pdf = (name: string) => new File(['%PDF-1.4'], name, { type: 'application/pdf' })
  await act(async () => { fireEvent.change(screen.getByTestId('material-file'), { target: { files: [pdf('b.pdf'), pdf('a.pdf')] } }) })
  await waitFor(() => expect(rows()).toHaveLength(2))
  fireEvent.click(screen.getAllByLabelText('給學生看')[0])
  await waitFor(async () => expect((await loadActivityDraft(NEW))?.materials?.items.map(item => item.visible)).toEqual([false, true]))

  cleanup()
  // 時間另外補上，存檔才過得了檢查
  await save(NEW, written, (await loadActivityDraft(NEW))?.materials)
  const calls = openNew({ 'POST /courses/c-1/activities': view('a-9'), 'GET /activities/a-9': view('a-9'), ...server('a-9', [], ['a', 'b']) })
  await restore()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('我寫到一半的')
  expect(rows()).toEqual([['b.pdf', false], ['a.pdf', true]])
  await press('儲存至活動列表')
  expect(puts(calls)).toEqual([[{ id: 'b', visible: false }, { id: 'a', visible: true }]])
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
  // Before the reload: 'removed' taken out, 'hidden' unticked and moved last, 'added' uploaded.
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
