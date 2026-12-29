import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
import { mockApi, renderAt, signedInTeacher, type ApiRoutes } from '../../../testing/pageHarness'
import { readableText } from '../../auth/testText'
import { TeacherCoursePage } from './TeacherCoursePage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '介紹', goals: '目標',
  code: '3CKTGE7Q', code_enabled: true, allow_guest: false, student_count: 35, activity_count: 4,
  available_actions: ['update', 'rotate_code', 'disable_code', 'create_activity', 'delete'],
}

async function open(extra: ApiRoutes = {}, overrides: Record<string, unknown> = {}, locale = 'zh-Hant') {
  const calls = mockApi({
    'GET /auth/me': { ...signedInTeacher, locale },
    'GET /courses/c-1?role=teacher': { ...course, ...overrides },
    'GET /courses/c-1/activities?role=teacher': { role: 'teacher', items: [] },
    ...extra,
  })
  renderAt('/teach/courses/c-1/settings', '/teach/courses/:courseId/*', <TeacherCoursePage />)
  await waitFor(() => expect(document.getElementById('course-settings-name')).not.toBeNull())
  return calls
}

const box = (label: RegExp) => screen.getByRole('textbox', { name: label })
const type = (label: RegExp, value: string) => fireEvent.change(box(label), { target: { value } })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const sent = (calls: { key: string; body: unknown }[], method: string) => calls.filter(call => call.key === method + ' /courses/c-1')

test('shows the four fields as stored, with nothing to save yet', async () => {
  await open()
  expect(box(/課程名稱/)).toHaveValue('科技倫理')
  expect(box(/老師稱呼/)).toHaveValue('Fizzy')
  expect(box(/課程簡介/)).toHaveValue('介紹')
  expect(box(/教學目標/)).toHaveValue('目標')
  expect(screen.getByRole('button', { name: '儲存' })).toBeDisabled()
})

test('saves only what changed, and says so', async () => {
  let finish: () => void = () => {}
  let stored: Record<string, unknown> = course
  const calls = await open({
    'GET /courses/c-1?role=teacher': () => stored,
    'PATCH /courses/c-1': (body: Record<string, unknown>) => new Promise(resolve => {
      finish = () => { stored = { ...course, ...body }; resolve(stored) }
    }),
  })
  type(/課程名稱/, '科技與社會')
  await press('儲存')
  expect(screen.getByRole('button', { name: '儲存中…' })).toBeDisabled()
  expect(box(/課程名稱/)).toBeDisabled()
  await act(async () => { finish() })
  expect(sent(calls, 'PATCH')).toEqual([{ key: 'PATCH /courses/c-1', body: { name: '科技與社會' } }])
  expect(screen.getByText('已儲存')).toHaveAttribute('role', 'status')
  expect(screen.getByRole('button', { name: '儲存' })).toBeDisabled()
  // 頁首的課名跟著換
  expect(await screen.findByRole('heading', { level: 1, name: '科技與社會' })).toBeInTheDocument()
  type(/課程簡介/, '新的介紹')
  expect(screen.queryByText('已儲存')).toBeNull()
})

test('a failed save keeps what was typed', async () => {
  await open({ 'PATCH /courses/c-1': () => { throw new ApiError(500, 'BOOM') } })
  type(/教學目標/, '新的目標')
  await press('儲存')
  expect(screen.getByRole('alert')).toHaveTextContent('伺服器暫時無法處理，請稍後再試。')
  expect(box(/教學目標/)).toHaveValue('新的目標')
  expect(screen.getByRole('button', { name: '儲存' })).toBeEnabled()
})

test('a blank name is explained at the field without a request', async () => {
  const calls = await open()
  type(/課程名稱/, '   ')
  await press('儲存')
  expect(box(/課程名稱/)).toHaveAttribute('aria-invalid', 'true')
  expect(box(/課程名稱/)).toHaveAccessibleDescription(/這一欄必填。/)
  expect(sent(calls, 'PATCH')).toEqual([])
})

test('a 422 from the backend lands on its field', async () => {
  await open({ 'PATCH /courses/c-1': () => {
    throw new ApiError(422, [{ loc: ['body', 'teacher_name'], type: 'string_too_long', ctx: { max_length: 64 } }])
  } })
  type(/老師稱呼/, '王老師')
  await press('儲存')
  expect(box(/老師稱呼/)).toHaveAccessibleDescription(/最多 64 個字。/)
  expect(screen.queryByRole('alert')).toBeNull()
})

test('without the actions nothing can be changed or deleted', async () => {
  await open({}, { available_actions: [] })
  expect(box(/課程名稱/)).toBeDisabled()
  expect(screen.queryByRole('button', { name: '儲存' })).toBeNull()
  expect(screen.queryByRole('button', { name: '刪除課程' })).toBeNull()
})

test('the delete dialog says what goes, asks for no typing, and can be cancelled', async () => {
  const calls = await open()
  await press('刪除課程')
  const dialog = screen.getByRole('dialog', { name: '刪除「科技倫理」？' })
  expect(dialog).toHaveTextContent('35 位學生')
  expect(dialog).toHaveTextContent('4 個活動')
  expect(dialog).toHaveTextContent('刪除後無法復原。')
  expect(within(dialog).queryByRole('textbox')).toBeNull()
  await press('取消')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(sent(calls, 'DELETE')).toEqual([])
})

test('the dialog shows the numbers of now, not of when the page opened', async () => {
  let students = 35
  await open({ 'GET /courses/c-1?role=teacher': () => ({ ...course, student_count: students }) })
  students = 36
  await press('刪除課程')
  expect(screen.getByRole('dialog')).toHaveTextContent('36 位學生')
})

test.each([
  ['deleted', () => undefined],
  ['already deleted in another tab', () => { throw new ApiError(404, 'COURSE_NOT_FOUND') }],
])('%s: back to the teacher home, which is told the name', async (_, handler) => {
  const calls = await open({ 'DELETE /courses/c-1': handler })
  await press('刪除課程')
  await press('確定刪除')
  expect(sent(calls, 'DELETE')).toHaveLength(1)
  expect(screen.getByTestId('where')).toHaveTextContent('/?tab=teach')
  expect(screen.getByTestId('where')).toHaveAttribute('data-state', JSON.stringify({ deletedCourse: '科技倫理' }))
})

test('while deleting the dialog cannot be closed; a failure is shown in it', async () => {
  let fail: () => void = () => {}
  await open({ 'DELETE /courses/c-1': () => new Promise((_, reject) => { fail = () => reject(new ApiError(500, 'BOOM')) }) })
  await press('刪除課程')
  await press('確定刪除')
  expect(screen.getByRole('button', { name: '刪除中…' })).toBeDisabled()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  await act(async () => { fail() })
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent('伺服器暫時無法處理，請稍後再試。')
  expect(screen.getByRole('button', { name: '確定刪除' })).toBeEnabled()
})

test('es locale renders without Chinese', async () => {
  await applyLocale('es')
  await open({}, { name: 'Ethics', teacher_name: 'Ana', intro: '', goals: '' }, 'es')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Eliminar/ })) })
  expect(screen.getByRole('dialog')).toHaveTextContent('Ethics')
  expect(readableText(document.body)).not.toMatch(/[㐀-鿿]/)
})

test('saving a new description asks for its translations; saving only the goals does not', async () => {
  const cell = { field: 'intro', status: 'stale', origin: null, text: '', source_hash: 'a'.repeat(64), previous_text: 'Before', over_limit: false, max_length: 8000, editable: true }
  // Translated when the page opens, so opening it asks for nothing
  let written = true
  const view = () => ({ enabled: true, connected: true, locales: [{ locale: 'en',
    fields: [written ? { ...cell, status: 'ready', origin: 'ai', text: 'About the course' } : cell],
    available_actions: written ? ['edit'] : ['generate', 'edit'] }] })
  let stored: Record<string, unknown> = course
  const calls = await open({
    'GET /courses/c-1?role=teacher': () => stored,
    'PATCH /courses/c-1': (body: Record<string, unknown>) => {
      stored = { ...stored, ...body }
      if (body.intro !== undefined) written = false
      return stored
    },
    'GET /courses/c-1/translations': view,
    'POST /courses/c-1/translations/en': () => { written = true; return view() },
  })
  const asked = () => calls.filter(call => call.key === 'POST /courses/c-1/translations/en').length
  type(/教學目標/, '新的目標')
  await press('儲存')
  expect(asked()).toBe(0)
  fireEvent.change(document.getElementById('course-settings-intro') as HTMLElement, { target: { value: '新的介紹' } })
  await press('儲存')
  await waitFor(() => expect(asked()).toBe(1))
  // The card stays closed; its line and the text inside follow
  const card = screen.getByRole('button', { name: '多語版本' })
  await waitFor(() => expect(card).toHaveAccessibleDescription('1 種語言已翻譯'))
  expect(card).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(card)
  expect(screen.getByDisplayValue('About the course')).toBeVisible()
})
