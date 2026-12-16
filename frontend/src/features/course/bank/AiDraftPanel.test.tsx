import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { ApiError, generateActivityDraft } from '../../../contract/classroomClient'
import { mockApi, renderAt } from '../../../testing/pageHarness'
import { ActivityEditorPage } from '../teach/editor/ActivityEditorPage'
import { memoryKV, setDraftBackend } from '../teach/editor/draftStorage'
import { DRAFT_LIMITS, normalizeUrl } from './AiDraftPanel'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn(), generateActivityDraft: jest.fn() }
})

const generate = jest.mocked(generateActivityDraft)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 0, available_actions: [],
}
const RESULT = {
  title: 'AI 幫你寫的作業，算是你的嗎？',
  scenario: '小安自己想好論點，再請 AI 寫成文章。有人說點子是他的；也有人說寫作才是要練的。你覺得這份作業算是小安的嗎？',
  sources: [
    { kind: 'file' as const, index: 0, name: '講義.pdf', url: null, outlet: null, ok: true, note: null },
    { kind: 'text' as const, index: 0, name: '某國中', url: null, outlet: null, ok: true, note: null },
  ],
  suggestion: null,
}

beforeEach(() => {
  let counter = 0
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { randomUUID: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}` } })
  setDraftBackend(memoryKV())
  generate.mockReset()
})
afterAll(() => setDraftBackend(null))

function openAi() {
  const calls = mockApi({ 'GET /courses/c-1?role=teacher': course, 'GET /solo/practice/bank': [] })
  renderAt('/teach/courses/c-1/activities/new', '/__none', null,
    <Route path="/teach/courses/:courseId/activities/new" element={<ActivityEditorPage />} />)
  return calls
}

async function aiTab() {
  fireEvent.click(await screen.findByRole('tab', { name: 'AI 出題' }))
  return screen.getByRole('tabpanel', { name: 'AI 出題' })
}

const nameField = () => screen.getByLabelText(/^活動名稱/)
const scenarioField = () => screen.getByLabelText(/^情境描述/)
const file = (name: string, size = 2048, type = 'application/pdf') => {
  const made = new File(['x'], name, { type })
  Object.defineProperty(made, 'size', { value: size })
  return made
}

function pasteText(panel: HTMLElement, text: string) {
  fireEvent.click(within(panel).getByRole('button', { name: /貼上文字/ }))
  fireEvent.change(within(panel).getByLabelText('要加入的文字'), { target: { value: text } })
  fireEvent.click(within(panel).getByRole('button', { name: '加入' }))
}

function drop(panel: HTMLElement, files: File[]) {
  fireEvent.drop(within(panel).getByTestId('ai-drop'), { dataTransfer: { files } })
}

test('the AI tab replaces 功能開發中: generate is off until something is added', async () => {
  openAi()
  const panel = await aiTab()
  expect(screen.queryByRole('heading', { name: '功能開發中' })).toBeNull()
  expect(within(panel).getByText('拖曳檔案到這裡，或選擇檔案上傳')).toBeInTheDocument()
  expect(within(panel).getByText('支援 PDF、Word、PPT、圖片和文字檔（.txt、.md）')).toBeInTheDocument()
  expect(within(panel).getByRole('button', { name: '生成題目' })).toBeDisabled()
  // The feedback button floats above the panel's footer instead of covering 生成題目.
  expect(within(panel).getByRole('button', { name: '生成題目' }).closest('[data-feedback-avoid]')).not.toBeNull()
})

test('files, texts and links share one list; each row can be removed', async () => {
  openAi()
  const panel = await aiTab()
  drop(panel, [file('學習倫理講義.pdf', 2.4 * 1024 * 1024)])
  pasteText(panel, '某國中近三成心得作業句型相似\n第二行')
  fireEvent.click(within(panel).getByRole('button', { name: /加入連結/ }))
  fireEvent.change(within(panel).getByLabelText('要加入的網址'), { target: { value: 'news.example.tw/ai-hw' } })
  fireEvent.click(within(panel).getByRole('button', { name: '加入' }))
  const list = within(panel).getByRole('list', { name: '已加入的資料' })
  const rows = within(list).getAllByRole('listitem')
  // 新增活動頁：PDF 和連結一加入就帶入給學生看的資料，貼上的文字只給 AI
  expect(rows.map(row => row.textContent)).toEqual(['學習倫理講義.pdf2.4 MB會帶入', '某國中近三成心得作業句型相似只給 AI', 'news.example.tw/ai-hw會帶入'])
  expect(within(panel).getByRole('button', { name: '生成題目' })).toBeEnabled()
  fireEvent.click(within(list).getByRole('button', { name: '移除「某國中近三成心得作業句型相似」' }))
  expect(within(list).getAllByRole('listitem')).toHaveLength(2)
  fireEvent.click(within(list).getByRole('button', { name: '移除「學習倫理講義.pdf」' }))
  fireEvent.click(within(list).getByRole('button', { name: '移除「news.example.tw/ai-hw」' }))
  expect(within(panel).queryByRole('list', { name: '已加入的資料' })).toBeNull()
  expect(within(panel).getByRole('button', { name: '生成題目' })).toBeDisabled()
})

test('cancel closes the composer without adding; an empty composer cannot add', async () => {
  openAi()
  const panel = await aiTab()
  fireEvent.click(within(panel).getByRole('button', { name: /貼上文字/ }))
  expect(within(panel).getByRole('button', { name: '加入' })).toBeDisabled()
  fireEvent.change(within(panel).getByLabelText('要加入的文字'), { target: { value: '還沒加' } })
  fireEvent.click(within(panel).getByRole('button', { name: '取消' }))
  expect(within(panel).queryByLabelText('要加入的文字')).toBeNull()
  expect(within(panel).queryByRole('list', { name: '已加入的資料' })).toBeNull()
})

test('a wrong format or a file over 20 MB is refused when it is dropped', async () => {
  openAi()
  const panel = await aiTab()
  drop(panel, [file('程式.exe', 10, 'application/octet-stream')])
  expect(within(panel).getByRole('alert')).toHaveTextContent('「程式.exe」的格式還不能讀，請用 PDF、Word、PPT、圖片或文字檔。')
  drop(panel, [file('錄影.pdf', 21 * 1024 * 1024)])
  expect(within(panel).getByRole('alert')).toHaveTextContent('「錄影.pdf」超過 20 MB，請換小一點的檔案。')
  expect(within(panel).queryByRole('list', { name: '已加入的資料' })).toBeNull()
  // A good file in the same drop is still added.
  drop(panel, [file('講義.docx', 1000), file('壞.exe', 1)])
  expect(within(panel).getAllByRole('listitem')).toHaveLength(1)
})

test('files over 60 MB together are refused on drop, one at a time', async () => {
  openAi()
  const panel = await aiTab()
  drop(panel, [file('一.pdf', 19 * 1024 * 1024), file('二.pdf', 19 * 1024 * 1024), file('三.pdf', 19 * 1024 * 1024)])
  expect(within(panel).getAllByRole('listitem')).toHaveLength(3)
  drop(panel, [file('四.pdf', 4 * 1024 * 1024)])
  expect(within(panel).getByRole('alert')).toHaveTextContent('加上「四.pdf」會超過 60 MB，請先移除一些檔案。')
  expect(within(panel).getAllByRole('listitem')).toHaveLength(3)
  // A smaller one still fits.
  drop(panel, [file('五.pdf', 2 * 1024 * 1024)])
  expect(within(panel).getAllByRole('listitem')).toHaveLength(4)
})

test('a material that was only partly read says how much on its row', async () => {
  openAi()
  const panel = await aiTab()
  drop(panel, [file('長講義.pdf')])
  pasteText(panel, '短的')
  generate.mockResolvedValue({
    ...RESULT,
    sources: [
      { ...RESULT.sources[0], note: 'truncated', chars: 12000 },
      { ...RESULT.sources[1], chars: 2 },
    ],
  })
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  const [long, short] = within(panel).getAllByRole('listitem')
  expect(within(long).getByText('只讀了前 12000 字')).toHaveAttribute('title', '太長了，只讀了前面一部分')
  expect(within(long).queryByText('2.0 KB')).toBeNull()
  expect(within(short).queryByText(/只讀了前/)).toBeNull()
})

test('a very long pasted text is sent only as far as the server reads it, plus one character', async () => {
  openAi()
  const panel = await aiTab()
  pasteText(panel, '長'.repeat(DRAFT_LIMITS.textChars + 500))
  generate.mockResolvedValue(RESULT)
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  expect(generate.mock.calls[0][1].texts[0]).toHaveLength(DRAFT_LIMITS.textChars + 1)
})

test('a link that is not a web address is not added', async () => {
  openAi()
  const panel = await aiTab()
  fireEvent.click(within(panel).getByRole('button', { name: /加入連結/ }))
  fireEvent.change(within(panel).getByLabelText('要加入的網址'), { target: { value: '不是網址' } })
  fireEvent.click(within(panel).getByRole('button', { name: '加入' }))
  expect(within(panel).getByRole('alert')).toHaveTextContent('請輸入完整的網址')
  expect(within(panel).queryByRole('list', { name: '已加入的資料' })).toBeNull()
})

test('generating sends every item, shows the reading state, then fills both empty fields', async () => {
  openAi()
  const panel = await aiTab()
  drop(panel, [file('講義.pdf')])
  pasteText(panel, '某國中')
  let answer: (value: typeof RESULT) => void = () => {}
  generate.mockImplementation(() => new Promise(resolve => { answer = resolve }))
  fireEvent.click(within(panel).getByRole('button', { name: '生成題目' }))
  expect(within(panel).getByRole('button', { name: '正在讀取 2 份資料…' })).toBeDisabled()
  expect(within(panel).queryByRole('button', { name: /^移除/ })).toBeNull()
  const [courseId, input] = generate.mock.calls[0]
  expect(courseId).toBe('c-1')
  expect(input.texts).toEqual(['某國中'])
  expect(input.urls).toEqual([])
  expect(input.files.map(f => f.name)).toEqual(['講義.pdf'])
  await act(async () => { answer(RESULT) })
  expect(nameField()).toHaveValue(RESULT.title)
  expect(scenarioField()).toHaveValue(RESULT.scenario)
  expect(nameField()).toHaveClass('editor-ai-filled')
  expect(within(panel).getByText('已填入左邊')).toBeInTheDocument()
  expect(within(panel).getByRole('button', { name: '重新生成' })).toBeEnabled()
  expect(within(panel).queryByRole('button', { name: '出處' })).toBeNull()
})

test('typed fields are only replaced after confirming; keep leaves them and offers to fill later', async () => {
  openAi()
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '語言模型與學校學習' } })
  const panel = await aiTab()
  pasteText(panel, '某國中')
  generate.mockResolvedValue(RESULT)
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  const dialog = screen.getByRole('dialog', { name: '要覆蓋目前的活動名稱和情境描述嗎？' })
  expect(within(dialog).getByText(RESULT.title)).toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: '保留原本的' }))
  expect(nameField()).toHaveValue('語言模型與學校學習')
  fireEvent.click(within(panel).getByRole('button', { name: '填入左邊' }))
  const again = screen.getByRole('dialog', { name: '要覆蓋目前的活動名稱和情境描述嗎？' })
  fireEvent.click(within(again).getByRole('button', { name: '覆蓋' }))
  expect(nameField()).toHaveValue(RESULT.title)
  expect(within(panel).getByText('已填入左邊')).toBeInTheDocument()
})

test('what the teacher types while generating is not overwritten without asking', async () => {
  openAi()
  const panel = await aiTab()
  pasteText(panel, '某國中')
  let answer: (value: typeof RESULT) => void = () => {}
  generate.mockImplementation(() => new Promise(resolve => { answer = resolve }))
  fireEvent.click(within(panel).getByRole('button', { name: '生成題目' }))
  // Both fields were empty when generating started; the teacher keeps writing meanwhile.
  fireEvent.change(nameField(), { target: { value: '自己先想的題目' } })
  await act(async () => { answer(RESULT) })
  expect(screen.getByRole('dialog', { name: '要覆蓋目前的活動名稱和情境描述嗎？' })).toBeInTheDocument()
  expect(nameField()).toHaveValue('自己先想的題目')
})

test('reports the search used are listed under 出處, and a suggestion is shown', async () => {
  openAi()
  const panel = await aiTab()
  pasteText(panel, 'AI 作業')
  generate.mockResolvedValue({
    ...RESULT,
    sources: [
      { kind: 'text', index: 0, name: 'AI 作業', url: null, outlet: null, ok: true, note: null },
      { kind: 'search', index: 0, name: 'AI 寫作業，學校怎麼辦？', url: 'https://www.twreporter.org/a/x', outlet: '報導者', ok: true, note: null },
    ],
    suggestion: '補一篇台灣的調查報導',
  })
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  fireEvent.click(within(panel).getByRole('button', { name: '出處' }))
  const link = within(within(panel).getByRole('list', { name: '題目用到的報導' })).getByRole('link')
  expect(link).toHaveAttribute('href', 'https://www.twreporter.org/a/x')
  expect(link).toHaveTextContent('報導者AI 寫作業，學校怎麼辦？')
  expect(within(panel).getByText('可以再補充：補一篇台灣的調查報導')).toBeInTheDocument()
})

test('a material that could not be read is marked on its row', async () => {
  openAi()
  const panel = await aiTab()
  drop(panel, [file('掃描.pdf')])
  pasteText(panel, '某國中')
  generate.mockResolvedValue({ ...RESULT, sources: [{ ...RESULT.sources[0], ok: false, note: 'scanned' }, RESULT.sources[1]] })
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  const [scan] = within(panel).getAllByRole('listitem')
  expect(within(scan).getByText('沒讀到')).toHaveAttribute('title', '這份 PDF 沒有文字，可能是掃描檔')
})

test.each([
  ['AI_DRAFT_UNREADABLE', 422, '這些資料都讀不到內容，請換一份再試。'],
  ['AI_DRAFT_FAILED', 502, '題目沒有生成成功，請稍後再試。'],
  ['AI_DRAFT_FILE_TOO_LARGE', 413, '檔案太大了：每個檔案最多 20 MB，全部加起來最多 60 MB。'],
  // 代理自己擋下的上傳（沒有代碼）
  [null, 413, '檔案太大了：每個檔案最多 20 MB，全部加起來最多 60 MB。'],
  // 後端自己的期限、代理的期限、Cloudflare 的期限：同一句
  ['AI_DRAFT_TIMEOUT', 504, '生成太久了，請少放一些資料或稍後再試。'],
  [null, 504, '生成太久了，請少放一些資料或稍後再試。'],
  [null, 524, '生成太久了，請少放一些資料或稍後再試。'],
])('%s (%s) shows one sentence and leaves the form alone', async (code, status, text) => {
  openAi()
  const panel = await aiTab()
  pasteText(panel, '某國中')
  generate.mockRejectedValue(new ApiError(status, code))
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  expect(within(panel).getByRole('alert')).toHaveTextContent(text)
  expect(nameField()).toHaveValue('')
  // The items stay, so the teacher can try again.
  expect(within(panel).getByRole('button', { name: '生成題目' })).toBeEnabled()
})

test('no AI connection: one line, the second half links to AI 連線設定', async () => {
  openAi()
  const panel = await aiTab()
  pasteText(panel, '某國中')
  generate.mockRejectedValue(new ApiError(424, 'AI_DRAFT_UNAVAILABLE'))
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  const alert = within(panel).getByRole('alert')
  // 跟「先試一次」同一種寫法：一句說明＋連結，「AI 連線設定」不重複
  expect(alert).toHaveTextContent(/^還沒有可用的 AI 連線。前往 AI 連線設定$/)
  expect(within(alert).getByRole('link', { name: '前往 AI 連線設定' })).toHaveAttribute('href', '/teach/ai-settings')
  expect(nameField()).toHaveValue('')
})

test('「先試一次」 waits while the AI is generating: leaving the page would drop the panel', async () => {
  openAi()
  fireEvent.change(await screen.findByLabelText(/^活動名稱/), { target: { value: '說謊救朋友' } })
  fireEvent.change(scenarioField(), { target: { value: '朋友請你幫他圓謊。' } })
  const trial = screen.getByRole('button', { name: /先試一次/ })
  expect(trial).toBeEnabled()
  const panel = await aiTab()
  pasteText(panel, '某國中')
  let finish: (value: typeof RESULT) => void = () => {}
  generate.mockReturnValue(new Promise(resolve => { finish = resolve }))
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '生成題目' })) })
  expect(screen.getByRole('button', { name: /先試一次/ })).toBeDisabled()
  await act(async () => { finish(RESULT) })
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '保留原本的' }))
  expect(screen.getByRole('button', { name: /先試一次/ })).toBeEnabled()
})

test('switching tabs keeps what was added', async () => {
  openAi()
  const panel = await aiTab()
  pasteText(panel, '某國中')
  fireEvent.click(screen.getByRole('tab', { name: '題庫推薦' }))
  fireEvent.click(screen.getByRole('tab', { name: 'AI 出題' }))
  await waitFor(() => expect(within(panel).getAllByRole('listitem')).toHaveLength(1))
})

test('web addresses are completed with https and must have a real host', () => {
  expect(normalizeUrl('news.example.tw/ai-hw')).toBe('https://news.example.tw/ai-hw')
  expect(normalizeUrl(' https://www.youtube.com/watch?v=x ')).toBe('https://www.youtube.com/watch?v=x')
  expect(normalizeUrl('ftp://example.org/file')).toBeNull()
  expect(normalizeUrl('javascript:alert(1)')).toBeNull()
  expect(normalizeUrl('localhost')).toBeNull()
  expect(normalizeUrl('two words')).toBeNull()
})
