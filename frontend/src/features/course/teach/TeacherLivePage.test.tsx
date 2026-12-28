import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { components } from '../../../contract/classroomTypes'
import { ApiError, api } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
import { mockApi, renderAt, signedIn } from '../../../testing/pageHarness'
import { TeacherLivePage } from './TeacherLivePage'
import { PROJECTOR_WINDOW_NAME } from './projectorNavigation'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

type Progress = components['schemas']['SoloActivityProgressView']
type Activity = components['schemas']['ActivityTeacherView']

const generatedAt = 1_800_000_000
const progress: Progress = {
  activity_id: 'a-1', title: '科技與選擇', course_id: 'c-1', course_name: '科技倫理',
  status: 'open', ends_at: generatedAt + 3600, generated_at: generatedAt,
  summary: { enrolled: 4, started: 3, done: 1, attention: 1 },
  students: [
    { metrics: null, marks: ['danger_tendency'], mark_message_ids: ['m-1'], enrollment_id: 'e-1', display_name: '小安', kind: 'registered', guest_number: null, final_status: null, overall: 'in_progress', cells: [{ status: 'confirmed', turns: 4 }, { status: 'in_dialogue', turns: 3 }], review_status: 'not_started', last_activity_at: generatedAt - 120, attention: true },
    { metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-2', display_name: '小博', kind: 'registered', guest_number: null, final_status: null, overall: 'done', cells: [{ status: 'confirmed', turns: 3 }, { status: 'confirmed', turns: 5 }], review_status: 'in_progress', last_activity_at: generatedAt - 20, attention: false },
    { metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-3', display_name: '小慈', kind: 'registered', guest_number: null, final_status: null, overall: 'not_started', cells: [], review_status: 'not_started', last_activity_at: null, attention: false },
    { metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-4', display_name: '小德', kind: 'registered', guest_number: null, final_status: null, overall: 'in_progress', cells: [{ status: 'confirming', turns: 2 }], review_status: 'not_started', last_activity_at: generatedAt - 30, attention: false },
  ],
}

function activity(actions: Activity['available_actions'] = ['end_now']): Activity {
  return {
    id: 'a-1', course_id: 'c-1', draft_version: 'v1', status: 'open', locked: true, has_unpublished_changes: false,
    revision: 1, draft: { title: progress.title, scenario: '一輛失控的電車正駛向五名工人。', ends_at: progress.ends_at! },
    expansion: null, starts_at: generatedAt - 3600, ends_at: progress.ends_at, available_actions: actions,
  }
}

function open(options: { actions?: Activity['available_actions']; locale?: 'zh-Hant' | 'en' | 'es'; view?: Progress } = {}) {
  const calls = mockApi({
    'GET /auth/me': { ...signedIn, locale: options.locale ?? 'zh-Hant' },
    'GET /solo/activities/a-1/progress': options.view ?? progress,
    'GET /activities/a-1': () => { activityAnswered = true; return activity(options.actions) },
    'POST /activities/a-1/end_now': {},
  })
  renderAt('/teach/activities/a-1', '/teach/activities/:activityId', <TeacherLivePage />)
  return calls
}

let activityAnswered = false

// 「提早結束」只看 header 自己另外拿的 GET /activities/a-1，那支請求在頁面出現之後才發出，
// 所以要等它回來再斷言按鈕；CI 比較慢時，直接斷言會在回應前就看畫面。
async function activityLoaded() {
  await waitFor(() => expect(activityAnswered).toBe(true))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
}

beforeEach(() => {
  jest.mocked(api).mockReset()
  jest.spyOn(window, 'open').mockImplementation(() => null)
  activityAnswered = false
})

afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
  applyLocale('zh-Hant')
})

test('an ended activity says when it ended, as its card does, and no longer promises live updates', async () => {
  open({ view: { ...progress, status: 'ended' } })
  const page = await screen.findByTestId('teacher-live-page')
  expect(within(page).getByText(/^\d+\/\d+（.）\s*結束$/)).toBeInTheDocument()
  expect(within(page).queryByText(/開放到|即時更新/)).toBeNull()
})

test('renders the live header, the class status bar, progress table and timestamps', async () => {
  open()
  const page = await screen.findByTestId('teacher-live-page')

  expect(within(page).getByRole('link', { name: '課程' })).toHaveAttribute('href', '/teach/courses/c-1')
  expect(within(page).getByText('科技倫理')).toBeInTheDocument()
  expect(within(page).getByRole('heading', { name: '科技與選擇' })).toBeInTheDocument()
  expect(within(page).getByText('進行中', { selector: '.pill' })).toBeInTheDocument()
  expect(within(page).getByText(/開放到.*即時更新/)).toBeInTheDocument()
  const projectorButton = within(page).getByRole('button', { name: '投影活動 QR' })
  fireEvent.click(projectorButton)
  const inviteDialog = screen.getByRole('dialog', { name: '邀請學生參加「科技與選擇」' })
  expect(within(inviteDialog).getByRole('link', { name: '投影到大螢幕' })).toHaveAttribute('target', PROJECTOR_WINDOW_NAME)
  expect(window.open).not.toHaveBeenCalled()
  fireEvent.click(within(inviteDialog).getByRole('link', { name: '投影到大螢幕' }))
  expect(window.open).toHaveBeenCalledWith('/teach/activities/a-1/projector', PROJECTOR_WINDOW_NAME)
  expect(screen.getByTestId('where')).toHaveTextContent('/teach/activities/a-1')
  expect(screen.getByRole('dialog', { name: '邀請學生參加「科技與選擇」' })).toBeInTheDocument()
  expect(within(page).getByRole('link', { name: '統計分析' })).toHaveAttribute('href', '/teach/activities/a-1/analysis')

  expect(within(page).getByRole('heading', { name: '全班 4 人的狀態' })).toBeInTheDocument()
  expect(within(page).getByText('3 ／ 4 人已開始')).toBeInTheDocument()
  expect(within(page).getByText('需要留意 1 人')).toBeInTheDocument()

  const table = within(page).getByRole('table')
  for (const heading of ['學生', '情境 1', '情境 2', '回顧與反思', '需要留意', '最後動作', '檢視']) {
    expect(within(table).getByRole('columnheader', { name: heading })).toBeInTheDocument()
  }
  expect(within(table).getAllByText('已確認').length).toBeGreaterThan(0)
  expect(within(table).getByText('對話中 · 4 輪')).toBeInTheDocument()
  expect(within(table).getByText('確認觀點中')).toBeInTheDocument()
  expect(within(table).getAllByText('未開始').length).toBeGreaterThan(0)
  expect(within(table).getAllByText('剛剛')).toHaveLength(2)
  expect(within(table).getByText('2 分鐘前')).toBeInTheDocument()
  // 到了回顧只代表回顧開始了，回顧與反思欄跟著 review_status，不因 overall=done 就寫已完成
  expect(within(within(table).getByRole('row', { name: /小博/ })).getByText('進行中')).toBeInTheDocument()
  // 需要留意只看 AI 標記：寫出標記種類，不寫閒置多久、也不寫幾句
  expect(within(within(table).getByRole('row', { name: /小安/ })).getByText('危險傾向')).toBeInTheDocument()
  expect(page).not.toHaveTextContent(/沒有動作|5 分鐘|\d 句/)
})

test.each([
  ['zh-Hant' as const, '寫第一個回答中'],
  ['en' as const, 'Writing the first answer'],
  ['es' as const, 'Escribiendo la primera respuesta'],
])('%s: a student still on the first answer is not shown as in dialogue', async (locale, label) => {
  const answering = { ...progress.students[0], cells: [{ status: 'confirmed', turns: null }, { status: 'answering', turns: null }] } as Progress['students'][number]
  open({ locale, view: { ...progress, students: [answering] } })
  const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
  expect(within(table).getByText(label)).toHaveClass('live-cell--answering')
  expect(within(table).queryByText(/0 (輪|turns?|turnos?)/)).toBeNull()
})

test.each([
  ['zh-Hant' as const, '對話中 · 1 輪', '對話中'],
  ['en' as const, 'In dialogue · 1 turn', 'In dialogue'],
])('%s: after the first answer (turn 0) it says 1 turn; without a number it shows none', async (locale, one, none) => {
  const cell = (id: string, turns: number | null) => ({ ...progress.students[0], enrollment_id: id, display_name: id, cells: [{ status: 'in_dialogue', turns }] }) as Progress['students'][number]
  open({ locale, view: { ...progress, students: [cell('first', 0), cell('unknown', null)] } })
  const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
  expect(within(within(table).getByRole('row', { name: /first/ })).getByText(one)).toBeInTheDocument()
  expect(within(within(table).getByRole('row', { name: /unknown/ })).getByText(none)).toBeInTheDocument()
})

test('a completed review says so, and whether its final summary was confirmed', async () => {
  const finished = (name: string, final_status: 'confirmed' | 'unconfirmed') => ({
    ...progress.students[1], enrollment_id: name, display_name: name, review_status: 'completed', final_status,
  }) as Progress['students'][number]
  open({ view: { ...progress, students: [finished('小真', 'confirmed'), finished('小疑', 'unconfirmed')] } })
  const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
  expect(within(within(table).getByRole('row', { name: /小真/ })).getByText('已完成')).toBeInTheDocument()
  expect(within(within(table).getByRole('row', { name: /小疑/ })).getByText('已完成・未確認')).toBeInTheDocument()
})

test('a capped scenario shows as not settled, not as answering or confirmed', async () => {
  open({
    view: {
      ...progress,
      students: [{
        metrics: null, marks: [], mark_message_ids: [], enrollment_id: 'e-5', display_name: '小恩', kind: 'registered', guest_number: null, final_status: null, overall: 'in_progress',
        cells: [{ status: 'capped', turns: 10 }, { status: 'in_dialogue', turns: 1 }],
        review_status: 'not_started', last_activity_at: generatedAt - 30, attention: false,
      }],
    },
  })
  const table = await screen.findByRole('table')

  const row = within(table).getByRole('row', { name: /小恩/ })
  expect(within(row).getByText('尚未釐清')).toBeInTheDocument()
  expect(within(row).queryByText('寫第一個回答中')).toBeNull()
  expect(within(row).queryByText('已確認')).toBeNull()
})

test('the table has one column per scenario the furthest student reached, and at least one', async () => {
  open({ view: { ...progress, students: [progress.students[2]] } })
  const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
  expect(within(table).getByRole('columnheader', { name: '情境 1' })).toBeInTheDocument()
  expect(within(table).queryByRole('columnheader', { name: '情境 2' })).toBeNull()
  expect(within(table).getByText('未開始', { selector: '.live-cell--not_started' })).toBeInTheDocument()

  const three = { ...progress.students[0], cells: [{ status: 'confirmed', turns: 1 }, { status: 'confirmed', turns: 2 }, { status: 'in_dialogue', turns: 1 }] } as Progress['students'][number]
  open({ view: { ...progress, students: [three] } })
  expect(await screen.findByRole('columnheader', { name: '情境 3' })).toBeInTheDocument()
})

describe('the class status bar', () => {
  const names = (page: HTMLElement) => within(page).getAllByRole('rowheader').map(cell => cell.textContent)
  const bar = async () => within(within(await screen.findByTestId('teacher-live-page')).getByRole('group', { name: '依狀態篩選學生，寬度代表人數佔比' }))

  test('each segment is as wide as its number of students and shows only them; again shows everyone', async () => {
    open()
    const page = await screen.findByTestId('teacher-live-page')
    const segment = (await bar()).getByRole('button', { name: '對話中 2 人 · 50%，點一下只看這群' })
    expect(segment.parentElement).toHaveStyle({ flexGrow: 2 })
    expect(within(page).getByText('顯示 4 ／ 4 人')).toBeInTheDocument()
    fireEvent.click(segment)
    expect(segment).toHaveAttribute('aria-pressed', 'true')
    expect(names(page)).toEqual(['小安', '小德'])
    expect(within(page).getByText('顯示 2 ／ 4 人')).toBeInTheDocument()
    fireEvent.click(segment)
    expect(names(page)).toHaveLength(4)
  })

  test('the flagged students are named and filter the table; showing all clears it', async () => {
    open()
    const page = await screen.findByTestId('teacher-live-page')
    fireEvent.click(within(page).getByRole('button', { name: '小安 · 危險傾向' }))
    expect(names(page)).toEqual(['小安'])
    expect((await bar()).getByRole('button', { name: '1 需要留意' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(within(page).getByRole('button', { name: /目前只看：需要留意/ }))
    expect(names(page)).toHaveLength(4)
  })

  test('an empty state has no segment, and nobody flagged leaves no flagged row', async () => {
    open({ view: { ...progress, students: [progress.students[2]] } })
    const page = await screen.findByTestId('teacher-live-page')
    expect((await bar()).getAllByRole('button')).toHaveLength(1)
    expect(page.querySelector('.live-share__flagged')).toBeNull()
  })
})

test('reloads progress every ten seconds', async () => {
  jest.useFakeTimers()
  const calls = open()
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(calls.filter(call => call.key === 'GET /solo/activities/a-1/progress')).toHaveLength(1)

  await act(async () => { jest.advanceTimersByTime(10_000); await Promise.resolve() })
  expect(calls.filter(call => call.key === 'GET /solo/activities/a-1/progress')).toHaveLength(2)
})

test.each([
  [['end_now'] as Activity['available_actions'], true],
  [[], false],
])('shows end early only when available_actions allows it: %p', async (actions, visible) => {
  open({ actions })
  const page = await screen.findByTestId('teacher-live-page')
  await activityLoaded()
  expect(within(page).queryByRole('button', { name: '提早結束' }) !== null).toBe(visible)
})

test('confirms before ending and posts the state-machine action', async () => {
  const calls = open()
  const page = await screen.findByTestId('teacher-live-page')
  await activityLoaded()
  fireEvent.click(within(page).getByRole('button', { name: '提早結束' }))
  const dialog = screen.getByRole('dialog', { name: '提早結束活動' })
  expect(dialog).toHaveTextContent('結束後學生不能再開始。如果放了「給學生看的資料」，裡面的 PDF 和連結會永久刪除，無法復原。結束後，這個活動不能再打開。')
  expect(calls.some(call => call.key === 'POST /activities/a-1/end_now')).toBe(false)
  fireEvent.click(within(dialog).getByRole('button', { name: '確認結束' }))
  await waitFor(() => expect(calls.some(call => call.key === 'POST /activities/a-1/end_now')).toBe(true))
})

test.each([
  ['en' as const, { ...progress, title: 'Technology and Choice', course_name: 'Technology Ethics', students: progress.students.map((student, index) => ({ ...student, display_name: ['Ana', 'Ben', 'Cora', 'Dan'][index] })) }],
  ['es' as const, { ...progress, title: 'Tecnología y elección', course_name: 'Ética tecnológica', students: progress.students.map((student, index) => ({ ...student, display_name: ['Ana', 'Beto', 'Cora', 'Dani'][index] })) }],
])('%s live page contains no Chinese interface text', async (locale, view) => {
  open({ locale, view })
  const page = await screen.findByTestId('teacher-live-page')
  expect(page.textContent).not.toMatch(/[\u3400-\u9fff]/)
})

test('guest rows carry a guest tag and expired guests show an anonymous number', async () => {
  const [first, second, third] = progress.students
  open({ view: { ...progress, students: [
    first,
    { ...second, display_name: '阿明', kind: 'guest', guest_number: 1 },
    { ...third, display_name: '', kind: 'expired_guest', guest_number: 2 },
  ] } })
  const page = await screen.findByTestId('teacher-live-page')
  const registered = within(page).getByRole('rowheader', { name: '小安' })
  expect(within(registered).queryByText('訪客')).toBeNull()
  const guest = within(page).getByText('阿明').closest('th')!
  expect(within(guest).getByText('訪客')).toBeInTheDocument()
  const expired = within(page).getByText('過期訪客 2').closest('th')!
  expect(within(expired).getByText('訪客')).toBeInTheDocument()
})

describe('the 檢視 column', () => {
  test('every student who has started has an eye that opens their conversation', async () => {
    open()
    const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
    for (const [id, name] of [['e-1', '小安'], ['e-2', '小博'], ['e-4', '小德']]) {
      const link = within(within(table).getByRole('row', { name: new RegExp(name) })).getByRole('link', { name: `查看 ${name} 的對話` })
      expect(link).toHaveAttribute('href', `/teach/activities/a-1/students/${id}`)
      expect(link).toHaveAttribute('data-tip', '查看對話')
      expect(link.querySelector('svg')).not.toBeNull()
    }
  })

  test('only the eye is the link, not the row', async () => {
    open()
    const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
    const row = within(table).getByRole('row', { name: /小安/ })
    expect(within(row).getAllByRole('link')).toHaveLength(1)
    expect(row.closest('a')).toBeNull()
  })

  test('a student who has not started has a struck-through eye that cannot be followed', async () => {
    open()
    const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
    const row = within(table).getByRole('row', { name: /小慈/ })
    expect(within(row).queryByRole('link')).toBeNull()
    const off = within(row).getByLabelText('無法查看對話')
    expect(off).toHaveAttribute('data-tip', '無法查看對話')
    expect(off).toHaveClass('live-view--off')
    expect(off.querySelector('svg')).not.toBeNull()
  })

  test('the link names a guest as the page does, and an expired guest by number', async () => {
    const [first, second] = progress.students
    open({ view: { ...progress, students: [
      { ...first, display_name: '阿明', kind: 'guest', guest_number: null },
      { ...second, display_name: '', kind: 'expired_guest', guest_number: 2 },
    ] } })
    const page = await screen.findByTestId('teacher-live-page')
    expect(within(page).getByRole('link', { name: '查看 阿明 的對話' })).toBeInTheDocument()
    expect(within(page).getByRole('link', { name: '查看 過期訪客 2 的對話' })).toBeInTheDocument()
  })

  test('the empty table spans the new column too', async () => {
    open({ view: { ...progress, students: [] } })
    const table = within(await screen.findByTestId('teacher-live-page')).getByRole('table')
    const empty = within(table).getByText('目前沒有學生')
    expect(empty).toHaveAttribute('colspan', String(within(table).getAllByRole('columnheader').length))
    expect(within(table).getAllByRole('columnheader')).toHaveLength(6)
  })

  test.each([
    ['en' as const, 'View', 'View Ana’s conversation'],
    ['es' as const, 'Ver', 'Ver la conversación de Ana'],
  ])('%s: the column and the link are in that language', async (locale, heading, label) => {
    open({ locale, view: { ...progress, students: [{ ...progress.students[0], display_name: 'Ana' }] } })
    const page = await screen.findByTestId('teacher-live-page')
    expect(within(page).getByRole('columnheader', { name: heading })).toBeInTheDocument()
    expect(within(page).getByRole('link', { name: label })).toBeInTheDocument()
  })
})

describe('an activity that is gone', () => {
  const at = () => renderAt('/teach/activities/a-1', '/teach/activities/:activityId', <TeacherLivePage />)

  test('says so with the way home, not to try again', async () => {
    mockApi({ 'GET /solo/activities/a-1/progress': () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') } })
    at()
    expect(await screen.findByRole('heading', { name: '找不到這個活動，可能已經被刪除。' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '回到首頁' })).toHaveAttribute('href', '/')
    expect(screen.queryByText(/再試/)).toBeNull()
  })

  test('deleted while the page is open: the old numbers go away at the next reading', async () => {
    jest.useFakeTimers()
    let gone = false
    mockApi({
      'GET /solo/activities/a-1/progress': () => { if (gone) throw new ApiError(404, 'ACTIVITY_NOT_FOUND'); return progress },
      'GET /activities/a-1': activity(),
    })
    at()
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    expect(screen.getByTestId('teacher-live-page')).toBeInTheDocument()
    gone = true
    await act(async () => { jest.advanceTimersByTime(10_000); await Promise.resolve() })
    expect(screen.queryByTestId('teacher-live-page')).toBeNull()
    expect(screen.getByRole('heading', { name: '找不到這個活動，可能已經被刪除。' })).toBeInTheDocument()
    jest.useRealTimers()
  })

  test('a server error still says to try again', async () => {
    mockApi({ 'GET /solo/activities/a-1/progress': () => { throw new ApiError(500, 'BOOM') } })
    at()
    expect(await screen.findByRole('alert')).toHaveTextContent('伺服器暫時無法處理，請稍後再試。')
  })
})

test('when the time runs out on an open page, 提早結束 goes away with the status', async () => {
  const ends_at = Date.now() / 1000 + 0.3
  const over = () => Date.now() / 1000 > ends_at
  mockApi({
    'GET /auth/me': signedIn,
    'GET /solo/activities/a-1/progress': () => ({ ...progress, ends_at, status: over() ? 'ended' : 'open' }),
    'GET /activities/a-1': () => ({ ...activity(over() ? [] : ['end_now']), ends_at }),
  })
  renderAt('/teach/activities/a-1', '/teach/activities/:activityId', <TeacherLivePage />)
  expect(await screen.findByRole('button', { name: '提早結束' })).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('button', { name: '提早結束' })).toBeNull(), { timeout: 3500 })
  expect(screen.getByText('已結束', { selector: '.pill' })).toBeInTheDocument()
})
