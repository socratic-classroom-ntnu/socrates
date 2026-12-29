// 老師端「閱讀用」的名稱照介面語言顯示譯文；編輯欄位和送出的內容是原文；課程只顯示一個名稱，刪除活動和題目時另外寫出原文。
import { act, fireEvent, screen, within } from '@testing-library/react'
import { mockApi, renderAt, signedInTeacher } from '../../testing/pageHarness'
import { BankPage } from './bank/BankPage'
import { QuestionSidebar } from './bank/QuestionSidebar'
import { HomePage } from './home/HomePage'
import { ActivityEditorPage } from './teach/editor/ActivityEditorPage'
import { ActivityProjectorPage } from './teach/ProjectorPages'
import { TeacherCoursePage } from './teach/TeacherCoursePage'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  const api = jest.fn()
  type Options = { path?: Record<string, string>; body?: Record<string, unknown> }
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn(),
    typedApi: (path: string, method: string, options: Options = {}) =>
      api(path.replace(/\{(\w+)\}/g, (_: string, name: string) => options.path?.[name] ?? ''), method, options.body),
  }
})
jest.mock('qrcode', () => ({ toDataURL: jest.fn(async (value: string) => 'data:' + value) }))

const TRANSLATED = {
  id: 'trolley', title: '電車難題', scenario: '一輛失控的電車正駛向五名工人。\n第二行',
  translated_title: 'The trolley problem', translated_scenario: 'A runaway trolley is heading for five workers.\nLine two',
  translation_origin: 'ai', text_lang: 'en', original_lang: 'zh-Hant',
}
const PLAIN = {
  id: 'lie', title: '說謊救朋友', scenario: '你的朋友躲進了你家。',
  translated_title: null, translated_scenario: null, translation_origin: null, text_lang: null, original_lang: null,
}
const STORE = [{ id: 's-1', title: 'The trolley problem', body: TRANSLATED.translated_scenario, category: 'life', recommended: true }]
const COURSE = {
  role: 'teacher', id: 'c-1', name: '測試課', translated_name: 'Test course', teacher_name: '王老師', intro: '簡介', goals: '',
  code: '3CKTGE7Q', code_enabled: true, allow_guest: false, student_count: 10, activity_count: 2,
  available_actions: ['update', 'create_activity', 'delete'],
}
const card = (id: string, title: string, translated: string | null) => ({
  id, title, translated_title: translated, status: 'draft', locked: false, has_unpublished_changes: false,
  starts_at: null, ends_at: 4102444800, available_actions: ['update', 'publish', 'copy', 'delete'],
})

const click = (element: HTMLElement) => act(async () => { fireEvent.click(element) })
const button = (name: string | RegExp) => screen.findByRole('button', { name })

function open(url: string, path: string, page: React.ReactNode, routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': { ...signedInTeacher, locale: 'en' },
    'GET /solo/trials/records': [],
    'GET /teacher-bank/items': { items: [TRANSLATED, PLAIN] },
    'GET /solo/practice/bank': STORE,
    'GET /courses/c-1?role=teacher': COURSE,
    'GET /courses/c-1/activities?role=teacher': { role: 'teacher', items: [card('a-1', '活動一', 'Activity one'), card('a-2', '活動二', null)] },
    'GET /courses/c-1/translations': { enabled: false, connected: false, locales: [] },
    ...routes,
  })
  renderAt(url, path, page)
  return calls
}
const openBank = (routes = {}) => open('/teach/bank/mine', '/teach/bank/:tab', <BankPage />, routes)
const openCourse = (tab = '', routes = {}) => open('/teach/courses/c-1' + tab, '/teach/courses/:courseId/*', <TeacherCoursePage />, routes)
const rows = () => within(screen.getByRole('list', { name: 'My questions' })).getAllByRole('button').map(row => row.textContent)

describe('My questions', () => {
  test('the list and preview read in translation, marked as one, with the original a press away', async () => {
    openBank()
    const preview = await screen.findByRole('region', { name: 'The trolley problem' })
    expect(rows()).toEqual(['The trolley problemA runaway trolley is heading for five workers.', '說謊救朋友你的朋友躲進了你家。'])
    expect(within(preview).getByText('Machine translation')).toBeInTheDocument()
    expect(preview).not.toHaveTextContent('一輛失控')
    await click(within(preview).getByRole('button', { name: 'Show original' }))
    expect(preview).toHaveTextContent('一輛失控的電車正駛向五名工人。')
    // Another question starts from its own text, with nothing to switch when it has no translation.
    await click(screen.getByRole('button', { name: /說謊救朋友/ }))
    const other = screen.getByRole('region', { name: '說謊救朋友' })
    expect(other).toHaveTextContent('你的朋友躲進了你家。')
    expect(within(other).queryByText(/translation|original/i)).toBeNull()
  })

  test.each(['電車', '失控', 'TROLLEY', 'five workers'])('the search finds %s in the original or the translation', async word => {
    openBank()
    await screen.findByRole('region', { name: 'The trolley problem' })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: word } })
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatch(/^The trolley problem/)
  })

  test('editing shows and sends the original', async () => {
    const calls = openBank({ 'PATCH /teacher-bank/items/trolley': (body: object) => ({ ...TRANSLATED, ...body }) })
    await click(await button('More actions for “The trolley problem”'))
    await click(screen.getByRole('menuitem', { name: 'Edit' }))
    const dialog = screen.getByRole('dialog')
    const [title, scenario] = within(dialog).getAllByRole('textbox')
    expect(title).toHaveValue(TRANSLATED.title)
    expect(scenario).toHaveValue(TRANSLATED.scenario)
    fireEvent.change(title, { target: { value: '電車難題二' } })
    await click(within(dialog).getByRole('button', { name: /save/i }))
    expect(calls.find(call => call.key.startsWith('PATCH'))?.body).toEqual({ title: '電車難題二', scenario: TRANSLATED.scenario })
  })

  test('the delete dialog also names the original', async () => {
    openBank()
    await click(await button('More actions for “The trolley problem”'))
    await click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Original: 電車難題')
  })

  test('using one fills in the language on screen; the same store question is not listed again', async () => {
    const onApply = jest.fn()
    open('/x', '/x', <QuestionSidebar courseId="c-1" current={{ title: '', scenario: '' }} blocked={false} onApply={onApply} />)
    expect(await screen.findAllByRole('heading', { name: 'The trolley problem' })).toHaveLength(1)
    await click(screen.getAllByRole('button', { name: 'Use this question' })[0])
    expect(onApply).toHaveBeenCalledWith({ title: TRANSLATED.translated_title, scenario: TRANSLATED.translated_scenario }, 'bank')
  })

  test('once its translation is in the form, the card and the picker say so', async () => {
    const current = { title: TRANSLATED.translated_title, scenario: TRANSLATED.translated_scenario }
    open('/x', '/x', <QuestionSidebar courseId="c-1" current={current} blocked={false} onApply={jest.fn()} />)
    const [mine] = await screen.findAllByRole('listitem')
    expect(mine.querySelector('button[disabled]')).not.toBeNull()
  })
})

describe('courses and activities', () => {
  test('the home card shows the translated name', async () => {
    const teaching = { ...COURSE, open_activity_count: 0, last_activity_created_at: null }
    open('/', '/', <HomePage />, { 'GET /courses': { teaching: [teaching, { ...teaching, id: 'c-2', name: '沒有譯文的課', translated_name: null }], learning: [] } })
    expect(await screen.findByRole('link', { name: 'Test course' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '沒有譯文的課' })).toBeInTheDocument()
  })

  test('the course page: breadcrumb, heading and cards, the original where there is no translation', async () => {
    openCourse()
    expect(await screen.findByRole('heading', { level: 1, name: 'Test course' })).toBeInTheDocument()
    expect(screen.getByText('Test course', { selector: '[aria-current=page]' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Activity one' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '活動二' })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('測試課')
    expect(document.body).not.toHaveTextContent('活動一')
    expect(document.body).toHaveTextContent('王老師')
  })

  test('deleting an activity names the original too', async () => {
    openCourse()
    await click(await button(/more actions.*Activity one/i))
    await click(screen.getByRole('menuitem', { name: 'Delete activity' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Activity one')
    expect(screen.getByRole('dialog')).toHaveTextContent('Original: 活動一')
  })

  test('a copy says which activity it is of in the language on screen', async () => {
    openCourse('', { 'POST /activities/a-1/copy': { id: 'a-3' } })
    await click(await button(/more actions.*Activity one/i))
    await click(screen.getByRole('menuitem', { name: /copy|duplicate/i }))
    expect(JSON.parse(screen.getByTestId('where').dataset.state ?? '{}')).toEqual({ copiedFrom: 'Activity one' })
  })

  test('the editor deletes and copies by the translated name, and edits the original', async () => {
    const view = {
      id: 'a-1', course_id: 'c-1', status: 'draft', mode: 'solo', locked: false, has_unpublished_changes: false, draft_version: '1',
      starts_at: null, ends_at: 4102444800, published_at: null, expansion: null,
      draft: { title: '活動一', scenario: '情境', goals: '', starts_at: null, ends_at: 4102444800 },
      translated_title: 'Activity one', available_actions: ['update', 'publish', 'copy', 'delete'],
    }
    open('/teach/activities/a-1/edit', '/teach/activities/:activityId/edit', <ActivityEditorPage />, {
      'GET /activities/a-1': view, 'GET /activities/a-1/materials': { items: [] },
      'GET /activities/a-1/translations': { enabled: false, connected: false, locales: [] },
    })
    expect(await screen.findByDisplayValue('活動一')).toBeInTheDocument()
    await click(await button('Delete activity'))
    expect(screen.getByRole('dialog')).toHaveTextContent('Activity one')
  })

  test('course settings edit the original; saving another field never sends the translated name', async () => {
    const calls = openCourse('/settings', { 'PATCH /courses/c-1': (body: object) => ({ ...COURSE, ...body }) })
    await screen.findByRole('heading', { level: 1, name: 'Test course' })
    const name = document.querySelector('#course-settings-name')
    expect(name).toHaveValue('測試課')
    fireEvent.change(document.querySelector('#course-settings-goals')!, { target: { value: '新目標' } })
    await click(await button('Save'))
    expect(calls.find(call => call.key === 'PATCH /courses/c-1')?.body).toEqual({ goals: '新目標' })
    expect(name).toHaveValue('測試課')
    await click(await button(/delete course/i))
    expect(screen.getByRole('dialog')).toHaveTextContent('Test course')
    expect(screen.getByRole('dialog')).not.toHaveTextContent('測試課')
  })

  test('the projector shows both names in translation', async () => {
    open('/p/a-1', '/p/:activityId', <ActivityProjectorPage />, {
      'GET /activities/a-1': { id: 'a-1', course_id: 'c-1', status: 'open', draft: { title: '活動一', scenario: '' }, translated_title: 'Activity one', available_actions: [] },
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'Activity one' })).toBeInTheDocument()
    expect(screen.getByText('Test course')).toBeInTheDocument()
  })
})
