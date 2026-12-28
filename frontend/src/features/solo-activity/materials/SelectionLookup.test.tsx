import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { api, ApiError, typedApi, type ActivityMaterial } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
import { FinalReview } from '../FinalReview'
import { ScenarioText } from '../ScenarioText'
import { SoloSide } from '../SoloSide'
import { SoloTimeline } from '../SoloTimeline'
import type { SoloAttemptView, SoloScenario } from '../soloView'
import { lookupText } from './selectedWords'
import { usePhone } from './usePhone'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), typedApi: jest.fn(), activityMaterialFile: jest.fn() }
})
jest.mock('./usePhone', () => ({ usePhone: jest.fn(() => false) }))

const scenario = { id: 's-1', index: 0, text: '一輛失控的電車沿著軌道衝過來，你想到效益主義。', answer: null } as unknown as SoloScenario
const attempt = {
  id: 't-1', state: 'talking', scenario_index: 0, display_name: '小安', scenarios: [scenario], available_actions: [],
  messages: [
    { id: 'm1', role: 'student', text: '我會拉桿。', scenario_index: 0 },
    { id: 'm2', role: 'tutor', text: '你重視後果，這叫效益主義嗎？小安，再說說看。', scenario_index: 0 },
    { id: 'm3', role: 'tutor', text: '那麼義務論呢？', scenario_index: 0 },
  ],
} as unknown as SoloAttemptView
const reader = { id: 'r-1', kind: 'link', display: 'reader', title: '補充', source: 'x.org', url: 'https://x.org', video_id: null, page_count: null, visible: true, readable: true } as ActivityMaterial
const found = {
  id: 'q-1', kind: 'terms', query: '效益主義', search_terms: '效益主義', outcome: 'results', counted: true, summary: '', digest: null,
  sources: [{ url: 'https://a.org', title: '百科', outlet: 'a.org', excerpt: '摘錄', translated_from: null }],
  material: null, suggestions: [], experts: [], glossary: [{ term: '效益主義', meaning: '看哪個選擇讓最多人過得好。', url: 'https://a.org' }], created_at: 1,
}

let list: Record<string, unknown>
let line: { left: number; top: number; width: number; height: number }

beforeAll(() => {
  // jsdom lays nothing out: every range is one line where `line` says.
  Range.prototype.getClientRects = () => [{ ...line, right: line.left + line.width, bottom: line.top + line.height }] as unknown as DOMRectList
})
beforeEach(async () => {
  await act(async () => { await applyLocale('zh-Hant') })
  jest.useFakeTimers()
  line = { left: 200, top: 300, width: 80, height: 20 }
  list = { limit: 20, used: 0, available: true, items: [] }
  jest.mocked(usePhone).mockReturnValue(false)
  jest.mocked(typedApi).mockReset().mockReturnValue(new Promise(() => undefined) as never)
  jest.mocked(api).mockReset().mockImplementation(async (path: string) => {
    if (path.endsWith('/searches')) return list
    if (path.endsWith('/reader')) return { id: 'r-1', title: '補充', url: 'https://x.org', fetched_at: 1, paragraphs: ['義務論看行為本身。', '德性論看人。'] }
    if (path.endsWith('/materials')) return { items: [reader] }
    throw new Error('unexpected ' + path)
  })
})
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  jest.useRealTimers()
})

function page({ ended = false, name = '小安', at = scenario, says = '', dock = null as HTMLElement | null } = {}) {
  return <SoloSide activityId="a-1" ended={ended} scenario={at} onTalk={jest.fn()} studentName={name} dockSlot={dock}>
    {(tabs, panel) => <main>
      <aside>{tabs}{panel}<ScenarioText key={at.id} scenario={at} /></aside>
      <h2>頁面標題文字</h2>
      <p {...lookupText} data-testid="long">{'字'.repeat(201)}</p>
      <p {...lookupText} data-testid="says">{says}</p>
      <SoloTimeline view={attempt} />
      <label>回答<textarea defaultValue="打到一半的字" /></label>
    </main>}
  </SoloSide>
}
async function show(options = {}) {
  const view = render(page(options))
  await act(async () => { await Promise.resolve() })
  return view
}

/** Selects `words` where they first appear in `element` (from there to the end of `until`'s text). */
async function select(element: Element, words: string, until?: Element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode() as Text
  while (!node.data.includes(words)) node = walker.nextNode() as Text
  const range = document.createRange()
  range.setStart(node, node.data.indexOf(words))
  if (until) range.setEnd(until, until.childNodes.length)
  else range.setEnd(node, node.data.indexOf(words) + words.length)
  await act(async () => {
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    jest.advanceTimersByTime(250)
  })
}
const tutor = () => screen.getByText(/你重視後果/)
const offered = () => screen.queryByRole('button', { name: /^查「/ })

test.each([
  ['what Socrates says', () => tutor()],
  ['the scenario', () => screen.getByText(/一輛失控/)],
])('words selected in %s can be looked up; selecting sends nothing', async (_, where) => {
  await show()
  await select(where(), '效益主義')
  expect(offered()).toHaveAccessibleName('查「效益主義」')
  expect(typedApi).not.toHaveBeenCalled()
})

test('a translated scenario: the translation and the original can be looked up, the line about them cannot', async () => {
  await show({ at: { ...scenario, original_text: 'The trolley problem.', original_lang: 'en', text_lang: 'zh-Hant', translation_origin: 'ai' } as SoloScenario })
  await select(screen.getByText(/一輛失控/), '效益主義')
  expect(offered()).not.toBeNull()
  await select(screen.getByText('機器翻譯'), '翻譯')
  expect(offered()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '看原文' }))
  await select(screen.getByText('The trolley problem.'), 'trolley problem')
  expect(offered()).toHaveAccessibleName('查「trolley problem」')
})

test('the final summary and 再聊聊 can be looked up; the student’s own words in them cannot', async () => {
  const done = {
    ...attempt, state: 'talking_after_summary', final_status: 'confirmed',
    final_summary: {
      points: [{ text: '你重視整體福祉。', sources: [{ message_id: 'm1', start: 0, quote: '我會拉桿' }] }],
      trajectory: [{ position: '先救多數人', shift_reason: '', sources: [] }],
      final_position: '你接受結果論。', reasoning_style: '你常從後果判斷。', open_question: '',
    },
    messages: [
      { id: 'a1', role: 'student', text: '那康德呢？', scenario_index: 0, after_summary: true },
      { id: 'a2', role: 'tutor', text: '康德談的是定言令式。', scenario_index: 0, after_summary: true },
    ],
  } as unknown as SoloAttemptView
  render(<SoloSide activityId="a-1" ended={false} scenario={scenario} onTalk={jest.fn()} studentName="小安">
    {() => <MemoryRouter><FinalReview view={done} pending={false} perform={jest.fn()} /></MemoryRouter>}
  </SoloSide>)
  await act(async () => { await Promise.resolve() })
  for (const [text, words] of [['你重視整體福祉。', '整體福祉'], ['先救多數人', '多數人'], ['你接受結果論。', '結果論'], ['康德談的是定言令式。', '定言令式']]) {
    await select(screen.getByText(text), words)
    expect(offered()).toHaveAccessibleName(`查「${words}」`)
  }
  for (const [text, words] of [[/我會拉桿/, '拉桿'], ['那康德呢？', '康德']] as const) {
    await select(screen.getByText(text), words)
    expect(offered()).toBeNull()
  }
})

test('words in a material shown as text can be looked up, across its paragraphs too', async () => {
  await show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(await screen.findByRole('button', { name: /補充/ }))
  const first = await screen.findByText('義務論看行為本身。')
  await select(first, '義務論')
  expect(offered()).toHaveAccessibleName('查「義務論」')
  await select(first, '行為本身。', screen.getByText('德性論看人。'))
  expect(offered()).not.toBeNull()
})

test('pressing it searches those words once as 名詞解釋, in 查一查, and shows the result', async () => {
  let answer: (value: unknown) => void = () => undefined
  jest.mocked(typedApi).mockReturnValue(new Promise(resolve => { answer = resolve }) as never)
  await show()
  await select(tutor(), '效益主義')
  const button = offered()!
  act(() => { button.click(); button.click() })
  expect(typedApi).toHaveBeenCalledTimes(1)
  expect(typedApi).toHaveBeenCalledWith('/solo/activities/{activity_id}/searches', 'POST', expect.objectContaining({
    path: { activity_id: 'a-1' }, body: { kind: 'terms', query: '效益主義', after: null },
  }))
  expect(offered()).toBeNull()
  expect(screen.getByRole('tab', { name: /查一查/ })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tab', { name: /查一查/ })).toHaveFocus()
  expect(screen.getByRole('status')).toHaveTextContent('查「效益主義」')
  expect(screen.getByRole('searchbox')).toHaveValue('')
  // One at a time: nothing is offered while that search runs.
  await select(tutor(), '後果')
  expect(offered()).toBeNull()
  await act(async () => { answer(found) })
  expect(screen.getByText('看哪個選擇讓最多人過得好。')).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '回答' })).toHaveValue('打到一半的字')
})

test.each([[false, 'found'], [false, 'failed'], [false, 'cancelled'], [true, 'found'], [true, 'failed'], [true, 'cancelled']] as const)(
  'words typed in 查一查 and not sent yet are kept through a look-up (phone %s, %s)', async (phone, outcome) => {
    jest.mocked(usePhone).mockReturnValue(phone)
    let finish: () => void = () => undefined
    jest.mocked(typedApi).mockReturnValue(new Promise((resolve, reject) => {
      finish = () => outcome === 'failed' ? reject(new ApiError(502, 'SOLO_SEARCH_FAILED')) : resolve(found)
    }) as never)
    const dock = document.body.appendChild(document.createElement('div'))
    render(page({ dock }))
    await act(async () => { await Promise.resolve() })
    if (phone) fireEvent.click(screen.getByRole('button', { name: /查一查/ }))
    else fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: '自駕車撞人誰負責' } })
    if (phone) fireEvent.click(screen.getByRole('button', { name: '關閉' }))
    else fireEvent.click(screen.getByRole('tab', { name: '情境' }))
    await select(tutor(), '效益主義')
    fireEvent.click(offered()!)
    // Which words are being looked up is said beside the spinner; the box is the student's own.
    expect(screen.getByRole('status')).toHaveTextContent('查「效益主義」')
    expect(screen.getByRole('searchbox')).toHaveValue('自駕車撞人誰負責')
    if (outcome === 'cancelled') fireEvent.click(screen.getByRole('button', { name: '取消' }))
    else await act(async () => { finish() })
    if (outcome === 'found') fireEvent.click(screen.getByRole('button', { name: '回到查一查' }))
    if (outcome === 'failed') expect(screen.getByRole('alert')).toHaveTextContent('你剛才打的字還在')
    expect(screen.getByRole('searchbox')).toHaveValue('自駕車撞人誰負責')
    dock.remove()
  })

test('a failed look-up does not say the typed words are kept when there are none', async () => {
  jest.mocked(typedApi).mockRejectedValue(new ApiError(502, 'SOLO_SEARCH_FAILED'))
  await show()
  await select(tutor(), '效益主義')
  await act(async () => { offered()!.click() })
  expect(screen.getByRole('alert')).toHaveTextContent('網路搜尋暫時沒有回應')
  expect(screen.getByRole('alert')).not.toHaveTextContent('打的字還在')
})

test('a long selection is shortened on the button only: its name and the search keep every word', async () => {
  await show()
  await select(tutor(), '你重視後果，這叫效益主義嗎？')
  expect(offered()).toHaveTextContent('查「你重視後果，這叫效益…」')
  expect(offered()).toHaveAccessibleName('查「你重視後果，這叫效益主義嗎？」')
  fireEvent.click(offered()!)
  expect(jest.mocked(typedApi).mock.calls[0][2]).toMatchObject({ body: { query: '你重視後果，這叫效益主義嗎？' } })
})

test('200 characters can be looked up, 201 cannot: nothing is cut', async () => {
  await show()
  await select(screen.getByTestId('long'), '字'.repeat(201))
  expect(offered()).toBeNull()
  await select(screen.getByTestId('long'), '字'.repeat(200))
  expect(offered()).not.toBeNull()
})

test.each([
  ['only punctuation', () => [tutor(), '，']],
  ['the student’s own message', () => [screen.getByText('我會拉桿。'), '拉桿']],
  ['a page title', () => [screen.getByText('頁面標題文字'), '標題']],
  ['a button or tab', () => [screen.getAllByRole('tab')[0], '情境']],
  ['the student’s name', () => [tutor(), '小安']],
  ['words that hold the name', () => [tutor(), '小安，再說']],
  ['two messages', () => [tutor(), '效益主義', screen.getByText('那麼義務論呢？')]],
])('nothing is offered for %s', async (_, where) => {
  await show()
  await select(...(where() as [Element, string, Element?]))
  expect(offered()).toBeNull()
})

test.each([
  // Part of the name where it is written, cut anywhere
  ['王小明', '王小明，先讀一讀。', '小明，先讀'],
  ['王小明', '王小明，先讀一讀。', '明，先讀'],
  ['王小明', '請王小明先讀。', '請王'],
  ['王小明', '請王小明先讀。', '明先讀'],
  ['John Smith', 'John Smith，先讀一讀。', 'Smith，先讀一讀'],
  ['John Smith', 'Read this, John Smith.', 'this, John Sm'],
  ['John Smith', 'John Smith, read this.', 'ith, read this'],
  // The given name or the surname on its own
  ['王小明', '小明，先讀一讀。', '小明，先讀'],
  ['王小明', '我懂小明你的意思。', '明你的意思'],
  ['王小明', '王，你怎麼看？', '王，你怎麼看'],
  ['王小明', '你好王同學，你怎麼看？', '你好王'],
  ['王明', '明，你怎麼看？', '明，你怎麼看'],
  ['歐陽小明', '歐陽同學怎麼看？', '歐陽同學'],
  ['王 小明', '王小明，先讀。', '王小明'],
  ['John Smith', 'So John thinks lives matter.', 'John thinks'],
  ['John Smith', 'That is Smith’s view.', 'Smith’s view'],
  ['John Smith', 'JOHN thinks so.', 'JOHN thinks'],
  ['John Smith', 'john smith thinks so.', 'smith thinks'],
  ['Jean-Luc O’Brien', 'Luc, read this.', 'Luc, read'],
  ['José Núñez', 'Jose\u0301, lee esto.', 'lee', true],
  ['José Núñez', 'Jose\u0301, lee esto.', 'Jose\u0301, lee'],
  ['王小明 John', 'John 覺得呢？', 'John 覺得'],
  // The same letters in other words
  ['John Smith', 'Is it right to pull it?', 'it', true],
  ['John Smith', 'The blacksmith met Johnson.', 'blacksmith met Johnson', true],
  ['Will Smith', 'You will see the difference.', 'will see', true],
  ['Al', 'Although it is hard', 'Although', true],
  ['王小明', '國王的權力從哪裡來？', '國王', true],
  ['王小明', '國王的權力從哪裡來？', '國王的權力', true],
  ['王小明', '大、中、小三種傷害。', '大、中、小三種', true],
  ['王小明', '明天再說明理由。', '說明理由', true],
  ['王小明', '王小明，效益主義是什麼？', '效益主義', true],
] as const)('for %s in “%s”, “%s” is offered only when it holds no part of the name', async (name, says, words, allowed = false) => {
  await show({ name, says })
  await select(screen.getByTestId('says'), words)
  if (allowed) expect(offered()).not.toBeNull()
  else expect(offered()).toBeNull()
})

test('the name is checked again when the button is pressed: one that came meanwhile is not sent', async () => {
  const view = await show({ name: '', says: '王小明，先讀一讀。' })
  await select(screen.getByTestId('says'), '小明，先讀')
  const button = offered()!
  view.rerender(page({ name: '王小明', says: '王小明，先讀一讀。' }))
  fireEvent.click(button)
  expect(typedApi).not.toHaveBeenCalled()
  expect(offered()).toBeNull()
})

test('a triple click, which ends at the start of the next block, still counts as one message', async () => {
  await show({ name: '阿德' })
  const range = document.createRange()
  range.setStart(tutor().firstChild!, 0)
  range.setEnd(screen.getByText('那麼義務論呢？').closest('article')!, 0)
  await act(async () => {
    window.getSelection()!.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
    jest.advanceTimersByTime(250)
  })
  expect(offered()).toHaveAccessibleName('查「你重視後果，這叫效益主義嗎？小安，再說說看。」')
})

test.each([
  ['the activity has ended', { ended: true }, {}],
  ['every search is used up', {}, { used: 20 }],
  ['the AI cannot search', {}, { available: false }],
])('nothing is offered when %s', async (_, options, state) => {
  Object.assign(list, state)
  await show(options)
  await select(tutor(), '效益主義')
  expect(offered()).toBeNull()
})

test('a search refused because the activity ended says so, and nothing more is offered', async () => {
  jest.mocked(typedApi).mockRejectedValue(new ApiError(409, 'ACTIVITY_ENDED'))
  await show()
  await select(tutor(), '效益主義')
  await act(async () => { offered()!.click() })
  await waitFor(() => expect(screen.getByRole('tabpanel')).toHaveTextContent('「查一查」已經關閉'))
  await select(tutor(), '後果')
  expect(offered()).toBeNull()
})

test('Tab goes to the button; Esc puts it away and leaves the selection to copy', async () => {
  await show()
  await select(tutor(), '效益主義')
  fireEvent.keyDown(document.body, { key: 'Tab' })
  expect(offered()).toHaveFocus()
  fireEvent.keyDown(offered()!, { key: 'Escape' })
  expect(offered()).toBeNull()
  expect(window.getSelection()!.toString()).toBe('效益主義')
})

test('it goes away when the selection does, and when the scenario changes', async () => {
  const view = await show()
  await select(tutor(), '效益主義')
  await act(async () => {
    window.getSelection()!.removeAllRanges()
    document.dispatchEvent(new Event('selectionchange'))
  })
  expect(offered()).toBeNull()
  await select(screen.getByText(/一輛失控/), '效益主義')
  expect(offered()).not.toBeNull()
  view.rerender(page({ at: { ...scenario, id: 's-2', index: 1, text: '換了一個情境。' } }))
  expect(offered()).toBeNull()
})

test('it follows the words when they scroll and hides while they are out of view', async () => {
  await show()
  await select(tutor(), '效益主義')
  const top = parseFloat(offered()!.style.top)
  const scroll = (to: number) => act(async () => {
    line.top = to
    fireEvent.scroll(window)
    jest.advanceTimersByTime(50)
  })
  await scroll(200)
  expect(parseFloat(offered()!.style.top)).toBe(top - 100)
  await scroll(-200)
  expect(offered()).toBeNull()
  await scroll(300)
  expect(parseFloat(offered()!.style.top)).toBe(top)
})

test('on a phone 查一查 opens over the dialogue, and closing it brings back the half-written answer', async () => {
  jest.mocked(usePhone).mockReturnValue(true)
  await show()
  await select(tutor(), '效益主義')
  fireEvent.click(offered()!)
  expect(screen.getByRole('dialog')).toHaveTextContent('查一查')
  // No keyboard over the answer: focus is on the tab, not in the box.
  expect(screen.getByRole('searchbox')).not.toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: '關閉' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '回答' })).toHaveValue('打到一半的字')
})

test.each([
  ['zh-Hans', '查“效益主義”'], ['en', 'Look up “效益主義”'], ['es', 'Buscar «效益主義»'],
] as const)('the button is in the student’s language (%s)', async (locale, name) => {
  await act(async () => { await applyLocale(locale) })
  await show()
  await select(tutor(), '效益主義')
  expect(screen.getByRole('button', { name })).toBeInTheDocument()
})
