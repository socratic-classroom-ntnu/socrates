import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { components } from '../../../contract/classroomTypes'
import { ApiError, api } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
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
  activity_id: 'a-1', title: '科技與選擇', course_id: 'c-1', course_name: '科技倫理', status: 'open', ends_at: T0 + 3600, generated_at: T0,
  summary: { enrolled: 8, started: 7, done: 1, attention: 1 }, students,
}

const placed = (stance_id: string | null, stance_label: string | null, ids: string[], message_id = 'a1'): S['FactorScenarioView'] => ({
  scenario_index: 0, current_position: '', stance_id, stance_label, evidence_status: ids.length ? 'classified' : 'unclassified',
  factors: ids.map(factor_id => ({ factor_id, sources: [source(message_id, factor_id === 'lives' ? SAID : '每個人的命都一樣重')] })),
})
const factors: S['DecisionFactorsView'] = {
  activity_id: 'a-1', revision_id: 'r-1', taxonomy_version: '2',
  stances: [
    { stance_id: 's1', stance_label: '拉桿', student_count: 2, classified_count: 1, factors: [{ factor_id: 'lives', student_count: 1 }, { factor_id: 'fairness', student_count: 1 }] },
    { stance_id: 's2', stance_label: '不拉', student_count: 1, classified_count: 1, factors: [{ factor_id: 'lives', student_count: 1 }] },
    { stance_id: null, stance_label: null, student_count: 1, classified_count: 0, factors: [] },
  ],
  students: [
    { enrollment_id: 'e-1', display_name: '學生1', scenarios: [
      placed('s1', '拉桿', ['lives', 'fairness']),
      { ...placed(null, null, []), scenario_index: 1, evidence_status: 'classified', factors: [{ factor_id: 'lives', sources: [source('b1', '我不會推', 'rule')] }] },
    ] },
    { enrollment_id: 'e-2', display_name: '學生2', scenarios: [placed('s1', '拉桿', [])] },
    { enrollment_id: 'e-3', display_name: '學生3', scenarios: [placed(null, null, [])] },
    { enrollment_id: 'e-8', display_name: '', scenarios: [placed('s2', '不拉', ['lives'])] },
  ],
}

const STANCES = [['s1', '拉桿'], ['s2', '不拉'], ['s3', '看情況']].map(([id, label]) => ({ id, label, description: label }))
const activity = (stances: typeof STANCES | null = STANCES, actions: S['ActivityTeacherView']['available_actions'] = ['end_now']): S['ActivityTeacherView'] => ({
  id: 'a-1', course_id: 'c-1', status: 'open', locked: true, has_unpublished_changes: false, revision: 1,
  draft: { title: progress.title, scenario: '一輛失控的電車正駛向五名工人。', ends_at: T0 + 3600 },
  expansion: stances && { stances, tutor_goal: '分辨', probe_hints: ['為什麼？'] }, starts_at: T0 - 60, ends_at: T0 + 3600, available_actions: actions,
})

const talked = (): Attempt => ({
  ...completed(),
  scenarios: [
    scenario(0, { status: 'goal_met', first_message_id: 'a1', confirmed_summary: summary({ current_position: '拉桿', sources: [source('a1', SAID)] }) }),
    scenario(1, { status: 'goal_met', first_message_id: 'b1', confirmed_summary: summary({ current_position: '不推陌生人', relevant_conditions: ['他自願'] }), change: { condition: '救人的方式', before: '拉桿', after: '親手推人' } }),
  ],
  messages: [message('a1', 'student', `${SAID}我會拉。`, T0), message('b1', 'student', '我不會推。', T0 + 100, { scenario_index: 1 })],
})

type Options = { url?: string; locale?: 'zh-Hant' | 'zh-Hans' | 'en' | 'es'; stances?: typeof STANCES | null; attempt?: Attempt; routes?: Record<string, unknown> }
function open({ url = '', locale = 'zh-Hant', stances = STANCES, attempt: given = talked(), routes = {} }: Options = {}) {
  const calls = mockApi({
    'GET /auth/me': { ...signedInTeacher, locale },
    'GET /solo/activities/a-1/progress': progress,
    'GET /solo/activities/a-1/decision-factors': factors,
    'GET /activities/a-1': activity(stances),
    ...Object.fromEntries(students.map(item => [`GET /solo/activities/a-1/students/${item.enrollment_id}/attempt`, transcript({ attempt: given })])),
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
      [`${url}/students/e-1/attempt`]: plain(transcript({ attempt: talked() })),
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
      factors: ids.map(factor_id => ({ factor_id, sources: [source('a1', `${factor_id}原話${id}`)] })) },
    // 後面情境同時提到的不算
    { ...placed(null, null, []), scenario_index: 1, evidence_status: 'classified', factors: ['law', 'lives'].map(factor_id => ({ factor_id, sources: [source('b1', '後來說的')] })) }],
  })
  const count = (factor_id: string, student_count: number) => ({ factor_id, student_count })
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
