import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { components } from '../../../contract/classroomTypes'
import { ApiError, api } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
import { LanguageSwitcher, languageServer, switchLanguage } from '../../../testing/languageSwitch'
import { mockApi, renderAt, signedInTeacher } from '../../../testing/pageHarness'
import { TeacherAnalysisPage } from './TeacherAnalysisPage'
import { attempt, completed, message, scenario, summary, T0, transcript } from './transcript/transcriptFixtures'
import type { Attempt } from './transcript/transcriptModel'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

type S = components['schemas']
type Student = S['SoloStudentProgressView']
type Source = S['DecisionSourceView']

const SAID = '這樣死的人比較少，能救五個人。'
const source = (message_id: string, quote: string, method: Source['method'] = 'tutor'): Source => ({ message_id, quote, start: 0, end: quote.length, method })
const metric = (numerator: number, denominator: number, message_ids: string[] = []): S['SoloMetricView'] =>
  ({ value: denominator ? numerator / denominator * 100 : null, numerator, denominator, unavailable_reason: denominator ? null : 'no_opportunity', message_ids })
const metrics: S['SoloMetricsView'] = {
  engagement: metric(1, 2, ['a1']), distraction: metric(0, 2), depth: metric(4, 6, ['a1']), initiative: metric(0, 2), reflection: metric(0, 0),
  elaboration: metric(1, 2, ['a1']), low_effort: metric(1, 2, ['b1']), position_shifts: 1, judged_messages: 2, evidence: [],
}

const student = (index: number, extra: Partial<Student> = {}): Student => ({
  enrollment_id: `e-${index}`, display_name: `學生${index}`, kind: 'registered', guest_number: null, overall: 'in_progress',
  cells: [{ status: 'confirmed', turns: null }], review_status: 'not_started', final_status: null, last_activity_at: T0, attention: false,
  metrics: null, marks: [], mark_message_ids: [], ...extra,
})
const students: Student[] = [
  student(1, { overall: 'done', review_status: 'completed', final_status: 'confirmed', metrics }),
  student(2, { attention: true, marks: ['danger_tendency'], mark_message_ids: ['a1'] }),
  student(3),
  student(4, { cells: [{ status: 'confirming', turns: null }] }),
  student(5, { cells: [{ status: 'capped', turns: null }] }),
  student(6, { cells: [{ status: 'in_dialogue', turns: 2 }] }),
  student(7, { cells: [], overall: 'not_started', last_activity_at: null }),
  student(8, { display_name: '', kind: 'expired_guest', guest_number: 2 }),
]
const progress: S['SoloActivityProgressView'] = {
  activity_id: 'a-1', title: '科技與選擇', course_id: 'c-1', course_name: '科技倫理', original_title: null, original_course_name: null, status: 'open', ends_at: T0 + 3600, generated_at: T0,
  summary: { enrolled: 8, started: 7, done: 1, attention: 1 }, students,
}

const placed = (stance_id: string | null, stance_label: string | null, ids: string[], message_id = 'a1'): S['FactorScenarioView'] => ({
  scenario_index: 0, current_position: '', stance_id, stance_label, evidence_status: ids.length ? 'classified' : 'unclassified',
  factors: ids.map(factor_id => ({ factor_id, factor_label: null, sources: [source(message_id, factor_id === 'lives' ? SAID : '每個人的命都一樣重')] })),
})
const factors: S['DecisionFactorsView'] = {
  activity_id: 'a-1', revision_id: 'r-1', taxonomy_source: 'catalog', taxonomy_version: '2', factors: [],
  stance_space: [['s1', '拉桿'], ['s2', '不拉'], ['s3', '看情況']].map(([stance_id, stance_label]) => ({ stance_id, stance_label })),
  stances: [
    { stance_id: 's1', stance_label: '拉桿', student_count: 2, classified_count: 1, factors: [{ factor_id: 'lives', factor_label: null, student_count: 1 }, { factor_id: 'fairness', factor_label: null, student_count: 1 }] },
    { stance_id: 's2', stance_label: '不拉', student_count: 1, classified_count: 1, factors: [{ factor_id: 'lives', factor_label: null, student_count: 1 }] },
    { stance_id: null, stance_label: null, student_count: 1, classified_count: 0, factors: [] },
  ],
  students: [
    { enrollment_id: 'e-1', display_name: '學生1', scenarios: [
      placed('s1', '拉桿', ['lives', 'fairness']),
      { ...placed(null, null, []), scenario_index: 1, evidence_status: 'classified', factors: [{ factor_id: 'lives', factor_label: null, sources: [source('b1', '我不會推', 'rule')] }] },
    ] },
    { enrollment_id: 'e-2', display_name: '學生2', scenarios: [placed('s1', '拉桿', [])] },
    { enrollment_id: 'e-3', display_name: '學生3', scenarios: [placed(null, null, [])] },
    { enrollment_id: 'e-8', display_name: '', scenarios: [placed('s2', '不拉', ['lives'])] },
  ],
}

const STANCES = [['s1', '拉桿'], ['s2', '不拉'], ['s3', '看情況']].map(([id, label]) => ({ id, label, description: label }))
const activity = (stances: typeof STANCES | null = STANCES, actions: S['ActivityTeacherView']['available_actions'] = ['end_now']): S['ActivityTeacherView'] => ({
  id: 'a-1', course_id: 'c-1', draft_version: 'v1', status: 'open', locked: true, has_unpublished_changes: false, revision: 1,
  draft: { title: progress.title, scenario: '一輛失控的電車正駛向五名工人。', ends_at: T0 + 3600 },
  expansion: stances && { stances, tutor_goal: '分辨', probe_hints: ['為什麼？'], reasons: [] }, starts_at: T0 - 60, ends_at: T0 + 3600, available_actions: actions,
})

const talked = (): Attempt => ({
  ...completed(),
  scenarios: [
    scenario(0, { status: 'goal_met', first_message_id: 'a1', confirmed_summary: summary({ current_position: '拉桿', sources: [source('a1', SAID)] }) }),
    scenario(1, { status: 'goal_met', first_message_id: 'b1', confirmed_summary: summary({ current_position: '不推陌生人', relevant_conditions: ['他自願'] }), change: { condition: '救人的方式', before: '拉桿', after: '親手推人' } }),
  ],
  messages: [message('a1', 'student', `${SAID}我會拉。`, T0), message('b1', 'student', '我不會推。', T0 + 100, { scenario_index: 1 })],
})

const viewpoints = (count = 6): S['SoloActivityAnalysisView'] => ({
  activity_id: 'a-1', title: progress.title, course_id: 'c-1', course_name: '科技倫理', status: 'open', ends_at: T0 + 3600, generated_at: T0, revision_id: 'r-1',
  summary: { enrolled: 8, started: 7, done: 1, in_progress: 6 },
  students: students.slice(0, count + 1).map((item, index) => ({
    enrollment_id: item.enrollment_id, display_name: item.display_name, kind: item.kind, guest_number: item.guest_number, final_status: null,
    marks: [], mark_message_ids: [], final_summary: null, confirmed_scenarios: index === count ? 0 : index === 0 ? 2 : 1,
    current_position: `想法${index + 1}`, reason_summary: index === 1 ? '' : `理由${index + 1}`, relevant_conditions: index === 0 ? ['不波及別人', '沒有別的辦法'] : [],
  })),
})
type Options = { url?: string; locale?: 'zh-Hant' | 'zh-Hans' | 'en' | 'es'; stances?: typeof STANCES | null; attempt?: Attempt; routes?: Record<string, unknown> }
function open({ url = '', locale = 'zh-Hant', stances = STANCES, attempt: given = talked(), routes = {} }: Options = {}) {
  const calls = mockApi({
    'GET /auth/me': { ...signedInTeacher, locale },
    'GET /solo/activities/a-1/progress': progress,
    'GET /solo/activities/a-1/decision-factors': stances ? factors : { ...factors, stance_space: [] },
    'GET /solo/activities/a-1/analysis': viewpoints(),
    'GET /activities/a-1': activity(stances),
    ...Object.fromEntries(students.map(item => [`GET /solo/activities/a-1/students/${item.enrollment_id}/attempt?scope=analysis`, transcript({ attempt: given })])),
    ...routes,
  })
  renderAt(`/teach/activities/a-1/analysis${url}`, '/teach/activities/:activityId/analysis', <TeacherAnalysisPage />)
  return calls
}
const page = () => screen.findByTestId('teacher-analysis-page')
const side = () => screen.getByRole('complementary', { name: '論點細節' })

beforeEach(() => jest.mocked(api).mockReset())
afterEach(() => { jest.useRealTimers(); void applyLocale('zh-Hant') })

describe('the page', () => {
  test('shares the header and tabs with the live page and has no other analysis page to go to', async () => {
    open()
    const view = await page()
    expect(within(view).getByRole('heading', { level: 1, name: '科技與選擇' })).toBeInTheDocument()
    expect(within(view).getByRole('link', { name: '統計分析' })).toHaveAttribute('aria-current', 'page')
    expect(within(view).getByRole('link', { name: '即時狀況' })).toHaveAttribute('href', '/teach/activities/a-1')
    expect(within(view).queryByText(/開發中|示意資料/)).toBeNull()
    expect(within(view).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['全班', '個別學生'])
  })

  test('end early follows available_actions', async () => {
    open({ routes: { 'GET /activities/a-1': activity(STANCES, []) } })
    expect(within(await page()).queryByRole('button', { name: '提早結束' })).toBeNull()
  })

  test('says so when the statistics cannot be read', async () => {
    open({ routes: { 'GET /solo/activities/a-1/decision-factors': () => { throw new ApiError(403, 'ACTIVITY_NOT_FOUND') } } })
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByTestId('teacher-analysis-page')).toBeNull()
  })

  test('a deleted activity says so with the way home, not to try again', async () => {
    open({ routes: { 'GET /solo/activities/a-1/decision-factors': () => { throw new ApiError(404, 'ACTIVITY_NOT_FOUND') } } })
    expect(await screen.findByRole('heading', { name: '找不到這個活動，可能已經被刪除。' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '回到首頁' })).toHaveAttribute('href', '/')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('reads the numbers again every ten seconds and keeps what was picked', async () => {
    jest.useFakeTimers()
    const calls = open()
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: /^減少總傷亡，2 人提到/ }))
    await act(async () => { jest.advanceTimersByTime(10_000); await Promise.resolve() })
    expect(calls.filter(call => call.key === 'GET /solo/activities/a-1/decision-factors')).toHaveLength(2)
    expect(within(side()).getByRole('heading', { name: '減少總傷亡' })).toBeInTheDocument()
  })

  test.each(['en', 'es'] as const)('%s: no Chinese interface text in either view', async locale => {
    const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value).replace(/[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]+/g, 'x'))
    const url = 'GET /solo/activities/a-1'
    open({ locale, url: '?view=students&student=e-1&tab=engagement', routes: {
      [`${url}/progress`]: plain(progress), [`${url}/decision-factors`]: plain(factors), 'GET /activities/a-1': plain(activity()),
      [`${url}/students/e-1/attempt?scope=analysis`]: plain(transcript({ attempt: talked() })),
    } })
    const view = await page()
    for (let i = 0; i < 5; i++) {
      await waitFor(() => expect(view.querySelector('[role=tabpanel] [aria-busy]')).toBeNull())
      fireEvent.click(within(view).getAllByRole('tab')[2 + i])
      expect(view.textContent).not.toMatch(/[\u3400-\u9fff]/)
      expect(view.textContent).not.toMatch(/analysis\.|live\./)
    }
    fireEvent.click(within(view).getAllByRole('tab')[0])
    expect(view.textContent).not.toMatch(/[\u3400-\u9fff]/)
    expect(view.textContent).not.toMatch(/analysis\./)
  })
})

describe('the whole class: one page of arguments', () => {
  test('who is counted, and where the others are', async () => {
    open()
    const view = await page()
    expect(within(view).getByRole('heading', { name: '全班論點分佈' })).toBeInTheDocument()
    expect(within(view).getByText('已確認 4 人・有標記 2 人')).toBeInTheDocument()
    expect(within(view).getByText('已歸立場 3 人')).toBeInTheDocument()
    expect(within(view).getByText('未納入 5 人')).toBeInTheDocument()
    expect(within(within(view).getByRole('list', { name: '還沒納入的學生' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(
      ['待確認 1 人', '尚未歸立場 1 人', '資料不足 1 人', '還在對話 1 人', '尚未開始 1 人'])
  })

  // 四位拉桿、一位不拉、一位未歸立場
  const said = (id: number, stance_id: string | null, ids: string[]): S['FactorStudentView'] => ({
    enrollment_id: `e-${id}`, display_name: `學生${id}`,
    scenarios: [{ ...placed(stance_id, STANCES.find(item => item.id === stance_id)?.label ?? null, []), evidence_status: 'classified',
      factors: ids.map(factor_id => ({ factor_id, factor_label: null, sources: [source('a1', `${factor_id}原話${id}`)] })) },
    // 後面情境同時提到的不算
    { ...placed(null, null, []), scenario_index: 1, evidence_status: 'classified', factors: ['law', 'lives'].map(factor_id => ({ factor_id, factor_label: null, sources: [source('b1', '後來說的')] })) }],
  })
  const count = (factor_id: string, student_count: number) => ({ factor_id, factor_label: null, student_count })
  const group: S['DecisionFactorsView'] = {
    ...factors,
    stances: [
      { stance_id: 's1', stance_label: '拉桿', student_count: 4, classified_count: 4, factors: [count('lives', 4), count('duty', 2)] },
      { stance_id: 's2', stance_label: '不拉', student_count: 1, classified_count: 1, factors: [count('lives', 1), count('means', 1)] },
      { stance_id: null, stance_label: null, student_count: 1, classified_count: 1, factors: [count('fate', 1)] },
    ],
    students: [said(1, 's1', ['lives', 'duty']), said(2, 's1', ['lives', 'duty']), said(3, 's1', ['lives']), said(4, 's1', ['lives']), said(5, 's2', ['lives', 'means']), said(6, null, ['fate'])],
  }
  const openGroup = (view: unknown = group) => open({ routes: { 'GET /solo/activities/a-1/decision-factors': view } })
  const legend = async (name: string) => within(within(await page()).getByRole('list', { name: '圖例' })).getByRole('button', { name })
  const names = () => within(side()).getAllByRole('button', { name: /^學生/ }).map(button => button.textContent)

  test('the legend and the corner on the map are one selection; again clears it', async () => {
    openGroup()
    const key = await legend('拉桿 4 人')
    const corner = screen.getByRole('button', { name: '看「拉桿」這群人提到的理由' })
    fireEvent.click(key)
    expect(key).toHaveAttribute('aria-pressed', 'true')
    expect(corner).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^不把他人當作手段，/ })).toHaveClass('nodeDim')
    expect(screen.getByRole('button', { name: /^有能力時的救助義務，/ })).not.toHaveClass('nodeDim')
    fireEvent.click(corner)
    expect(key).toHaveAttribute('aria-pressed', 'false')
    expect(within(side()).getByText('最多人提到的論點')).toBeInTheDocument()
    fireEvent.click(corner)
    expect(key).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(key)
    expect(corner).toHaveAttribute('aria-pressed', 'false')
  })

  test('the reasons of a stance open in place, one at a time, with only its students', async () => {
    openGroup()
    fireEvent.click(await legend('拉桿 4 人'))
    const panel = within(side())
    expect(panel.getByRole('heading', { name: '這群人提到的理由' })).toBeInTheDocument()
    expect(panel.getByText('4 人，占已歸立場的 80%')).toBeInTheDocument()
    expect(panel.getByText('有標記 4 ／ 4 人')).toBeInTheDocument()
    const lives = panel.getByRole('button', { name: /^減少總傷亡/ }), duty = panel.getByRole('button', { name: /^有能力時的救助義務/ })
    expect(lives.compareDocumentPosition(duty)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(lives).toHaveAttribute('aria-expanded', 'true')
    expect(names()).toEqual(['學生1', '學生2'])
    fireEvent.click(panel.getByRole('button', { name: '還有 2 人' }))
    expect(names()).toEqual(['學生1', '學生2', '學生3', '學生4'])
    expect(panel.getByText('「lives原話4」')).toBeInTheDocument()
    expect(panel.queryByRole('button', { name: /^還有/ })).toBeNull()
    fireEvent.click(duty)
    expect(lives).toHaveAttribute('aria-expanded', 'false')
    expect(names()).toEqual(['學生1', '學生2'])
    fireEvent.click(panel.getByRole('button', { name: '學生2' }))
    expect(screen.getByTestId('where')).toHaveTextContent('view=students&student=e-2')
  })

  test('students without a stance: the same panel, without a share of the placed ones', async () => {
    openGroup()
    fireEvent.click(await legend('未歸立場 1 人'))
    expect(within(side()).getByText('1 人，還沒歸到任何立場')).toBeInTheDocument()
    expect(side()).not.toHaveTextContent('占已歸立場')
    expect(names()).toEqual(['學生6'])
    expect(side()).not.toHaveTextContent('減少總傷亡')
  })

  test('without anyone unplaced the legend has no such button', async () => {
    openGroup({ ...group, stances: group.stances.slice(0, 2), students: group.students.slice(0, 5) })
    await legend('拉桿 4 人')
    expect(screen.queryByRole('button', { name: /^未歸立場/ })).toBeNull()
  })

  test('mentioned together: pairs of the first scenario by number of students; a pair names them and marks its line', async () => {
    openGroup()
    const key = await legend('同一位學生同時提到，越粗人越多')
    fireEvent.click(key)
    expect(key).toHaveAttribute('aria-pressed', 'true')
    const view = await page()
    expect(view.querySelectorAll('line.edgeOn')).toHaveLength(2)
    const panel = within(side())
    expect(panel.getByRole('heading', { name: '常一起出現的理由' })).toBeInTheDocument()
    expect(panel.getAllByRole('listitem').map(item => item.textContent)).toEqual(['有能力時的救助義務＋減少總傷亡2 人', '減少總傷亡＋不把他人當作手段1 人'])
    fireEvent.click(panel.getByRole('button', { name: /^有能力時的救助義務＋減少總傷亡/ }))
    expect(names()).toEqual(['學生1', '學生2'])
    expect(view.querySelectorAll('line.edgePicked')).toHaveLength(1)
    fireEvent.click(key)
    expect(view.querySelectorAll('line.edgeOn, line.edgePicked')).toHaveLength(0)
  })

  test('a refresh with new numbers keeps the selection, the open reason and the full list', async () => {
    jest.useFakeTimers()
    let view = group
    openGroup(() => view)
    await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
    fireEvent.click(screen.getByRole('button', { name: '拉桿 4 人' }))
    fireEvent.click(within(side()).getByRole('button', { name: '還有 2 人' }))
    view = { ...group, students: [...group.students, said(7, 's1', ['lives'])], stances: [
      { ...group.stances[0], student_count: 5, classified_count: 5, factors: [count('lives', 5), count('duty', 2)] }, ...group.stances.slice(1)] }
    await act(async () => { jest.advanceTimersByTime(10_000); for (let i = 0; i < 6; i++) await Promise.resolve() })
    expect(screen.getByRole('button', { name: '拉桿 5 人' })).toHaveAttribute('aria-pressed', 'true')
    expect(names()).toEqual(['學生1', '學生2', '學生3', '學生4', '學生7'])
  })

  test('a stance the teacher set shows with nobody in it', async () => {
    open()
    fireEvent.click(await legend('看情況 0 人'))
    expect(within(side()).getByText('有標記 0 ／ 0 人')).toBeInTheDocument()
    expect(within(side()).getByText('這群人還沒有導師標記的理由')).toBeInTheDocument()
  })

  test('a factor shows who mentioned it by stance, an expired guest by number, and leads to the student', async () => {
    open()
    const dot = within(await page()).getByRole('button', { name: '減少總傷亡，2 人提到（拉桿 1、不拉 1）' })
    fireEvent.keyDown(dot, { key: 'Enter' })
    const panel = within(side())
    expect(panel.getByText('2 人提到，占已確認 4 人的 50%')).toBeInTheDocument()
    expect(panel.getByRole('button', { name: '公平與一致標準・1 人' })).toBeInTheDocument()
    expect(panel.getByRole('button', { name: '過期訪客 2' })).toBeInTheDocument()
    fireEvent.click(panel.getByRole('button', { name: '學生1' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/teach/activities/a-1/analysis?view=students&student=e-1')
  })

  test('an activity without stances shows no factor categories, for the class or a student', async () => {
    open({ stances: null })
    const view = await page()
    expect(within(view).getByText(/這個活動沒有設定立場/)).toBeInTheDocument()
    expect(view).not.toHaveTextContent('減少總傷亡')
    fireEvent.click(within(view).getByRole('tab', { name: '個別學生' }))
    expect(await within(view).findByText('目前立場')).toBeInTheDocument()
    expect(within(view).queryByRole('tab', { name: '決策因素' })).toBeNull()
    expect(view).not.toHaveTextContent('減少總傷亡')
  })
})

describe('one student', () => {
  const tab = async (name: string) => fireEvent.click(within(await page()).getByRole('tab', { name }))

  test('conclusion: position, reason, conditions, changes and the open question', async () => {
    open({ url: '?view=students&student=e-1' })
    const view = await page()
    expect(await within(view).findByText('我不願主動讓一個人死亡，來換取更多人的生命。')).toBeInTheDocument()
    expect(within(view).getByText('他自願')).toBeInTheDocument()
    expect(within(view).getByText('情境 2：更在意他是否被當成工具')).toBeInTheDocument()
    expect(within(view).getByText('不介入是否就能免除責任？')).toBeInTheDocument()
    expect(within(view).getByText('最終統整已確認')).toBeInTheDocument()
  })

  test('line of thought: the turn shows the positions of the two scenarios', async () => {
    open({ url: '?view=students&student=e-1&tab=journey' })
    const turn = (await screen.findByText('觀點轉折')).closest('li') as HTMLElement
    expect(turn).toHaveTextContent('不拉拉桿→不推陌生人')
    expect(turn).toHaveTextContent('蘇格拉底換了情境：救人的方式改成親手推人')
  })

  test('a final summary with another number of steps is never matched to scenarios', async () => {
    const odd = talked()
    odd.final_summary!.trajectory = [...odd.final_summary!.trajectory, { position: '多出來的一步', shift_reason: '不知道是哪個情境', sources: [] }]
    open({ url: '?view=students&student=e-1&tab=journey', attempt: odd })
    expect(await screen.findByText('不推陌生人')).toBeInTheDocument()
    expect(screen.queryByText('觀點轉折')).toBeNull()
    await tab('思考結果')
    expect(screen.getByText('不知道是哪個情境')).toBeInTheDocument()
  })

  test('decision factors say which scenarios they came from; a quote opens the conversation at that sentence', async () => {
    open({ url: '?view=students&student=e-1&tab=factors' })
    expect(await screen.findByRole('button', { name: /^減少總傷亡\s*情境 1、2$/, pressed: true })).toBeInTheDocument()
    expect(screen.queryByText(/穩定|已發生變化/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(SAID) }))
    expect(screen.getByRole('tab', { name: '對話歷程' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText(SAID, { selector: 'mark' }).closest('.tc-row')).toHaveClass('tc-row--focus')
  })

  test('engagement: numbers with their sentences, and why one cannot be calculated', async () => {
    open({ url: '?view=students&student=e-1&tab=engagement' })
    expect(await screen.findByText('參考指標，不是分數')).toBeInTheDocument()
    expect(within(screen.getByRole('article', { name: '反思回應' })).getByText('導師沒有提出挑戰，所以算不出來')).toBeInTheDocument()
    expect(within(screen.getByRole('article', { name: '討論深度' })).getByText('4 ／ 6 層')).toBeInTheDocument()
    const card = within(screen.getByRole('article', { name: '低內容' }))
    expect(card.getByText('1 ／ 2 則')).toBeInTheDocument()
    fireEvent.click(card.getByRole('button', { name: '看原句（1）' }))
    fireEvent.click(card.getByRole('button', { name: /我不會推。/ }))
    expect(screen.getByText('我不會推。').closest('.tc-row')).toHaveClass('tc-row--focus')
  })

  test('marks: the student is named as needing attention and the sentence is outlined', async () => {
    const marked = attempt({ scenarios: [scenario(0, { marked_messages: [{ message_id: 'm1', marks: ['danger_tendency'] }] })], messages: [message('m1', 'student', '我不想活了', T0)] })
    open({ url: '?view=students&student=e-2&tab=dialogue', attempt: marked })
    expect(await screen.findByText('我不想活了')).toHaveClass('tc-bubble--marked')
    expect(screen.getAllByText('危險傾向')).toHaveLength(2)
  })

  test('the conversation counts turns as the live page does: 1 after the first answer', async () => {
    open({ url: '?view=students&student=e-6&tab=dialogue', attempt: attempt({ cells: [{ status: 'in_dialogue', turns: 0 }] }) })
    expect(await screen.findByText('對話中 · 1 輪')).toBeInTheDocument()
  })

  test('a student who has not started has nothing to analyse and is not asked for', async () => {
    const calls = open({ url: '?view=students&student=e-7' })
    expect(await screen.findByText('這位學生還沒開始，沒有可以分析的內容')).toBeInTheDocument()
    expect(calls.some(call => call.key.includes('/students/'))).toBe(false)
  })

  test('the next student keeps the tab; the picker filters by status', async () => {
    open({ url: '?view=students&student=e-1&tab=journey' })
    fireEvent.click(within(await page()).getByRole('button', { name: '下一位' }))
    expect(screen.getByTestId('where')).toHaveTextContent('student=e-2&tab=journey')
    fireEvent.click(document.getElementById('analysis-student')!)
    fireEvent.click(screen.getByRole('button', { name: '尚未開始' }))
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['學生7尚未開始'])
  })
})

describe('reasons written for this question', () => {
  const own = (id: string) => ({ lives: '能救幾個人', fairness: '對每個人一視同仁', other: '其他' }[id] as string)
  const relabel = <T extends { factor_id: string }>(factor: T) => ({ ...factor, factor_label: own(factor.factor_id) })
  const reasons: S['DecisionFactorsView'] = {
    ...factors, taxonomy_source: 'activity', taxonomy_version: 'r-1',
    factors: ['lives', 'fairness', 'other'].map(id => ({ factor_id: id, factor_label: own(id) })),
    stance_space: [...STANCES, { id: 's4', label: '版本裡才有' }].map(item => ({ stance_id: item.id, stance_label: item.label })),
    stances: factors.stances.map((row, index) => ({
      ...row, factors: [...row.factors.map(relabel), ...(index === 1 ? [{ factor_id: 'other', factor_label: '其他', student_count: 1 }] : [])],
    })),
    students: factors.students.map(item => ({ ...item, scenarios: item.scenarios.map(one => ({ ...one, factors: one.factors.map(relabel) })) })),
  }
  const routes = { 'GET /solo/activities/a-1/decision-factors': reasons }
  const COUNTS = '人數只算第一個情境，而且只算導師有標記的原話；之後的情境每人題目不同，不合計。'

  test('the map and the list use the list’s names, every stance of that version, and keep only the counting note', async () => {
    open({ routes })
    const view = await page()
    expect(within(view).getByRole('button', { name: /^能救幾個人，/ })).toBeInTheDocument()
    expect(within(side()).getByText('能救幾個人')).toBeInTheDocument()
    expect(within(view).queryByText('減少總傷亡')).toBeNull()
    // 0 人的角：看情況、以及只在那一版裡的立場
    for (const name of ['看情況 0 人', '版本裡才有 0 人']) expect(within(view).getByRole('button', { name })).toBeInTheDocument()
    expect(within(view).getByText(COUNTS)).toBeInTheDocument()
    expect(within(view).queryByText(/通用分類/)).toBeNull()
  })

  test.each([['zh-Hant', '其他'], ['zh-Hans', '其他'], ['en', 'Other'], ['es', 'Otro']] as const)('「其他」 is translated: %s', async (locale, name) => {
    open({ locale, routes })
    const view = await page()
    await waitFor(() => expect(within(view).getByRole('button', { name: new RegExp(`^${name}[，,]`) })).toBeInTheDocument())
  })

  test('a student’s factors and result use the list’s names', async () => {
    open({ url: '?view=students&student=e-1&tab=factors', routes })
    const view = await page()
    expect(await within(view).findByRole('heading', { name: '能救幾個人' })).toBeInTheDocument()
    expect(within(view).queryByText('減少總傷亡')).toBeNull()
    fireEvent.click(within(view).getByRole('tab', { name: '思考結果' }))
    expect(within(view).getAllByRole('listitem').map(item => item.textContent)).toContain('能救幾個人')
  })

  test('a name of 40 characters is cut on the map and whole in the list and the detail', async () => {
    const long = '能多救幾個人是最重要的考量，即使代價是必須有另一個人因此受害也一樣要這樣選才對喔'
    expect(long).toHaveLength(40)
    const rename = <T extends { factor_id: string; factor_label: string | null }>(item: T) => (item.factor_id === 'lives' ? { ...item, factor_label: long } : item)
    open({ routes: { 'GET /solo/activities/a-1/decision-factors': {
      ...reasons, factors: reasons.factors.map(rename),
      stances: reasons.stances.map(row => ({ ...row, factors: row.factors.map(rename) })),
    } } })
    const view = await page()
    const node = within(view).getByRole('button', { name: new RegExp(`^${long}，`) })
    expect(node.querySelector('title')).toHaveTextContent(long)
    const drawn = node.querySelector('text:last-child')!.textContent!
    expect(drawn.endsWith('…')).toBe(true)
    expect(long.startsWith(drawn.slice(0, -1))).toBe(true)
    expect(within(side()).getByText(long)).toBeInTheDocument()
    fireEvent.click(node)
    expect(within(side()).getByRole('heading', { name: long })).toBeInTheDocument()
  })

  test('the shared catalog keeps its names and the whole note', async () => {
    open()
    const view = await page()
    expect(within(view).getByRole('button', { name: /^減少總傷亡，/ })).toBeInTheDocument()
    expect(within(view).getByText(`決策因素是所有題目共用的通用分類，不是學生的原話。${COUNTS}`)).toBeInTheDocument()
    expect(within(view).queryByRole('button', { name: '版本裡才有 0 人' })).toBeNull()
  })
})

test('a draft that lost its stances still shows those of the version students answer', async () => {
  open({ routes: { 'GET /activities/a-1': activity(null) } })
  const view = await page()
  expect(within(view).queryByText(/這個活動沒有設定立場/)).toBeNull()
  expect(within(view).getByRole('button', { name: '看情況 0 人' })).toBeInTheDocument()
  fireEvent.click(within(view).getByRole('tab', { name: '個別學生' }))
  expect(await within(view).findByRole('tab', { name: '決策因素' })).toBeInTheDocument()
})

describe('class without stances: what each student confirmed', () => {
  const list = () => screen.findByRole('region', { name: '學生確認過的想法' })

  test('name, position, reason and conditions under the note; the first four until asked for all', async () => {
    open({ stances: null })
    const view = await list()
    expect(screen.getByText(/這個活動沒有設定立場/)).toBeInTheDocument()
    expect(within(view).getByText('6 人有確認過的想法')).toBeInTheDocument()
    expect(within(view).getByText('想法1')).toBeInTheDocument()
    expect(within(view).getByText('理由1')).toBeInTheDocument()
    expect(within(view).getAllByRole('listitem').map(item => item.textContent)).toEqual(['不波及別人', '沒有別的辦法'])
    expect(within(view).getByText('已確認 2 個情境')).toBeInTheDocument()
    expect(within(view).getByText('（還沒說明）')).toBeInTheDocument()
    expect(within(view).queryByText('想法5')).toBeNull()
    fireEvent.click(within(view).getByRole('button', { name: '看全部 6 人' }))
    expect(within(view).getByText('想法6')).toBeInTheDocument()
    expect(within(view).queryByText('想法7')).toBeNull()
    expect(screen.queryByText(/示意資料|完成概況|AI 分析/)).toBeNull()
    expect(screen.queryByRole('link', { name: /AI/ })).toBeNull()
  })

  test('a name opens that student', async () => {
    open({ stances: null })
    fireEvent.click(within(await list()).getByRole('button', { name: '學生1' }))
    expect(screen.getByTestId('where')).toHaveTextContent('view=students&student=e-1')
  })

  test('says so when nobody has confirmed anything', async () => {
    open({ stances: null, routes: { 'GET /solo/activities/a-1/analysis': viewpoints(0) } })
    expect(await screen.findByText('還沒有人確認過想法')).toBeInTheDocument()
  })

  test.each([['zh-Hans', '学生确认过的想法'], ['en', null], ['es', null]] as const)('every language has the list: %s', async (locale, title) => {
    open({ locale, stances: null })
    const view = await page()
    await waitFor(() => expect(view.querySelector('h3')).not.toBeNull())
    if (title) expect(view.querySelector('h3')).toHaveTextContent(title)
    expect(view.textContent).not.toMatch(/analysis\./)
  })
})

describe('decision factors: the student’s own position in the middle', () => {
  const url = '?view=students&student=e-1&tab=factors'
  const FINAL = '我不願主動讓一個人死亡，來換取更多人的生命。'
  /** 中途改變立場、還沒有最後總結：情境 1 拉桿，情境 2 改了。 */
  const changed = (): Attempt => ({ ...talked(), final_summary: null, final_status: null })
  const panel = () => screen.findByRole('tabpanel', { name: '決策因素' })
  const manyFactors = (count: number): S['DecisionFactorsView'] => ({
    ...factors, students: [{ enrollment_id: 'e-1', display_name: '學生1', scenarios: [placed('s1', '拉桿', ['lives', 'fairness', 'duty', 'rights', 'intent', 'consent', 'rules'].slice(0, count))] }],
  })

  test('with a final summary it is the final position, not the first scenario’s stance', async () => {
    open({ url })
    const view = await panel()
    expect(await within(view).findByText('最後立場')).toBeInTheDocument()
    expect(within(view).getByText(FINAL, { selector: 'div p' })).toBeInTheDocument()
    expect(within(view).queryByText(/^目前立場/)).toBeNull()
    expect(within(view).queryByText('拉桿')).toBeNull()
    expect(within(view).queryByRole('button', { name: '看全文' })).toBeNull()
  })

  test('without one it is the position of the latest confirmed scenario, after a change of mind', async () => {
    open({ url, attempt: changed() })
    const view = await panel()
    expect(await within(view).findByText('目前立場（情境 2 確認）')).toBeInTheDocument()
    expect(within(view).getByText('不推陌生人', { selector: 'div p' })).toBeInTheDocument()
    expect(within(view).queryByText('拉桿')).toBeNull()
    expect(within(view).queryByText('最後立場')).toBeNull()
  })

  test('a change of mind the student has not confirmed yet: the position says which scenario it is from', async () => {
    const attempt = changed()
    attempt.scenarios[1] = { ...attempt.scenarios[1], status: 'in_progress', confirmed_summary: null }
    open({ url, attempt })
    const view = await panel()
    expect(await within(view).findByText('目前立場（情境 1 確認）')).toBeInTheDocument()
    expect(within(view).getByText('拉桿', { selector: 'div p' })).toBeInTheDocument()
    expect(within(view).queryByText(/改變了立場/)).toBeNull()
  })

  test('a final summary still waiting for the student is not the final position', async () => {
    open({ url, attempt: { ...talked(), state: 'reflecting', final_status: null } })
    const view = await panel()
    expect(await within(view).findByText('目前立場（情境 2 確認）')).toBeInTheDocument()
    expect(within(view).getByText('不推陌生人', { selector: 'div p' })).toBeInTheDocument()
    expect(within(view).queryByText('最後立場')).toBeNull()
    expect(within(view).queryByText(FINAL)).toBeNull()
    expect(within(view).queryByText(/改變了立場/)).toBeNull()
  })

  test('reasons from before a change of mind are said to be so, only when there are any', async () => {
    const note = '情境 2 時改變了立場，更早的理由是改變前說的。'
    open({ url })
    expect(await within(await panel()).findByText(note)).toBeInTheDocument()
    cleanup()
    const steady = talked()
    steady.final_summary!.trajectory[1].shift_reason = ''
    open({ url, attempt: steady })
    expect(await within(await panel()).findByText('最後立場')).toBeInTheDocument()
    expect(screen.queryByText(note)).toBeNull()
    cleanup()
    const later = { ...factors, students: [{ ...factors.students[0], scenarios: factors.students[0].scenarios.slice(1) }] }
    open({ url, routes: { 'GET /solo/activities/a-1/decision-factors': later } })
    expect(await within(await panel()).findByText('最後立場')).toBeInTheDocument()
    expect(screen.queryByText(note)).toBeNull()
  })

  test('more reasons than the ring holds: the position is still shown, above them', async () => {
    open({ url, attempt: changed(), routes: { 'GET /solo/activities/a-1/decision-factors': manyFactors(7) } })
    const view = await panel()
    const stance = await within(view).findByText('不推陌生人', { selector: 'div p' })
    const first = within(view).getByRole('button', { name: /^減少總傷亡/ })
    expect(stance.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(view.querySelector('svg')).toBeNull()
  })

  test('a position that does not fit can be opened in full, and closed again', async () => {
    const scroll = jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200)
    const client = jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(57)
    const long = `${'我覺得要看那個人有沒有自己選擇的機會，'.repeat(40)}所以不能一概而論。`
    const attempt = talked()
    attempt.final_summary!.final_position = long
    open({ url, attempt })
    const view = await panel()
    const button = await within(view).findByRole('button', { name: '看全文' })
    expect(button).toHaveAttribute('aria-expanded', 'false')
    const full = document.getElementById(button.getAttribute('aria-controls') as string) as HTMLElement
    expect(full).not.toBeVisible()
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    expect(full).toBeVisible()
    expect(full).toHaveTextContent(long)
    // 全文在圖外面
    expect(button.closest('[data-count]')!.parentElement).not.toContainElement(full)
    fireEvent.click(within(view).getByRole('button', { name: '收起' }))
    expect(full).not.toBeVisible()
    scroll.mockRestore()
    client.mockRestore()
  })

  test.each([
    ['zh-Hant', '最後立場', '目前立場（情境 2 確認）', '情境 2 時改變了立場，更早的理由是改變前說的。'],
    ['zh-Hans', '最后立场', '目前立场（情境 2 确认）', '情境 2 时改变了立场，更早的理由是改变前说的。'],
    ['en', 'Final stance', 'Current stance (confirmed in scenario 2)', 'The student changed stance in scenario 2; earlier reasons come from before that.'],
    ['es', 'Postura final', 'Postura actual (confirmada en el escenario 2)', 'Cambió de postura en el escenario 2; las razones anteriores son de antes del cambio.'],
  ] as const)(
    'both labels and the note in every language: %s', async (locale, final, current, note) => {
      open({ url, locale })
      expect(await screen.findByText(final)).toBeInTheDocument()
      expect(screen.getByText(note)).toBeInTheDocument()
      open({ url, locale, attempt: changed() })
      expect(await screen.findByText(current)).toBeInTheDocument()
    })
})

describe('reading in the teacher’s language', () => {
  const CLASS = 'GET /solo/activities/a-1/decision-factors'
  const POST = 'POST /solo/activities/a-1/decision-factors/translations'
  const STUDENT = 'GET /solo/activities/a-1/students/e-1/attempt?scope=analysis'
  type State = NonNullable<S['DecisionFactorsView']['translation']>
  const state = (over: Partial<State> = {}): State => ({ locale: 'en', enabled: true, connected: true, available: true, untranslated_count: 5, failed_count: 0, ...over })
  const item = (text: string) => ({ status: 'ready' as const, parts: { text } })
  const label = (text: string, origin: 'ai' | 'bank' = 'ai') => ({ status: 'ready' as const, text, origin })
  const quote = `quote:a1:0:${SAID.length}`
  const translated: S['DecisionFactorsView'] = {
    ...factors, translation: state({ untranslated_count: 0 }),
    label_translations: { 'stance:s1': label('Pull the lever'), 'stance:s2': label('Do not pull', 'bank') },
    student_translations: { 'e-1': { [quote]: item('Fewer people die this way.') }, 'e-8': { [quote]: item('Words of student eight.') } },
  }

  test('opening the page translates the class without a press, batch after batch, and shows what is done so far', async () => {
    let data: S['DecisionFactorsView'] = { ...factors, translation: state() }
    const left = [2, 0]
    const calls = open({ locale: 'en', routes: { [CLASS]: () => data, [POST]: () => { data = translated; return { ...translated, remaining_batches: left.shift() ?? 0 } } } })
    expect(await screen.findByRole('button', { name: 'Pull the lever · 2' }, { timeout: 3000 })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('Machine translation')).toBeInTheDocument())
    // The class's texts only: no student's page is translated before it is opened.
    expect(calls.filter(call => call.key.startsWith('POST')).map(call => [call.key, call.body])).toEqual([[POST, { retry: false }], [POST, { retry: false }]])
  })

  test('the names follow a switch of the interface language at once, in the class’s view and a student’s', async () => {
    const server = languageServer(signedInTeacher)
    const calls = mockApi({
      ...server.routes, 'GET /solo/activities/a-1/progress': progress, [CLASS]: () => server.say('zh', 'en') === 'en' ? translated : factors,
      [STUDENT]: () => ({ ...transcript({ attempt: talked() }), ...(server.say('zh', 'en') === 'en' && { translations: { final: { status: 'ready', parts: { final_position: 'I would not cause a death.' } } }, translation: state({ untranslated_count: 0 }) }) }),
    })
    renderAt('/teach/activities/a-1/analysis?view=students&student=e-1', '/teach/activities/:activityId/analysis', <><LanguageSwitcher /><TeacherAnalysisPage /></>)
    await screen.findByText('我不願主動讓一個人死亡，來換取更多人的生命。')
    const before = calls.filter(call => call.key === CLASS).length
    await switchLanguage('en')
    expect(await screen.findByText('I would not cause a death.')).toBeInTheDocument()
    expect(calls.filter(call => call.key === CLASS).length).toBe(before + 1)
    fireEvent.click(screen.getByRole('tab', { name: 'Whole class' }))
    expect(await screen.findByRole('button', { name: 'Pull the lever · 2' })).toBeInTheDocument()
  })

  test('names change and counts do not; each quote is read in its own student’s translation', async () => {
    open({ locale: 'en', routes: { [CLASS]: translated } })
    const view = await page()
    const legend = within(within(view).getByRole('list', { name: 'Legend' }))
    fireEvent.click(legend.getByRole('button', { name: 'Pull the lever · 2' }))
    expect(legend.getByRole('button', { name: 'Do not pull · 1' })).toBeInTheDocument()
    // Not translated yet: as the teacher wrote it.
    expect(legend.getByRole('button', { name: '看情況 · 0' })).toBeInTheDocument()
    const details = within(screen.getByRole('complementary', { name: 'Argument details' }))
    fireEvent.click(details.getByRole('button', { name: /^Fewer casualties/, expanded: false }))
    expect(details.getByText('“Fewer people die this way.”')).toBeInTheDocument()
    expect(details.queryByText(new RegExp(SAID))).toBeNull()
    expect(details.queryByText(/Words of student eight/)).toBeNull()
  })

  test('the eye puts back the names and the quotes of the class, and stays on from the class to a student', async () => {
    const mine = { final: { status: 'ready' as const, parts: { final_position: 'I would not cause a death.' } } }
    const calls = open({ locale: 'en', routes: { [CLASS]: translated, [STUDENT]: { ...transcript({ attempt: talked() }), translations: mine, translation: state({ untranslated_count: 0 }) } } })
    fireEvent.click(await screen.findByRole('button', { name: 'Show original' }))
    fireEvent.click(screen.getByRole('button', { name: '拉桿 · 2' }))
    expect(screen.queryByRole('button', { name: 'Pull the lever · 2' })).toBeNull()
    const details = within(screen.getByRole('complementary', { name: 'Argument details' }))
    fireEvent.click(details.getByRole('button', { name: /^Fewer casualties/, expanded: false }))
    expect(details.getAllByText(new RegExp(SAID))[0]).toHaveAttribute('lang', 'zh')
    fireEvent.click(screen.getByRole('tab', { name: 'Individual students' }))
    expect(await screen.findByText('我不願主動讓一個人死亡，來換取更多人的生命。')).toHaveAttribute('lang', 'zh-Hant')
    fireEvent.click(screen.getByRole('button', { name: 'Show original', pressed: true }))
    expect(screen.getByText('I would not cause a death.')).toBeInTheDocument()
    expect(calls.filter(call => call.key.startsWith('POST'))).toHaveLength(0)
  })

  test('the eye puts back the title and the course’s name too', async () => {
    const names = { ...progress, title: 'Tech and choices', course_name: 'Tech ethics', original_title: '科技與選擇', original_course_name: '科技倫理' }
    open({ locale: 'en', routes: { [CLASS]: translated, 'GET /solo/activities/a-1/progress': names } })
    const eye = await screen.findByRole('button', { name: 'Show original' })
    expect(screen.getByRole('heading', { level: 1, name: 'Tech and choices' })).not.toHaveAttribute('lang')
    fireEvent.click(eye)
    expect(screen.getByRole('heading', { level: 1, name: '科技與選擇' })).toHaveAttribute('lang', 'zh')
    expect(screen.getByText('科技倫理')).toBeInTheDocument()
    expect(screen.queryByText('Tech ethics')).toBeNull()
    fireEvent.click(eye)
    expect(screen.getByRole('heading', { level: 1, name: 'Tech and choices' })).toBeInTheDocument()
  })

  test('names from the bank alone are no machine translation', async () => {
    open({ locale: 'en', routes: { [CLASS]: { ...translated, student_translations: {}, label_translations: { 'stance:s2': label('Do not pull', 'bank') } } } })
    expect(await screen.findByRole('button', { name: 'Do not pull · 1' })).toBeInTheDocument()
    expect(screen.queryByText('Machine translation')).toBeNull()
  })

  test.each([
    [{ connected: false }, 'No AI connection is available, so this cannot be translated.'],
    [{ enabled: false }, 'Translation is switched off on this site, so the originals are shown.'],
  ])('what cannot be translated stays as written and says why: %o', async (over, why) => {
    open({ locale: 'en', routes: { [CLASS]: { ...factors, translation: state(over) } } })
    expect(await screen.findByText(why)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '拉桿 · 2' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  test('a class already in the teacher’s language, with no AI, shows nothing about translating', async () => {
    open({ locale: 'en', routes: { [CLASS]: { ...factors, translation: state({ untranslated_count: 0, connected: false }) } } })
    await page()
    expect(screen.queryByRole('button', { name: /translat/i })).toBeNull()
  })

  test('without stances each confirmed viewpoint is read in translation, what failed as written', async () => {
    open({ locale: 'en', stances: null, routes: { [CLASS]: { ...factors, stance_space: [], translation: state({ untranslated_count: 0, failed_count: 1 }), student_translations: { 'e-1': {
      'stance:latest': { status: 'ready', parts: { current_position: 'Idea one' } }, 'reason:latest': { status: 'failed', parts: {} },
      'conditions:latest': { status: 'ready', parts: { 'relevant_conditions.1': 'No other way' } },
    } } } } })
    expect(await screen.findByText('Idea one')).toBeInTheDocument()
    expect(screen.queryByText('想法1')).toBeNull()
    expect(screen.getByText('理由1')).toBeInTheDocument()
    expect(screen.getByText('No other way')).toBeInTheDocument()
    expect(screen.getByText('不波及別人')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  describe('one student', () => {
    const mine: NonNullable<S['TeacherTranscriptView']['translations']> = {
      final: { status: 'ready', parts: { final_position: 'I would not cause a death.', 'trajectory.1.shift_reason': 'Not a tool', 'trajectory.0.position': 'Do not pull', 'trajectory.1.position': 'Do not push' } },
      'reason:0': { status: 'ready', parts: { reason_summary: 'Doing and letting differ.' } },
      'conditions:1': { status: 'ready', parts: { 'relevant_conditions.0': 'He volunteers' } },
      [quote]: item('Fewer people die this way.'), 'message:a1': item('The whole message.'), 'text:0': item('A runaway trolley. More.'),
    }
    const routes = { [CLASS]: translated, [STUDENT]: { ...transcript({ attempt: talked() }), translations: mine, translation: state({ untranslated_count: 0 }) } }

    test('conclusion and line of thought: read in translation', async () => {
      open({ locale: 'en', url: '?view=students&student=e-1', routes })
      expect(await screen.findByText('I would not cause a death.')).toBeInTheDocument()
      expect(screen.queryByText('我不願主動讓一個人死亡，來換取更多人的生命。')).toBeNull()
      expect(screen.getByText('He volunteers')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('tab', { name: 'Line of thought' }))
      expect(screen.getByText('Doing and letting differ.')).toBeInTheDocument()
      expect(screen.getByText('Not a tool')).toBeInTheDocument()
      expect(screen.getByText('Do not push').tagName).toBe('STRONG')
    })

    test('a translated quote opens its message, marked in the translation where it is found there', async () => {
      const whole = { ...mine, 'message:a1': item('Listen. Fewer people die this way. I would pull.') }
      open({ locale: 'en', url: '?view=students&student=e-1&tab=factors', routes: { ...routes, [STUDENT]: { ...transcript({ attempt: talked() }), translations: whole, translation: state({ untranslated_count: 0 }) } } })
      const said = (await screen.findByText('“Fewer people die this way.”')).closest('button')!
      expect(screen.getByText(/^Scenario 1 · A runaway trolley/)).toBeInTheDocument()
      fireEvent.click(said)
      expect(await screen.findByText('Fewer people die this way.', { selector: 'mark' })).toBeInTheDocument()
    })

    test('where it is not, the whole translated message is marked', async () => {
      open({ locale: 'en', url: '?view=students&student=e-1&tab=factors', routes })
      fireEvent.click((await screen.findByText('“Fewer people die this way.”')).closest('button')!)
      expect(await screen.findByText('The whole message.', { selector: 'mark' })).toBeInTheDocument()
      expect(screen.queryByText(new RegExp(SAID))).toBeNull()
    })

    test('opening one student translates that student only, for the texts of the analysis', async () => {
      const path = 'POST /solo/activities/a-1/students/e-1/attempt/translations'
      let data = { ...transcript({ attempt: talked() }), translations: {}, translation: state() } as S['TeacherTranscriptView']
      const calls = open({ locale: 'en', url: '?view=students&student=e-1', routes: { ...routes, [CLASS]: { ...translated, translation: state() },
        [STUDENT]: () => data, [path]: () => { data = { ...data, translations: mine, translation: state({ untranslated_count: 0 }) }; return { translations: mine, translation: state(), remaining_batches: 0 } } } })
      expect(await screen.findByText('I would not cause a death.', undefined, { timeout: 3000 })).toBeInTheDocument()
      expect(calls.filter(call => call.key.startsWith('POST')).map(call => [call.key, call.body])).toEqual([[path, { scope: 'analysis', retry: false }]])
      // The names of the stances and reasons come with the class's numbers.
      expect(calls.filter(call => call.key === CLASS).length).toBeGreaterThan(1)
    })
  })
})
