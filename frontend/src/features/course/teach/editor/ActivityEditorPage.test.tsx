import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError } from '../../../../contract/classroomClient'
import { applyLocale } from '../../../../i18n'
import { mockApi, renderAt, signedIn } from '../../../../testing/pageHarness'
import { readableText } from '../../../auth/testText'
import { ActivityEditorPage } from './ActivityEditorPage'
import { loadActivityDraft, memoryKV, saveActivityDraft, setDraftBackend } from './draftStorage'
import { emptyForm, fromDraft, toEpochSeconds } from './editorState'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { body?: Record<string, unknown> } = {}) => api(path, method, options.body),
  }
})

let counter = 0
beforeEach(() => {
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` } })
  setDraftBackend(memoryKV())
})
afterAll(() => setDraftBackend(null))

const now = Math.floor(Date.now() / 1000)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 1, available_actions: [],
}
const draft = { title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: now + 86400 }
function view(extra: Record<string, unknown> = {}) {
  return {
    id: 'a-1', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null,
    draft, starts_at: null, ends_at: draft.ends_at, available_actions: ['update', 'publish', 'copy', 'delete'], ...extra,
  }
}
// 新增活動頁右側欄會讀題庫商店和老師自己的題目（題庫 2/3）；用非中文題目，西班牙文頁面的測試才驗得出介面有沒有中文
const storeTopics = [
  { id: 't-r', title: 'Lost wallet', body: 'You find a wallet on the bus.', category: 'life', recommended: true },
  { id: 't-n', title: 'Group project', body: 'One member does nothing.', category: 'self', recommended: false },
]
const where = () => screen.getByTestId('where').textContent
const editorRoutes = <>
  <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />
  <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />
</>

function openNew(routes: Record<string, unknown> = {}) {
  const calls = mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': storeTopics, 'GET /teacher-bank/items': { items: [] }, ...routes })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, editorRoutes)
  return calls
}

function openEdit(v: Record<string, unknown>, routes: Record<string, unknown> = {}, state?: unknown) {
  const calls = mockApi({ 'GET /activities/a-1': v, 'GET /courses/c-1?role=teacher': course, ...routes })
  renderAt('/teach/activities/a-1/edit', '/__none', null, editorRoutes)
  void state
  return calls
}

// 下個月 24 日 23:59：用選擇器選，和老師的操作一樣
const later = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 24)
const endPicked = { date: `${later.getFullYear()}-${String(later.getMonth() + 1).padStart(2, '0')}-24`, time: '23:59' }

function pickEnd() {
  fireEvent.click(screen.getByRole('button', { name: /^結束時間/ }))
  const picker = screen.getByRole('dialog', { name: '選擇日期' })
  fireEvent.click(within(picker).getByRole('button', { name: '下個月' }))
  fireEvent.click(within(picker).getByRole('button', { name: `${later.getFullYear()}年${later.getMonth() + 1}月24日` }))
  fireEvent.click(within(screen.getByRole('listbox', { name: '時' })).getByRole('option', { name: '23' }))
  fireEvent.click(within(screen.getByRole('listbox', { name: '分' })).getByRole('option', { name: '59' }))
  fireEvent.click(screen.getByRole('button', { name: '確認' }))
}

async function fillNew() {
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '第三週倫理討論' } })
  fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: '一輛失控的電車正駛向五名工人。' } })
  pickEnd()
}

async function click(name: string | RegExp) {
  const button = screen.getByRole('button', { name })
  await act(async () => { fireEvent.click(button) })
}

const created = view({ id: 'a-9' })

test('save to activity list posts the complete draft and stays in the editor', async () => {
  const calls = openNew({ 'POST /courses/c-1/activities': created, 'GET /activities/a-9': created })
  await fillNew()
  await click('儲存至活動列表')
  const body = calls.find(call => call.key === 'POST /courses/c-1/activities')?.body as Record<string, unknown>
  expect(body).toEqual({ title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: toEpochSeconds(endPicked.date, endPicked.time) })
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByText('已儲存至活動列表，學生仍看不到')).toBeInTheDocument()
})

test('create activity posts then publishes then returns to course', async () => {
  const calls = openNew({ 'POST /courses/c-1/activities': created, 'GET /activities/a-9': created, 'POST /activities/a-9/expansion': created, 'POST /activities/a-9/publish': view({ id: 'a-9', status: 'open' }) })
  await fillNew()
  await click('建立活動')
  expect(calls.map(call => call.key).filter(key => key.startsWith('POST'))).toEqual(['POST /courses/c-1/activities', 'POST /activities/a-9/expansion', 'POST /activities/a-9/publish'])
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test('invalid form shows the summary and calls no api', async () => {
  const calls = openNew()
  await screen.findByLabelText(/^活動名稱/)
  await click('建立活動')
  // 頂端只說一句，不逐條列出；畫面跳到第一個錯的欄位
  const summary = screen.getByRole('alert')
  expect(summary).toHaveTextContent(/^部分欄位尚未填寫$/)
  expect(within(summary).queryAllByRole('button')).toHaveLength(0)
  expect(screen.getByLabelText(/^活動名稱/)).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByLabelText(/^情境描述/)).toHaveAttribute('aria-invalid', 'true')
  // 時間在最上面，第一個錯的欄位是結束時間
  await waitFor(() => expect(screen.getByRole('button', { name: /^結束時間/ })).toHaveFocus())
  expect(calls.some(call => call.key.startsWith('POST'))).toBe(false)
})

test('field errors and hints are read as each control’s description', async () => {
  const windowHint = '時間到會自動結束；你也可以在活動頁提早開始或結束。結束後，學生只能回看自己的紀錄。'
  openNew()
  const title = await screen.findByLabelText(/^活動名稱/)
  const scenario = screen.getByLabelText(/^情境描述/)
  expect(title).toHaveAccessibleDescription('')
  expect(scenario).toHaveAccessibleDescription('')
  expect(screen.getByRole('button', { name: /^結束時間/ })).toHaveAccessibleDescription(windowHint)
  fireEvent.click(screen.getByRole('radio', { name: '指定時間' }))
  await click('建立活動')

  expect(title).toHaveAccessibleDescription('請填活動名稱')
  expect(scenario).toHaveAccessibleDescription('請填情境描述')
  expect(screen.getByRole('button', { name: /^開始時間/ })).toHaveAccessibleDescription(`請填開始時間 ${windowHint}`)
  expect(screen.getByRole('button', { name: /^結束時間/ })).toHaveAccessibleDescription(`請填結束時間 ${windowHint}`)

  // 補好就只剩說明
  fireEvent.change(title, { target: { value: '第三週倫理討論' } })
  fireEvent.change(scenario, { target: { value: '一輛失控的電車' } })
  expect(title).toHaveAccessibleDescription('')
  expect(scenario).toHaveAccessibleDescription('')
})

test('the editor has a name and a scenario input and no question, option or panel controls', async () => {
  openNew()
  const name = await screen.findByLabelText(/^活動名稱/)
  const scenario = screen.getByLabelText(/^情境描述/)
  // 給學生看的資料只多一個貼網址的欄位，沒有「給學生的話」之類的其他欄位
  expect(screen.getAllByRole('textbox')).toEqual([name, scenario, screen.getByLabelText('貼上網址')])
  expect(name.tagName).toBe('INPUT')
  expect(scenario.tagName).toBe('TEXTAREA')
  // 超過上限不截斷，改成顯示字數並擋下儲存
  expect(name).not.toHaveAttribute('maxlength')
  expect(scenario).not.toHaveAttribute('maxlength')
  expect(screen.queryByLabelText(/^主題方向/)).toBeNull()
  expect(screen.queryByRole('button', { name: /新增空白題目|增加選項/ })).toBeNull()
  // 分頁只有題庫 2/3 的右側欄那兩個（舊的題目／選項面板已經拿掉）
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['題庫推薦', 'AI 出題'])
})

test('the start and end times come before the name and the scenario', async () => {
  openNew()
  const name = await screen.findByLabelText(/^活動名稱/)
  const end = screen.getByRole('button', { name: /^結束時間/ })
  const start = screen.getByRole('radiogroup', { name: '開始時間' })
  const scenario = screen.getByLabelText(/^情境描述/)
  const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  expect(follows(start, name) && follows(end, name) && follows(name, scenario)).toBe(true)
})

test('invalid submit reopens a collapsed section and focuses the first missing field', async () => {
  openNew()
  await screen.findByLabelText(/^活動名稱/)
  pickEnd()
  fireEvent.click(screen.getByRole('button', { expanded: true }))
  expect(screen.queryByLabelText(/^活動名稱/)).toBeNull()
  await click('建立活動')
  await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveFocus())
})

test('publish failure after create keeps the draft and flags end time', async () => {
  openNew({
    'POST /courses/c-1/activities': created,
    'POST /activities/a-9/expansion': created,
    'POST /activities/a-9/publish': () => { throw new ApiError(422, 'ACTIVITY_TIME_INVALID') },
    'GET /activities/a-9': created,
  })
  await fillNew()
  await click('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByRole('alert')).toHaveTextContent(/^部分欄位尚未填寫$/)
  expect(screen.getByRole('button', { name: /^結束時間/ })).toHaveAttribute('aria-invalid', 'true')
})

test('editing a published activity puts then publishes', async () => {
  const published = view({ status: 'open', revision: 1, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] })
  const calls = openEdit(published, { 'PUT /activities/a-1': published, 'POST /activities/a-1/publish': published })
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '改過的名稱' } })
  expect(screen.queryByRole('button', { name: '建立活動' })).toBeNull()
  await click('儲存變更')
  const put = calls.find(call => call.key === 'PUT /activities/a-1')?.body as Record<string, unknown>
  expect(put.title).toBe('改過的名稱')
  expect(put.starts_at).toBe(now - 600)
  expect(calls.some(call => call.key === 'POST /activities/a-1/publish')).toBe(true)
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test('publish failure keeps pending changes visible', async () => {
  const published = view({ status: 'open', revision: 1, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] })
  openEdit(published, {
    'PUT /activities/a-1': { ...published, has_unpublished_changes: true },
    'POST /activities/a-1/publish': () => { throw new ApiError(422, 'ACTIVITY_TIME_INVALID') },
  })
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '改過的名稱' } })
  await click('儲存變更')
  expect(await screen.findByText('變更已保留，但尚未發布；學生仍看到上一個版本')).toBeInTheDocument()
  expect(where()).toBe('/teach/activities/a-1/edit')
})

test('pending changes from the server are shown on load', async () => {
  openEdit(view({ status: 'open', revision: 1, has_unpublished_changes: true, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] }))
  expect(await screen.findByText(/有未發布的變更/)).toBeInTheDocument()
})

const lockedView = view({ status: 'open', revision: 1, locked: true, starts_at: now - 600, available_actions: ['update_details', 'end_now', 'copy', 'delete'] })

test('locked activity edits only title and end through patch', async () => {
  const calls = openEdit(lockedView, { 'PATCH /activities/a-1': lockedView })
  expect(await screen.findByText('題目已鎖定')).toBeInTheDocument()
  expect(screen.getByLabelText(/^活動名稱/)).not.toHaveAttribute('readonly')
  expect(screen.getByLabelText(/^情境描述/)).toHaveAttribute('readonly')
  fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: '新名稱' } })
  await click('儲存變更')
  expect(calls.find(call => call.key === 'PATCH /activities/a-1')?.body).toEqual({ title: '新名稱' })
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test('locked activity with pending changes explains copy path', async () => {
  openEdit({ ...lockedView, has_unpublished_changes: true })
  expect(await screen.findByText('活動在變更發布前已被鎖定，學生仍看到上一個版本。複製成新活動可以保留這些變更。')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '複製成新活動' })).toBeInTheDocument()
})

test('copy from locked banner opens the new draft with a copied note', async () => {
  openEdit(lockedView, {
    'POST /activities/a-1/copy': view({ id: 'a-2' }),
    'GET /activities/a-2': view({ id: 'a-2' }),
  })
  await screen.findByText('題目已鎖定')
  await click('複製成新活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-2/edit'))
  expect(await screen.findByText('這是「第三週倫理討論」的複本，修改後再建立活動。')).toBeInTheDocument()
})

test('delete from the editor confirms then returns to the course', async () => {
  const calls = openEdit(view(), { 'DELETE /activities/a-1': null })
  await screen.findByLabelText(/^活動名稱/)
  await click('刪除活動')
  await click('確認刪除')
  expect(calls.some(call => call.key === 'DELETE /activities/a-1')).toBe(true)
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

test('ended activity is read-only', async () => {
  openEdit(view({ status: 'ended', revision: 1, starts_at: now - 7200, ends_at: now - 60, available_actions: ['copy', 'delete'] }))
  expect(await screen.findByLabelText(/^活動名稱/)).toHaveAttribute('readonly')
  expect(screen.getByLabelText(/^情境描述/)).toHaveAttribute('readonly')
  expect(screen.queryByRole('button', { name: '儲存變更' })).toBeNull()
  expect(screen.queryByRole('button', { name: '建立活動' })).toBeNull()
  expect(screen.getByRole('button', { name: '複製成新活動' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '刪除活動' })).toBeInTheDocument()
})

test('offers to restore an unfinished form without overwriting the server copy', async () => {
  await saveActivityDraft('u-1:activity:a-1', { ...emptyForm(), title: '本機寫到一半' }, new Date().toISOString())
  openEdit(view())
  expect(await screen.findByRole('dialog', { name: /找到/ })).toBeInTheDocument()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('第三週倫理討論')
  await click('恢復')
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('本機寫到一半')
})

test('autosave status is shown', async () => {
  openNew()
  expect(await screen.findByText('內容會自動暫存在這台裝置')).toBeInTheDocument()
})

test('es locale renders without Chinese', async () => {
  await applyLocale('es')
  mockApi({ 'GET /auth/me': { ...signedIn, locale: 'es' }, 'GET /courses/c-1?role=teacher': { ...course, name: 'Ethics' }, 'GET /solo/practice/bank': storeTopics })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null, editorRoutes)
  expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
  expect(readableText(document.body)).not.toMatch(/[㐀-鿿]/)
})

test("copy opens the copy's own content", async () => {
  const copyView = view({ id: 'a-2', draft: { ...draft, title: '複本的名稱' } })
  const calls = openEdit(lockedView, {
    'POST /activities/a-1/copy': copyView,
    'GET /activities/a-2': copyView,
    'PUT /activities/a-2': copyView,
  })
  await screen.findByText('題目已鎖定')
  await click('複製成新活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-2/edit'))
  expect(await screen.findByDisplayValue('複本的名稱')).toBeInTheDocument()
  await click('儲存變更')
  const put = calls.find(call => call.key === 'PUT /activities/a-2')?.body as Record<string, unknown>
  expect(Object.keys(put).sort()).toEqual(['ends_at', 'scenario', 'starts_at', 'title'])
  expect(put.title).toBe('複本的名稱')
})

test('an old unfinished form with questions is not offered for restore', async () => {
  await saveActivityDraft('u-1:activity:a-1', { ...emptyForm(), title: '舊版', questions: [] } as never, new Date().toISOString())
  openEdit(view())
  await screen.findByLabelText(/^活動名稱/)
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('closing the restore dialog keeps the snapshot', async () => {
  await saveActivityDraft('u-1:activity:a-1', { ...fromDraft(draft), title: '本機寫到一半' }, new Date().toISOString())
  const first = openEdit(view())
  void first
  const dialog = await screen.findByRole('dialog', { name: /找到/ })
  fireEvent.keyDown(dialog, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('第三週倫理討論')
  expect((await loadActivityDraft('u-1:activity:a-1'))?.form.title).toBe('本機寫到一半')
})

test('restore is focused first', async () => {
  await saveActivityDraft('u-1:activity:a-1', { ...fromDraft(draft), title: '本機寫到一半' }, new Date().toISOString())
  openEdit(view())
  await screen.findByRole('dialog', { name: /找到/ })
  await waitFor(() => expect(screen.getByRole('button', { name: '恢復' })).toHaveFocus())
})

test('identical snapshot is cleared silently', async () => {
  await saveActivityDraft('u-1:activity:a-1', fromDraft(draft), new Date().toISOString())
  openEdit(view())
  await screen.findByLabelText(/^活動名稱/)
  await waitFor(async () => expect(await loadActivityDraft('u-1:activity:a-1')).toBeNull())
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('put rejected as locked reloads into the locked mode', async () => {
  let gets = 0
  const published = view({ status: 'open', revision: 1, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] })
  openEdit(published, {
    'GET /activities/a-1': () => (++gets === 1 ? published : lockedView),
    'PUT /activities/a-1': () => { throw new ApiError(409, 'ACTIVITY_LOCKED') },
  })
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '我改的名稱' } })
  await click('儲存變更')
  expect(await screen.findByText('題目已鎖定')).toBeInTheDocument()
  expect(screen.getByText('活動名稱或結束時間的修改還沒儲存，請再按一次「儲存變更」。')).toBeInTheDocument()
  expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('我改的名稱')
  // The question was not touched: nothing about it is lost.
  expect(screen.queryByText(/題目沒有存進去/)).toBeNull()
})

describe('a student starts while the teacher is rewriting the question', () => {
  const NEW = '老師剛寫的新情境'
  const LOCKED = '已經有學生開始作答，這次改的題目沒有存進去。下面是學生看到的版本。按「複製成新活動」，會帶上你剛寫的題目。'
  const published = view({ status: 'open', revision: 1, starts_at: now - 600, available_actions: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'] })
  const DRAFT_KEY = 'u-1:activity:a-1'

  /** Opens the published activity, writes a new question (and title), and is refused on saving. */
  async function refused(after: ReturnType<typeof view>, routes: Record<string, unknown> = {}, title?: string) {
    let locked = false
    const calls = openEdit(published, {
      'GET /activities/a-1': () => locked ? after : published,
      'PUT /activities/a-1': () => { locked = true; throw new ApiError(409, 'ACTIVITY_LOCKED') },
      ...routes,
    })
    fireEvent.change(await screen.findByLabelText(/^情境描述/), { target: { value: NEW } })
    if (title) fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: title } })
    await click('儲存變更')
    return calls
  }

  test('says the question was not saved and shows the one students have', async () => {
    await refused(lockedView, {}, '新名稱')
    expect(await screen.findByText(LOCKED)).toHaveAttribute('role', 'status')
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue(draft.scenario)
    // The title can still change: the teacher's stays, and is said to need saving.
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('新名稱')
    expect(screen.getByText('活動名稱或結束時間的修改還沒儲存，請再按一次「儲存變更」。')).toBeInTheDocument()
    expect(screen.queryByText('活動狀態已經改變，已重新整理')).toBeNull()
    await waitFor(async () => expect((await loadActivityDraft(DRAFT_KEY))?.form.scenario).toBe(NEW))
  })

  test('the copy takes the new question, and this activity stops keeping it', async () => {
    const copied = view({ id: 'a-2' })
    const calls = await refused(lockedView, {
      'POST /activities/a-1/copy': copied, 'PUT /activities/a-2': { ...copied, draft: { ...draft, scenario: NEW } },
      'GET /activities/a-2': { ...copied, draft: { ...draft, scenario: NEW } },
    })
    await screen.findByText(LOCKED)
    await click('複製成新活動')
    await waitFor(() => expect(where()).toBe('/teach/activities/a-2/edit'))
    expect(calls.find(call => call.key === 'PUT /activities/a-2')?.body).toEqual({ ...draft, scenario: NEW })
    expect(await screen.findByDisplayValue(NEW)).toBeInTheDocument()
    expect(await loadActivityDraft(DRAFT_KEY)).toBeNull()
  })

  test('a copy that cannot take it on the server gets it from this device', async () => {
    const copied = view({ id: 'a-2' })
    await refused(lockedView, {
      'POST /activities/a-1/copy': copied, 'PUT /activities/a-2': () => { throw new ApiError(500, 'BOOM') }, 'GET /activities/a-2': copied,
    }, '新名稱')
    await screen.findByText(LOCKED)
    await click('複製成新活動')
    await waitFor(() => expect(where()).toBe('/teach/activities/a-2/edit'))
    expect(await screen.findByDisplayValue(NEW)).toBeInTheDocument()
    // The unsaved title belongs to the first activity and is still kept for it.
    expect((await loadActivityDraft(DRAFT_KEY))?.form).toMatchObject({ title: '新名稱', scenario: draft.scenario })
  })

  test('restored later, saving the title does not throw the question away', async () => {
    await saveActivityDraft(DRAFT_KEY, { ...fromDraft(draft), title: '新名稱', scenario: NEW }, new Date().toISOString())
    const calls = openEdit(lockedView, { 'PATCH /activities/a-1': lockedView })
    await screen.findByLabelText(/^活動名稱/)
    await waitFor(() => expect(screen.getByRole('button', { name: '恢復' })).toBeInTheDocument())
    await click('恢復')
    expect(screen.getByText(LOCKED)).toBeInTheDocument()
    await click('儲存變更')
    expect(calls.find(call => call.key === 'PATCH /activities/a-1')?.body).toEqual({ title: '新名稱' })
    expect(where()).toBe('/teach/activities/a-1/edit')
    expect(screen.getByText(LOCKED)).toBeInTheDocument()
    expect((await loadActivityDraft(DRAFT_KEY))?.form.scenario).toBe(NEW)
  })

  test('the activity having ended is not put down to a student starting', async () => {
    await refused(view({ status: 'ended', revision: 1, locked: true, starts_at: now - 600, available_actions: ['copy', 'delete'] }))
    expect(await screen.findByText('活動已經結束，這次改的題目沒有存進去。按「複製成新活動」，會帶上你剛寫的題目。')).toBeInTheDocument()
    expect(screen.queryByText(/已經有學生開始作答/)).toBeNull()
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue(draft.scenario)
  })
})

test('an old link to a deleted activity says so with the way home', async () => {
  openEdit(view(), { 'GET /activities/a-1': () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') } })
  expect(await screen.findByRole('heading', { name: '找不到這個活動，可能已經被刪除。' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到首頁' })).toHaveAttribute('href', '/')
})

test('an activity that could not be read keeps the sentence that says to try again', async () => {
  openEdit(view(), { 'GET /activities/a-1': () => { throw new ApiError(500, 'BOOM') } })
  expect(await screen.findByRole('heading', { name: '伺服器暫時無法處理，請稍後再試。' })).toBeInTheDocument()
})

test('deleted elsewhere shows not found', async () => {
  openEdit(view(), { 'PUT /activities/a-1': () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') } })
  await screen.findByLabelText(/^活動名稱/)
  await click('儲存變更')
  expect(await screen.findByText('找不到這個活動')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回到課程頁' })).toHaveAttribute('href', '/teach/courses/c-1')
})

test('publish failure after create with another error explains it', async () => {
  openNew({
    'POST /courses/c-1/activities': created,
    'POST /activities/a-9/publish': () => { throw new ApiError(500, 'BOOM') },
    'GET /activities/a-9': created,
  })
  await fillNew()
  await click('建立活動')
  await waitFor(() => expect(where()).toBe('/teach/activities/a-9/edit'))
  expect(await screen.findByRole('alert')).toHaveTextContent('伺服器暫時無法處理，請稍後再試。')
})

test('server 422 opens the collapsed section', async () => {
  openEdit(view(), { 'PUT /activities/a-1': () => { throw new ApiError(422, [{ loc: ['body', 'ends_at'], type: 'missing' }]) } })
  await screen.findByLabelText(/^活動名稱/)
  await click('收合「基礎資訊」')
  expect(screen.queryByRole('button', { name: /^結束時間/ })).toBeNull()
  await click('儲存變更')
  expect(await screen.findByRole('button', { name: /^結束時間/ })).toHaveAttribute('aria-invalid', 'true')
  fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: '改一下' } })
  expect(screen.getByRole('button', { name: /^結束時間/ })).toHaveAttribute('aria-invalid', 'true')
})

test('read-only activity does not offer to extend the end', async () => {
  openEdit(view({ status: 'ended', revision: 1, starts_at: now - 7200, ends_at: now - 60, available_actions: ['copy', 'delete'] }))
  await screen.findByLabelText(/^活動名稱/)
  expect(screen.queryByText(/可以延後結束時間/)).toBeNull()
})

test('cancel and delete are disabled while saving', async () => {
  let finish: (value: unknown) => void = () => {}
  openEdit(view(), { 'PUT /activities/a-1': () => new Promise(resolve => { finish = resolve }) })
  await screen.findByLabelText(/^活動名稱/)
  await click('儲存變更')
  expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '刪除活動' })).toBeDisabled()
  await act(async () => { finish(view()) })
  expect(screen.getByRole('button', { name: '取消' })).not.toBeDisabled()
})

test('locked save without changes returns to the course', async () => {
  const calls = openEdit(lockedView)
  await screen.findByText('題目已鎖定')
  await click('儲存變更')
  expect(calls.some(call => call.key === 'PATCH /activities/a-1')).toBe(false)
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
})

// ---- 審核修正 ----
test('leaving through the breadcrumb right after typing still keeps the change', async () => {
  openEdit(view())
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '剛打的字' } })
  // 300ms 內就離開：SPA 導航不會觸發 beforeunload／visibilitychange
  fireEvent.click(screen.getByRole('link', { name: '科技倫理' }))
  await waitFor(() => expect(where()).toBe('/teach/courses/c-1'))
  await waitFor(async () => expect((await loadActivityDraft('u-1:activity:a-1'))?.form.title).toBe('剛打的字'))
})

test('a locked scheduled activity still keeps the end after its start', async () => {
  const at = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 15, 10, 0)
  const start = at.getTime() / 1000
  openEdit(view({
    status: 'scheduled', locked: true, revision: 1, starts_at: start, ends_at: start + 86400,
    draft: { ...draft, starts_at: start, ends_at: start + 86400 },
    available_actions: ['update_details', 'start_now', 'end_now', 'copy', 'delete'],
  }))
  // 選擇器會直接翻到目前結束時間（開始的隔天）所在的月份
  fireEvent.click(await screen.findByRole('button', { name: /^結束時間/ }))
  const month = `${at.getFullYear()}年${at.getMonth() + 1}月`
  expect(screen.getByRole('button', { name: `${month}14日` })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: `${month}15日` }))
  expect(within(screen.getByRole('listbox', { name: '時' })).getAllByRole('option')[0]).toHaveTextContent('10')
})

describe('question from the URL (題庫 1/3)', () => {
  const topic = { id: 't-1', title: '偷看答案', body: '考試時隔壁同學的答案就在眼前。', category: 'honesty' }
  const item = { id: 'b-1', title: '借錢不還', scenario: '朋友向你借了錢，一直沒有還。', created_at: 1, updated_at: 1 }
  const draftKey = 'u-1:new:c-1'

  function openWith(search: string, routes: Record<string, unknown> = {}) {
    const calls = mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': storeTopics, 'GET /teacher-bank/items': { items: [] }, ...routes })
    renderAt('/teach/courses/c-1/activities/new' + search, '/__none', null, editorRoutes)
    return calls
  }

  test('?topic= fills name and scenario from the store, then leaves the URL', async () => {
    openWith('?topic=t-1', { 'GET /solo/practice/bank': [topic] })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('偷看答案'))
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue('考試時隔壁同學的答案就在眼前。')
    expect(screen.getByLabelText(/^活動名稱/)).not.toHaveAttribute('readonly')
    await waitFor(() => expect(where()).toBe('/teach/courses/c-1/activities/new'))
  })

  test('?bankItem= fills from the personal bank', async () => {
    const calls = openWith('?bankItem=b-1', { 'GET /teacher-bank/items/b-1': item })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('借錢不還'))
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue('朋友向你借了錢，一直沒有還。')
    // 個人題庫的題目直接讀那一題（題庫商店那份只有右側欄會讀）
    expect(calls.some(call => call.key === 'GET /teacher-bank/items/b-1')).toBe(true)
  })

  test('?bankItem= fills in the language the bank showed; a title over the limit comes in whole and says so', async () => {
    const title = `The friend who never ${'ever '.repeat(16)}paid back a cent`
    openWith('?bankItem=b-1', { 'GET /teacher-bank/items/b-1': { ...item, translated_title: title, translated_scenario: 'A friend borrowed money.', text_lang: 'en' } })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue(title))
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue('A friend borrowed money.')
    expect(screen.getByLabelText(/^活動名稱/)).toHaveAttribute('aria-invalid', 'true')
  })

  test('both parameters: topic wins', async () => {
    const calls = openWith('?topic=t-1&bankItem=b-1', { 'GET /solo/practice/bank': [topic], 'GET /teacher-bank/items/b-1': item })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('偷看答案'))
    expect(calls.some(call => call.key === 'GET /teacher-bank/items/b-1')).toBe(false)
  })

  test('while loading the form cannot be edited', async () => {
    let answer: (value: unknown) => void = () => {}
    openWith('?bankItem=b-1', { 'GET /teacher-bank/items/b-1': () => new Promise(resolve => { answer = resolve }) })
    expect(await screen.findByText('正在帶入題目…')).toBeInTheDocument()
    expect(screen.getByLabelText(/^活動名稱/)).toHaveAttribute('readonly')
    expect(screen.getByRole('button', { name: '建立活動' })).toBeDisabled()
    await act(async () => { answer(item) })
    expect(screen.queryByText('正在帶入題目…')).toBeNull()
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('借錢不還')
  })

  test('a missing question opens a blank form with a note, and the usual restore question', async () => {
    await saveActivityDraft(draftKey, { ...emptyForm(), title: '本機寫到一半' }, new Date().toISOString())
    openWith('?bankItem=b-9', { 'GET /teacher-bank/items/b-9': () => { throw new ApiError(404, 'TEACHER_BANK_ITEM_NOT_FOUND') } })
    expect(await screen.findByText('找不到這個題目，可能已經被刪除')).toBeInTheDocument()
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('')
    expect(await screen.findByRole('dialog', { name: /找到/ })).toBeInTheDocument()
    await waitFor(() => expect(where()).toBe('/teach/courses/c-1/activities/new'))
  })

  test('a topic not in the store counts as missing', async () => {
    openWith('?topic=t-9', { 'GET /solo/practice/bank': [topic] })
    expect(await screen.findByText('找不到這個題目，可能已經被刪除')).toBeInTheDocument()
  })

  test('other failures show the error and retry', async () => {
    let fail = true
    openWith('?bankItem=b-1', { 'GET /teacher-bank/items/b-1': () => { if (fail) throw new ApiError(500, 'INTERNAL'); return item } })
    const retry = await screen.findByRole('button', { name: '重試' })
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('')
    // 讀過就從網址拿掉，重試只在這一頁（重新整理不會再讀一次，免得蓋掉之後寫的）
    expect(where()).toBe('/teach/courses/c-1/activities/new')
    fail = false
    await act(async () => { fireEvent.click(retry) })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('借錢不還'))
    expect(screen.queryByRole('button', { name: '重試' })).toBeNull()
  })

  // 讀取失敗後老師自己寫了：重試拿掉，讀到的題目沒有機會蓋過他寫的
  test('after a failed read, writing the name or scenario takes the retry away', async () => {
    openWith('?bankItem=b-1', { 'GET /teacher-bank/items/b-1': () => { throw new ApiError(500, 'INTERNAL') } })
    await screen.findByText('重試')
    fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: '我自己寫的情境' } })
    expect(screen.queryByText('重試')).toBeNull()
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue('我自己寫的情境')
  })

  test('after a failed read, restoring the local draft takes the retry away too', async () => {
    await saveActivityDraft(draftKey, { ...emptyForm(), title: '本機寫到一半' }, new Date().toISOString())
    openWith('?bankItem=b-1', { 'GET /teacher-bank/items/b-1': () => { throw new ApiError(500, 'INTERNAL') } })
    await screen.findByText('重試')
    await screen.findByRole('dialog', { name: /找到/ })
    await click('恢復')
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('本機寫到一半')
    expect(screen.queryByText('重試')).toBeNull()
  })

  test('the question wins over a local draft and becomes the new local draft', async () => {
    await saveActivityDraft(draftKey, { ...emptyForm(), title: '本機寫到一半' }, new Date().toISOString())
    openWith('?topic=t-1', { 'GET /solo/practice/bank': [topic] })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('偷看答案'))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(async () => expect((await loadActivityDraft(draftKey))?.form.title).toBe('偷看答案'))
  })

  test('after the question is filled, reloading offers the latest content instead of the question', async () => {
    openWith('?topic=t-1', { 'GET /solo/practice/bank': [topic] })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('偷看答案'))
    fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: '偷看答案（改過）' } })
    await waitFor(async () => expect((await loadActivityDraft(draftKey))?.form.title).toBe('偷看答案（改過）'))
    const url = where()
    cleanup()
    openWith(url!.replace('/teach/courses/c-1/activities/new', ''))
    await screen.findByRole('dialog', { name: /找到/ })
    await click('恢復')
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('偷看答案（改過）')
  })
})

describe('pick a question while creating (題庫 2/3)', () => {
  const mine = { items: [{ id: 'b-1', title: 'Borrowed money', scenario: 'A friend never paid you back.\nWhat now?', created_at: 1, updated_at: 1 }] }
  const nameField = () => screen.getByLabelText(/^活動名稱/)
  const scenarioField = () => screen.getByLabelText(/^情境描述/)

  async function cardButton(title: string) {
    const list = await screen.findByRole('list', { name: '推薦題目' })
    const card = within(list).getAllByRole('listitem').find(item => within(item).queryByRole('heading', { name: title }))!
    const button = within(card).getByRole('button')
    await waitFor(() => expect(button).toBeEnabled())
    return button
  }

  function type(name: string, scenario: string) {
    fireEvent.change(nameField(), { target: { value: name } })
    fireEvent.change(scenarioField(), { target: { value: scenario } })
  }

  test('the sidebar is only on the new-activity page', async () => {
    openEdit(view())
    await screen.findByLabelText(/^活動名稱/)
    expect(screen.queryByRole('tab', { name: '題庫推薦' })).toBeNull()
  })

  test('only recommended questions are listed, in file order', async () => {
    openNew({ 'GET /solo/practice/bank': [...storeTopics, { id: 't-r2', title: 'Second pick', body: 'b', category: 'tech', recommended: true }] })
    const list = await screen.findByRole('list', { name: '推薦題目' })
    expect(within(list).getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Lost wallet', 'Second pick'])
    expect(screen.getByRole('tab', { name: '題庫推薦' })).toHaveAttribute('aria-selected', 'true')
  })

  test('empty fields: use fills both at once, marks the card and moves the cursor to the name', async () => {
    openNew()
    const use = await cardButton('Lost wallet')
    await act(async () => { fireEvent.click(use) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('Lost wallet')
    expect(scenarioField()).toHaveValue('You find a wallet on the bus.')
    expect(nameField()).toHaveFocus()
    const applied = screen.getByRole('button', { name: '已帶入' })
    expect(applied).toBeDisabled()
    // 改了內容就變回「使用這題」
    fireEvent.change(nameField(), { target: { value: 'Lost wallet!' } })
    expect(screen.queryByRole('button', { name: '已帶入' })).toBeNull()
  })

  // 英、西文題目比中文長：整題帶入，一個字都不截，帶入後顯示「已帶入」、字數和自己的上限
  test('a long English question is used whole and can be saved', async () => {
    const body = 'word '.repeat(240) + 'Would you?'
    openNew({ 'GET /solo/practice/bank': [{ id: 't-long', title: 'Long one', body, category: 'life', recommended: true }] })
    const use = await cardButton('Long one')
    await act(async () => { fireEvent.click(use) })
    expect(scenarioField()).toHaveValue(body)
    expect(screen.getByText(`${body.length}／1500 字`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '已帶入' })).toBeDisabled()
    expect(screen.queryByText('超過字數上限，請刪減後再儲存')).toBeNull()
  })

  test('text of the teacher over the limit is kept, counted and not saved', async () => {
    const calls = openNew()
    await screen.findByLabelText(/^活動名稱/)
    type('題'.repeat(41), '字'.repeat(301))
    expect(nameField()).toHaveValue('題'.repeat(41))
    expect(scenarioField()).toHaveValue('字'.repeat(301))
    expect(screen.getByText('41／40 字')).toBeInTheDocument()
    expect(screen.getByText('301／300 字')).toBeInTheDocument()
    expect(screen.getAllByText('超過字數上限，請刪減後再儲存')).toHaveLength(2)
    await click('儲存至活動列表')
    expect(calls.filter(call => call.key.startsWith('POST /courses/'))).toEqual([])
  })

  test('an English title may take 100 characters, one more is refused', async () => {
    const calls = openNew()
    await screen.findByLabelText(/^活動名稱/)
    type('t'.repeat(100), 'Would you?')
    expect(screen.getByText('100／100 字')).toBeInTheDocument()
    expect(screen.queryByText('超過字數上限，請刪減後再儲存')).toBeNull()
    type('t'.repeat(101), 'Would you?')
    expect(screen.getByText('101／100 字')).toBeInTheDocument()
    expect(screen.getByText('超過字數上限，請刪減後再儲存')).toBeInTheDocument()
    await click('儲存至活動列表')
    expect(calls.filter(call => call.key.startsWith('POST /courses/'))).toEqual([])
  })

  test('only spaces counts as empty', async () => {
    openNew()
    await screen.findByLabelText(/^活動名稱/)
    type('  ', '\n ')
    const use = await cardButton('Lost wallet')
    await act(async () => { fireEvent.click(use) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('Lost wallet')
  })

  test('typed content: asks first; keep changes nothing, replace swaps both fields', async () => {
    openNew()
    await screen.findByLabelText(/^活動名稱/)
    type('My own', '')
    fireEvent.click(await cardButton('Lost wallet'))
    const confirm = screen.getByRole('dialog', { name: '要用「Lost wallet」取代目前的內容嗎？' })
    expect(within(confirm).getByRole('button', { name: '保留我寫的' })).toHaveFocus()
    fireEvent.click(within(confirm).getByRole('button', { name: '保留我寫的' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('My own')

    fireEvent.click(await cardButton('Lost wallet'))
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('My own')

    fireEvent.click(await cardButton('Lost wallet'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取代' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('Lost wallet')
    expect(scenarioField()).toHaveValue('You find a wallet on the bus.')
  })

  test('using a question clears old save errors, reopens the collapsed card and is kept on this device', async () => {
    openNew()
    await screen.findByLabelText(/^活動名稱/)
    await click('建立活動')
    expect(await screen.findByRole('heading', { name: '部分欄位尚未填寫' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /收合/ }))
    expect(screen.queryByLabelText(/^活動名稱/)).toBeNull()
    const use = await cardButton('Lost wallet')
    await act(async () => { fireEvent.click(use) })
    expect(screen.queryByRole('heading', { name: '部分欄位尚未填寫' })).toBeNull()
    expect(nameField()).toHaveValue('Lost wallet')
    expect(nameField()).toHaveFocus()
    await waitFor(async () => expect((await loadActivityDraft('u-1:new:c-1'))?.form.title).toBe('Lost wallet'))
  })

  test('cannot use a question while the restore question is open', async () => {
    await saveActivityDraft('u-1:new:c-1', { ...emptyForm(), title: '本機寫到一半' }, new Date().toISOString())
    openNew()
    await screen.findByRole('dialog', { name: /找到/ })
    const list = await screen.findByRole('list', { name: '推薦題目' })
    expect(within(list).getByRole('button', { name: '使用這題' })).toBeDisabled()
  })

  test('cannot use a question before this device’s draft has been read', async () => {
    // 本機暫存還沒讀完：先別讓老師帶入，免得帶入的內容接著又被當成「沒寫完的內容」問一次
    const kv = memoryKV()
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    setDraftBackend({ ...kv, keys: async () => { await gate; return kv.keys() } })
    openNew()
    const list = await screen.findByRole('list', { name: '推薦題目' })
    expect(within(list).getByRole('button', { name: '使用這題' })).toBeDisabled()
    await act(async () => { release() })
    await waitFor(() => expect(within(list).getByRole('button', { name: '使用這題' })).toBeEnabled())
  })

  test('cannot use a question while saving', async () => {
    let finish: (value: unknown) => void = () => {}
    openNew({ 'POST /courses/c-1/activities': () => new Promise(resolve => { finish = resolve }), 'GET /activities/a-9': created })
    const use = await cardButton('Lost wallet')
    await fillNew()
    await click('儲存至活動列表')
    expect(use).toBeDisabled()
    await act(async () => { finish(created) })
  })

  test('using a question changes only the two fields: the end time stays', async () => {
    const calls = openNew({ 'POST /courses/c-1/activities': created, 'GET /activities/a-9': created })
    const use = await cardButton('Lost wallet')
    await fillNew()
    await act(async () => { fireEvent.click(use) })
    await click('取代')
    await click('儲存至活動列表')
    const body = calls.find(call => call.key === 'POST /courses/c-1/activities')?.body as Record<string, unknown>
    expect(body).toEqual({ title: 'Lost wallet', scenario: 'You find a wallet on the bus.', starts_at: null, ends_at: toEpochSeconds(endPicked.date, endPicked.time) })
  })

  test('a failed read shows retry in the sidebar and the form still works', async () => {
    let fail = true
    openNew({ 'GET /solo/practice/bank': () => { if (fail) throw new ApiError(500, 'INTERNAL'); return storeTopics } })
    const retry = await screen.findByRole('button', { name: '重試' })
    fireEvent.change(nameField(), { target: { value: 'Still typing' } })
    expect(nameField()).toHaveValue('Still typing')
    fail = false
    await act(async () => { fireEvent.click(retry) })
    expect(await screen.findByRole('list', { name: '推薦題目' })).toBeInTheDocument()
  })

  test('the AI tab shows AI 出題 instead of the recommended list (details in AiDraftPanel.test)', async () => {
    openNew()
    const tab = await screen.findByRole('tab', { name: 'AI 出題' })
    fireEvent.click(tab)
    expect(screen.getByRole('button', { name: '生成題目' })).toBeDisabled()
    expect(screen.queryByRole('heading', { name: '功能開發中' })).toBeNull()
    expect(screen.queryByRole('list', { name: '推薦題目' })).toBeNull()
  })

  test('see all: picking from the bank fills the fields in place and closes the dialog', async () => {
    openNew({ 'GET /teacher-bank/items': mine })
    await screen.findByRole('list', { name: '推薦題目' })
    fireEvent.click(screen.getByRole('button', { name: '查看所有題目' }))
    const dialog = await screen.findByRole('dialog', { name: '從題庫挑選題目' })
    fireEvent.click(within(dialog).getByRole('tab', { name: '我的題目' }))
    await within(dialog).findByRole('heading', { name: 'Borrowed money' })
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '使用這題' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('Borrowed money')
    expect(scenarioField()).toHaveValue('A friend never paid you back.\nWhat now?')
  })

  test('see all with typed content: the confirm stacks on the picker; keep returns to it, replace closes both', async () => {
    openNew({ 'GET /teacher-bank/items': mine })
    await screen.findByLabelText(/^活動名稱/)
    type('My own', 'Mine')
    fireEvent.click(await screen.findByRole('button', { name: '查看所有題目' }))
    const picker = await screen.findByRole('dialog', { name: '從題庫挑選題目' })
    await within(picker).findByRole('heading', { name: 'Lost wallet', level: 2 })
    fireEvent.click(within(picker).getByRole('button', { name: /Group project/ }))
    fireEvent.click(within(picker).getByRole('button', { name: '使用這題' }))
    const confirm = screen.getByRole('dialog', { name: '要用「Group project」取代目前的內容嗎？' })
    fireEvent.keyDown(confirm, { key: 'Escape' })
    expect(screen.getAllByRole('dialog')).toEqual([picker])
    expect(nameField()).toHaveValue('My own')
    fireEvent.click(within(picker).getByRole('button', { name: '使用這題' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取代' })) })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nameField()).toHaveValue('Group project')
  })

  test('the picker shows 已帶入 for the question already in the fields', async () => {
    openNew({ 'GET /teacher-bank/items': mine })
    const use = await cardButton('Lost wallet')
    await act(async () => { fireEvent.click(use) })
    fireEvent.click(screen.getByRole('button', { name: '查看所有題目' }))
    const picker = await screen.findByRole('dialog', { name: '從題庫挑選題目' })
    await within(picker).findByRole('heading', { name: 'Lost wallet', level: 2 })
    expect(within(picker).getByRole('button', { name: '已帶入' })).toBeDisabled()
  })

  test('using a question clears the "question not found" notice from the URL', async () => {
    mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': storeTopics, 'GET /teacher-bank/items': { items: [] } })
    renderAt('/teach/courses/c-1/activities/new?topic=t-9', '/__none', null, editorRoutes)
    expect(await screen.findByText(/找不到這個題目/)).toBeInTheDocument()
    const use = await cardButton('Lost wallet')
    await act(async () => { fireEvent.click(use) })
    expect(screen.queryByText(/找不到這個題目/)).toBeNull()
  })
})

describe('先試一次 while creating (題庫 3/3)', () => {
  const trialRoute = <Route path="/teach/trials/:trialId" element={<p>trial-page</p>} />
  function openNewAt(url: string | { pathname: string; search?: string; state?: unknown }, routes: Record<string, unknown> = {}) {
    const calls = mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': storeTopics, 'GET /teacher-bank/items': { items: [] }, ...routes })
    renderAt(url, '/__none', null, <>{editorRoutes}{trialRoute}</>)
    return calls
  }
  const trialButton = () => screen.getByRole('button', { name: '先試一次' })

  test('cannot be pressed until both fields are filled, and says why', async () => {
    openNewAt('/teach/courses/c-1/activities/new')
    await screen.findByLabelText(/^活動名稱/)
    expect(trialButton()).toBeDisabled()
    expect(trialButton().parentElement).toHaveAttribute('title', '先填好活動名稱和情境描述，才能試一次')
    fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: '說謊救朋友' } })
    expect(trialButton()).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: '   ' } })
    expect(trialButton()).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: '你的朋友躲進了你家。' } })
    expect(trialButton()).toBeEnabled()
  })

  test('tries the two fields as typed, saving the form here first, and comes back with nothing asked', async () => {
    const calls = openNewAt('/teach/courses/c-1/activities/new', { 'POST /solo/trials': { trial_id: 't-1' } })
    await fillNew()
    await act(async () => { fireEvent.click(trialButton()) })
    await waitFor(() => expect(where()).toBe('/teach/trials/t-1?returnTo=%2Fteach%2Fcourses%2Fc-1%2Factivities%2Fnew'))
    expect(calls.find(call => call.key === 'POST /solo/trials')?.body).toEqual({ title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。' })
    // 換頁之前表單已經寫進本機暫存，結束時間也在
    const kept = await loadActivityDraft('u-1:new:c-1')
    expect(kept?.form.title).toBe('第三週倫理討論')
    expect(kept?.form.end).toEqual(endPicked)

    cleanup()
    openNewAt({ pathname: '/teach/courses/c-1/activities/new', state: { fromTrial: true } })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('第三週倫理討論'))
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue('一輛失控的電車正駛向五名工人。')
    expect(screen.queryByRole('dialog', { name: /找到/ })).toBeNull()
    // navigation state 拿掉了：之後重新整理照平常的規則
    await waitFor(() => expect(screen.getByTestId('where').dataset.state).toBe(''))
  })

  // 第四輪審查：題目第一次讀取失敗、老師自己寫完並試答，回來時同一題讀得到了——不能拿原題蓋掉老師寫的。
  // 拆成兩段：出發時試答的返回網址已經不帶題目；回來時就算網址還帶著題目，也用這一頁剛才的表單
  test('a question that failed to load is not carried to the trial and back', async () => {
    openNewAt('/teach/courses/c-1/activities/new?bankItem=b-1', {
      'GET /teacher-bank/items/b-1': () => { throw new ApiError(500, 'INTERNAL') }, 'POST /solo/trials': { trial_id: 't-1' },
    })
    // 這頁很大，用文字和標籤找，不用整頁的 role 查詢
    await screen.findByText('重試')
    fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: '第三週倫理討論' } })
    fireEvent.change(screen.getByLabelText(/^情境描述/), { target: { value: '一輛失控的電車正駛向五名工人。' } })
    await act(async () => { fireEvent.click(screen.getByText('先試一次')) })
    await waitFor(() => expect(where()).toMatch(/^\/teach\/trials\/t-1\?returnTo=/))
    expect(new URLSearchParams(where()!.split('?')[1]).get('returnTo')).toBe('/teach/courses/c-1/activities/new')
  })

  test('back from a trial, a question still in the address does not overwrite the form or its local copy', async () => {
    const written = { ...emptyForm(), title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', end: endPicked }
    await saveActivityDraft('u-1:new:c-1', written, new Date().toISOString())
    const item = { id: 'b-1', title: '原題', scenario: '原題的情境', created_at: 1, updated_at: 1 }
    const calls = openNewAt({ pathname: '/teach/courses/c-1/activities/new', search: '?bankItem=b-1', state: { fromTrial: true } }, { 'GET /teacher-bank/items/b-1': item })
    await waitFor(() => expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('第三週倫理討論'))
    await waitFor(() => expect(where()).toBe('/teach/courses/c-1/activities/new'))
    // 等過本機暫存的 300ms，確定沒有把原題存回去
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('第三週倫理討論')
    expect(screen.getByLabelText(/^情境描述/)).toHaveValue('一輛失控的電車正駛向五名工人。')
    const kept = await loadActivityDraft('u-1:new:c-1')
    expect(kept?.form.title).toBe('第三週倫理討論')
    expect(kept?.form.end).toEqual(endPicked)
    // 從試答回來不再讀那一題
    expect(calls.some(call => call.key === 'GET /teacher-bank/items/b-1')).toBe(false)
  })

  // 同一件事走重新整理：讀取失敗後網址已經不帶題目，重新整理照平常的規則問要不要恢復，不會再讀原題蓋上去
  test('after a failed read, a reload offers what was written instead of the question', async () => {
    const item = { id: 'b-1', title: '原題', scenario: '原題的情境', created_at: 1, updated_at: 1 }
    openNewAt('/teach/courses/c-1/activities/new?bankItem=b-1', { 'GET /teacher-bank/items/b-1': () => { throw new ApiError(500, 'INTERNAL') } })
    await screen.findByText('重試')
    fireEvent.change(screen.getByLabelText(/^活動名稱/), { target: { value: '我自己寫的' } })
    await waitFor(async () => expect((await loadActivityDraft('u-1:new:c-1'))?.form.title).toBe('我自己寫的'))
    const url = where()!
    cleanup()
    openNewAt(url, { 'GET /teacher-bank/items/b-1': item })
    await screen.findByRole('dialog', { name: /找到/ })
    await click('恢復')
    expect(screen.getByLabelText(/^活動名稱/)).toHaveValue('我自己寫的')
  })

  test('a reload after coming back follows the usual rule and offers to restore', async () => {
    await saveActivityDraft('u-1:new:c-1', { ...emptyForm(), title: '試答前寫的' }, new Date().toISOString())
    openNewAt('/teach/courses/c-1/activities/new')
    expect(await screen.findByRole('dialog', { name: /找到/ })).toBeInTheDocument()
  })

  test('no AI connection says so next to the field and stays', async () => {
    openNewAt('/teach/courses/c-1/activities/new', { 'POST /solo/trials': () => { throw new ApiError(503, 'TRIAL_UNAVAILABLE') } })
    await fillNew()
    await act(async () => { fireEvent.click(trialButton()) })
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('還沒有可用的 AI 連線')
    expect(within(alert).getByRole('link', { name: '前往 AI 連線設定' })).toHaveAttribute('href', '/teach/ai-settings')
    expect(where()).toBe('/teach/courses/c-1/activities/new')
  })

  test('editing an existing activity has no 先試一次', async () => {
    openEdit(view())
    await screen.findByLabelText(/^活動名稱/)
    expect(screen.queryByRole('button', { name: '先試一次' })).toBeNull()
  })
})

describe('picking today', () => {
  // Taipei or not, both fields are read and written in local time.
  beforeEach(() => { jest.useFakeTimers({ now: new Date(2026, 9, 9, 14, 20, 30) }) })
  afterEach(() => { jest.useRealTimers() })

  function pickToday(field: RegExp) {
    fireEvent.click(screen.getByRole('button', { name: field }))
    fireEvent.click(within(screen.getByRole('dialog', { name: '選擇日期' })).getByRole('button', { name: '2026年10月9日' }))
    fireEvent.click(screen.getByRole('button', { name: '確認' }))
  }

  test('as the end date offers an hour from now, not the next minute', async () => {
    openNew()
    await screen.findByLabelText(/^活動名稱/)
    pickToday(/^結束時間/)
    expect(screen.getByRole('button', { name: /^結束時間/ })).toHaveTextContent('2026年10月9日15:20')
  })

  test('as the start date still offers the earliest minute', async () => {
    openNew()
    await screen.findByLabelText(/^活動名稱/)
    fireEvent.click(screen.getByRole('radio', { name: '指定時間' }))
    pickToday(/^開始時間/)
    expect(screen.getByRole('button', { name: /^開始時間/ })).toHaveTextContent('2026年10月9日14:21')
  })
})
