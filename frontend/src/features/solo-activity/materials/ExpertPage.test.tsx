import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { api, ApiError, typedApi } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
import type { SoloScenario } from '../soloView'
import { SoloSide } from '../SoloSide'
import { usePhone } from './usePhone'
import { useSoloSearch, type SoloSearch } from './useSoloSearch'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), typedApi: jest.fn(), activityMaterialFile: jest.fn() }
})
jest.mock('./usePhone', () => ({ usePhone: jest.fn(() => false) }))

const PAGE_PATH = '/solo/activities/{activity_id}/searches/{search_id}/{listed}/{position}/page'
const FOOT = { name: '芙特', identity: '哲學家', view: '區分做與讓它發生。', url: 'https://zh.wikipedia.org/zh-tw/%E9%9B%BB', outlet: 'zh.wikipedia.org', title: '電車難題' }
const OTHER = { name: '某位教授', identity: '倫理學者', view: '救多數人。', url: 'https://www.cna.com.tw/news/2', outlet: '中央社', title: '專訪' }
const SEARCH = { id: 'q-1', kind: 'experts', query: '', search_terms: '', outcome: 'results', counted: true, summary: '', sources: [], material: null, suggestions: [], experts: [FOOT, OTHER], glossary: [], created_at: 1 }
const EMBED = { url: FOOT.url, title: FOOT.title, outlet: FOOT.outlet, display: 'embed', frame_url: `${FOOT.url}?useformat=mobile`, video_id: null, paragraphs: ['第一段。', '第二段。'] }

/** Every other kind of search: its results are under 網路上找到的 */
const TERMS = {
  ...SEARCH, id: 'q-9', kind: 'terms', experts: [],
  glossary: [{ term: '效益主義', meaning: '看一件事讓多少人過得更好。', url: FOOT.url }],
  sources: [
    { url: OTHER.url, title: '專訪', outlet: '中央社', excerpt: '救多數人。', translated_from: null },
    { url: FOOT.url, title: FOOT.title, outlet: FOOT.outlet, excerpt: '', translated_from: null },
  ],
}

beforeAll(() => { void applyLocale('zh-Hant') })
beforeEach(() => {
  jest.mocked(usePhone).mockReturnValue(false)
  jest.mocked(typedApi).mockReset()
  jest.mocked(api).mockImplementation(async (path: string) => path.endsWith('/searches')
    ? { limit: 20, used: 1, available: true, items: [SEARCH] }
    : { items: [] })
})

function serve(...answers: unknown[]) {
  for (const answer of answers) {
    if (answer instanceof Error) jest.mocked(typedApi).mockRejectedValueOnce(answer as never)
    else jest.mocked(typedApi).mockResolvedValueOnce(answer as never)
  }
}

/** The page as the student has it: the column that scrolls, and an answer half typed. */
function Dialogue() {
  const [draft, setDraft] = useState('')
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return <>
    <SoloSide activityId="a-1" ended={false} scenario={{ id: 's-1', index: 0, text: '情境', answer: null } as unknown as SoloScenario} onTalk={jest.fn()} dockSlot={slot}>
      {(tabs, panel) => <aside data-testid="column" style={{ overflowY: 'auto' }}>{tabs}{panel}</aside>}
    </SoloSide>
    <div ref={setSlot} />
    <textarea aria-label="回答" value={draft} onChange={event => setDraft(event.target.value)} />
  </>
}

async function results() {
  render(<Dialogue />)
  fireEvent.change(screen.getByLabelText('回答'), { target: { value: '我覺得應該' } })
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  fireEvent.click(await screen.findByRole('button', { name: /專家怎麼說.*2 筆/ }))
  return screen.findByRole('button', { name: /芙特/ })
}

test('a card opens its page in the same column, in a frame that cannot move the page around it', async () => {
  const card = await results()
  serve(EMBED)
  fireEvent.click(card)
  expect(screen.getByRole('status')).toHaveTextContent('正在打開網頁…')
  const frame = await screen.findByTitle('網頁：電車難題')
  expect(typedApi).toHaveBeenCalledWith(PAGE_PATH, 'GET', expect.objectContaining({ path: { activity_id: 'a-1', search_id: 'q-1', listed: 'experts', position: 0 } }))
  expect(frame).toHaveAttribute('src', EMBED.frame_url)
  expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer')
  expect(frame.getAttribute('sandbox')?.split(' ').sort()).toEqual(['allow-forms', 'allow-same-origin', 'allow-scripts'])
  expect(screen.getByText('zh.wikipedia.org', { selector: 'span:not([hidden] *)' })).toBeVisible()
  expect(screen.getByRole('link', { name: '開原網頁' })).toHaveAttribute('href', FOOT.url)
  fireEvent.load(frame)
  expect(screen.queryByText('正在打開網頁…')).not.toBeInTheDocument()
})

test('返回 brings back the results where they were, the focus on the card, and what was typed', async () => {
  const card = await results()
  const column = screen.getByTestId('column')
  column.scrollTop = 240
  serve(EMBED)
  fireEvent.click(card)
  const back = screen.getByRole('button', { name: '回到專家怎麼說' })
  expect(back).toHaveFocus()
  expect(screen.queryByRole('button', { name: /芙特/ })).not.toBeInTheDocument()
  await screen.findByTitle('網頁：電車難題')
  column.scrollTop = 0
  fireEvent.click(back)
  expect(screen.getByRole('button', { name: /芙特/ })).toHaveFocus()
  expect(screen.getByRole('button', { name: /某位教授/ })).toBeVisible()
  expect(column.scrollTop).toBe(240)
  expect(screen.queryByTitle('網頁：電車難題')).not.toBeInTheDocument()
  expect(screen.getByLabelText('回答')).toHaveValue('我覺得應該')
})

test('the page is still open after a switch of tabs, and takes no focus then', async () => {
  const card = await results()
  serve(EMBED, EMBED)
  fireEvent.click(card)
  await screen.findByTitle('網頁：電車難題')
  fireEvent.click(screen.getByRole('tab', { name: '情境' }))
  const tab = screen.getByRole('tab', { name: /查一查/ })
  tab.focus()
  fireEvent.click(tab)
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
  expect(tab).toHaveFocus()
  fireEvent.click(screen.getByRole('button', { name: '回到專家怎麼說' }))
  expect(screen.getByRole('button', { name: /芙特/ })).toHaveFocus()
})

test('a blank frame can be read as text, and back', async () => {
  const card = await results()
  serve(EMBED)
  fireEvent.click(card)
  await screen.findByTitle('網頁：電車難題')
  fireEvent.click(screen.getByRole('button', { name: '閱讀模式' }))
  expect(screen.getByRole('region', { name: '閱讀模式' })).toHaveTextContent('第一段。第二段。')
  expect(screen.queryByTitle('網頁：電車難題')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '原版面' }))
  expect(screen.getByTitle('網頁：電車難題')).toBeInTheDocument()
})

test('a site that refuses frames is shown as plain text, never as HTML', async () => {
  const card = await results()
  serve({ ...EMBED, display: 'reader', frame_url: null, paragraphs: ['<img src=x onerror=alert(1)>'] })
  fireEvent.click(card)
  const text = await screen.findByRole('region', { name: '閱讀模式' })
  expect(text).toHaveTextContent('<img src=x onerror=alert(1)>')
  expect(text.querySelector('img')).toBeNull()
  expect(screen.queryByRole('button', { name: '原版面' })).not.toBeInTheDocument()
})

test('a page that cannot be shown says so and keeps the way out', async () => {
  const card = await results()
  serve({ ...EMBED, display: 'none', frame_url: null, paragraphs: [] }, EMBED)
  fireEvent.click(card)
  expect(await screen.findByText('這個網站不能在這裡開')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '開原網頁' })).toHaveAttribute('target', '_blank')
  // It may only have been slow just now.
  fireEvent.click(screen.getByRole('button', { name: '再試一次' }))
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
})

test('a video plays in YouTube’s player', async () => {
  const card = await results()
  serve({ ...EMBED, display: 'youtube', frame_url: null, video_id: 'kBdfcR-8hEY', paragraphs: [] })
  fireEvent.click(card)
  expect(await screen.findByTitle('YouTube 影片：電車難題')).toHaveAttribute('src', expect.stringContaining('youtube-nocookie.com/embed/kBdfcR-8hEY'))
})

test('a failure says what happened and can be tried again', async () => {
  const card = await results()
  serve(new Error('offline'), new ApiError(429, 'RATE_LIMITED'), EMBED)
  fireEvent.click(card)
  expect(await screen.findByRole('alert')).toHaveTextContent('這個網頁暫時打不開。')
  fireEvent.click(screen.getByRole('button', { name: '再試一次' }))
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/頻繁|稍/))
  fireEvent.click(screen.getByRole('button', { name: '再試一次' }))
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
})

test('on a phone the page takes the whole sheet, and is still there when the sheet opens again', async () => {
  jest.mocked(usePhone).mockReturnValue(true)
  render(<Dialogue />)
  fireEvent.click(await screen.findByRole('button', { name: '查一查' }))
  fireEvent.click(await screen.findByRole('button', { name: /專家怎麼說.*2 筆/ }))
  serve(EMBED, EMBED)
  fireEvent.click(await screen.findByRole('button', { name: /芙特/ }))
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '縮回半高' })).toBeInTheDocument()
  // Tab stays inside the sheet: the results hidden behind the page are not in the way.
  const handle = screen.getByRole('button', { name: '縮回半高' })
  handle.focus()
  fireEvent.keyDown(handle, { key: 'Tab', shiftKey: true })
  expect(screen.getByTitle('網頁：電車難題')).toHaveFocus()
  act(() => { fireEvent.keyDown(document, { key: 'Escape' }) })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '查一查' }))
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
})

async function opened() {
  const card = await results()
  serve(EMBED)
  fireEvent.click(card)
  return screen.findByTitle('網頁：電車難題')
}

test('the browser’s back closes the page like 返回, and stays on the dialogue', async () => {
  await opened()
  await waitFor(() => expect(history.state).toHaveProperty('foundPage'))
  act(() => history.back())
  expect(await screen.findByRole('button', { name: /芙特/ })).toHaveFocus()
  expect(screen.queryByTitle('網頁：電車難題')).not.toBeInTheDocument()
  expect(history.state ?? {}).not.toHaveProperty('foundPage')
  expect(screen.getByLabelText('回答')).toHaveValue('我覺得應該')
})

test('返回 takes its history entry away, so the next back is not a dead one', async () => {
  await opened()
  await waitFor(() => expect(history.state).toHaveProperty('foundPage'))
  fireEvent.click(screen.getByRole('button', { name: '回到專家怎麼說' }))
  // Opened again before the browser has stepped back: that page stays open.
  serve(EMBED)
  fireEvent.click(screen.getByRole('button', { name: /芙特/ }))
  await screen.findByTitle('網頁：電車難題')
  await waitFor(() => expect(history.state).toHaveProperty('foundPage'))
  expect(screen.getByTitle('網頁：電車難題')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '回到專家怎麼說' }))
  await waitFor(() => expect(history.state ?? {}).not.toHaveProperty('foundPage'))
})

test('going on to another page with a found page open is not undone', async () => {
  await opened()
  await waitFor(() => expect(history.state).toHaveProperty('foundPage'))
  const back = jest.spyOn(history, 'back')
  history.pushState({ key: 'next' }, '', '/courses')
  cleanup()
  expect(back).not.toHaveBeenCalled()
  expect(location.pathname).toBe('/courses')
  back.mockRestore()
  history.replaceState(null, '', '/')
})

test('closing the page while it loads stops the request', async () => {
  const card = await results()
  jest.mocked(typedApi).mockReturnValueOnce(new Promise(() => undefined) as never)
  fireEvent.click(card)
  const signal = (jest.mocked(typedApi).mock.calls[0][2] as unknown as { signal: AbortSignal }).signal
  expect(signal.aborted).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '回到專家怎麼說' }))
  expect(signal.aborted).toBe(true)
})

test('another search, or another record, closes the page being read', async () => {
  const { result } = renderHook(() => useSoloSearch('a-1'))
  const search = SEARCH as unknown as SoloSearch
  const read = () => act(() => result.current.openFound(search, 'experts', 0, 0))
  read()
  expect(result.current.page).toMatchObject({ url: FOOT.url })
  await act(async () => result.current.show({ ...search, id: 'q-2' }))
  expect(result.current.page).toBeNull()
  read()
  expect(result.current.page).not.toBeNull()
  serve(SEARCH)
  await act(async () => result.current.run({ kind: 'terms', query: '效益主義' }))
  expect(result.current.page).toBeNull()
})

test('an ended activity says so, with nothing to try again', async () => {
  const card = await results()
  serve(new ApiError(409, 'ACTIVITY_ENDED'))
  fireEvent.click(card)
  expect(await screen.findByRole('alert')).toHaveTextContent('活動已結束')
  expect(screen.queryByRole('button', { name: '再試一次' })).not.toBeInTheDocument()
})

test('a refused frame has a way to the text under it', async () => {
  await opened()
  expect(screen.getByText('看不到內容的話，改用「閱讀模式」。')).toBeInTheDocument()
})

test('on a phone 老師的資料 opens at half height while a found page is open in 查一查', async () => {
  jest.mocked(usePhone).mockReturnValue(true)
  render(<Dialogue />)
  fireEvent.click(await screen.findByRole('button', { name: '查一查' }))
  fireEvent.click(await screen.findByRole('button', { name: /專家怎麼說.*2 筆/ }))
  serve(EMBED)
  fireEvent.click(await screen.findByRole('button', { name: /芙特/ }))
  await screen.findByTitle('網頁：電車難題')
  act(() => { fireEvent.keyDown(document, { key: 'Escape' }) })
  fireEvent.click(screen.getByRole('button', { name: '老師的資料' }))
  expect(screen.getByRole('button', { name: '拉高到全螢幕' })).toBeInTheDocument()
})

test.each(['free', 'news', 'opposing', 'terms'])('a web result of a %s search opens in the same column and goes back to where it was', async kind => {
  jest.mocked(api).mockImplementation(async (path: string) => path.endsWith('/searches')
    ? { limit: 20, used: 1, available: true, items: [{ ...TERMS, kind, query: '電車' }] }
    : { items: [] })
  render(<Dialogue />)
  fireEvent.change(screen.getByLabelText('回答'), { target: { value: '我覺得應該' } })
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  fireEvent.click(await screen.findByRole('button', { name: /電車.*2 筆/ }))
  const card = await screen.findByRole('button', { name: /電車難題.*在這裡看/ })
  expect(card).toHaveTextContent('這個網頁沒有可顯示的摘錄，請點「在這裡看」閱讀。')
  // Nothing in the results leaves the page.
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  const column = screen.getByTestId('column')
  column.scrollTop = 240
  serve(EMBED)
  fireEvent.click(card)
  expect(await screen.findByTitle('網頁：電車難題')).toHaveAttribute('src', EMBED.frame_url)
  expect(typedApi).toHaveBeenCalledWith(PAGE_PATH, 'GET', expect.objectContaining({ path: { activity_id: 'a-1', search_id: 'q-9', listed: 'sources', position: 1 } }))
  expect(screen.getByRole('link', { name: '開原網頁' })).toHaveAttribute('href', FOOT.url)
  column.scrollTop = 0
  fireEvent.click(screen.getByRole('button', { name: '回到查詢結果' }))
  expect(screen.getByRole('button', { name: /電車難題.*在這裡看/ })).toHaveFocus()
  expect(column.scrollTop).toBe(240)
  expect(screen.getByLabelText('回答')).toHaveValue('我覺得應該')
})

test('on a phone the back button closes a web result, and the results are there again', async () => {
  jest.mocked(usePhone).mockReturnValue(true)
  jest.mocked(api).mockImplementation(async (path: string) => path.endsWith('/searches')
    ? { limit: 20, used: 1, available: true, items: [TERMS] }
    : { items: [] })
  render(<Dialogue />)
  fireEvent.click(await screen.findByRole('button', { name: '查一查' }))
  fireEvent.click(await screen.findByRole('button', { name: /2 筆/ }))
  serve(EMBED)
  fireEvent.click(await screen.findByRole('button', { name: /電車難題.*在這裡看/ }))
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
  await waitFor(() => expect(history.state).toHaveProperty('foundPage'))
  act(() => history.back())
  expect(await screen.findByRole('button', { name: /電車難題.*在這裡看/ })).toHaveFocus()
  expect(screen.queryByTitle('網頁：電車難題')).not.toBeInTheDocument()
})

test('a result of a follow-up opens in the same column too', async () => {
  jest.mocked(api).mockImplementation(async (path: string) => path.endsWith('/searches')
    ? { limit: 20, used: 1, available: true, items: [TERMS] }
    : { items: [] })
  render(<Dialogue />)
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  fireEvent.click(await screen.findByRole('button', { name: /2 筆/ }))
  serve({ ...TERMS, id: 'q-10', kind: 'free', query: '還有呢' }, EMBED)
  fireEvent.change(await screen.findByLabelText('追問一句'), { target: { value: '還有呢' } })
  fireEvent.submit(screen.getByLabelText('追問一句'))
  expect(await screen.findByRole('button', { name: '修改查詢' })).toHaveTextContent('還有呢')
  fireEvent.click(screen.getByRole('button', { name: /電車難題.*在這裡看/ }))
  expect(await screen.findByTitle('網頁：電車難題')).toBeInTheDocument()
  expect(typedApi).toHaveBeenLastCalledWith(PAGE_PATH, 'GET', expect.objectContaining({ path: { activity_id: 'a-1', search_id: 'q-10', listed: 'sources', position: 1 } }))
})

test('a result whose title was translated opens the page it was translated from', async () => {
  const source = { url: 'https://en.wikipedia.org/wiki/Trolley_problem', title: '電車問題（譯名）', outlet: 'en.wikipedia.org', excerpt: '譯文', translated_from: 'en' }
  jest.mocked(api).mockImplementation(async (path: string) => path.endsWith('/searches')
    ? { limit: 20, used: 1, available: true, items: [{ ...TERMS, kind: 'news', sources: [...TERMS.sources, source] }] }
    : { items: [] })
  render(<Dialogue />)
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  fireEvent.click(await screen.findByRole('button', { name: /3 筆/ }))
  serve({ ...EMBED, ...source, frame_url: source.url })
  fireEvent.click(await screen.findByRole('button', { name: /譯自英文.*譯名/ }))
  expect(await screen.findByTitle('網頁：電車問題（譯名）')).toHaveAttribute('src', source.url)
  expect(typedApi).toHaveBeenCalledWith(PAGE_PATH, 'GET', expect.objectContaining({ path: expect.objectContaining({ listed: 'sources', position: 2 }) }))
  expect(screen.getByRole('link', { name: '開原網頁' })).toHaveAttribute('href', source.url)
})

/** What was found before, once the server says the activity ended (this page has not heard it) */
function endedWith(item: unknown) {
  let reads = 0
  jest.mocked(api).mockImplementation(async (path: string) => path.endsWith('/searches')
    ? { limit: 20, used: 1, available: true, ended: reads++ > 0, items: [item] }
    : { items: [] })
}

test.each([
  ['terms', TERMS, /電車難題/, FOOT.url],
  ['news', { ...TERMS, kind: 'news' }, /專訪/, OTHER.url],
  ['experts', SEARCH, /芙特/, FOOT.url],
])('once the activity ended, an old %s result links straight to the original', async (_, item, name, url) => {
  endedWith(item)
  render(<Dialogue />)
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  fireEvent.click(await screen.findByRole('button', { name: /2 筆/ }))
  const link = await screen.findByRole('link', { name })
  expect(link).toHaveAttribute('href', url)
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(link).toHaveTextContent('開原網頁')
  // Nothing says it is read here, and nothing asks the server for the page or a new search.
  expect(screen.queryByText(/在這裡看/)).not.toBeInTheDocument()
  expect(screen.queryByLabelText('追問一句')).not.toBeInTheDocument()
  fireEvent.click(link)
  expect(typedApi).not.toHaveBeenCalled()
  // Back in 查一查: closed, with what was found still listed.
  fireEvent.click(screen.getByRole('button', { name: '回到查一查' }))
  expect(screen.getByText(/活動已結束/)).toBeInTheDocument()
  expect(screen.getByRole('searchbox')).toBeDisabled()
  expect(screen.getByRole('button', { name: /2 筆/ })).toBeInTheDocument()
})

test('a page refused because the activity just ended turns the results into links', async () => {
  const card = await results()
  serve(new ApiError(409, 'ACTIVITY_ENDED'))
  fireEvent.click(card)
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: '回到專家怎麼說' }))
  expect(screen.getByRole('link', { name: /芙特/ })).toHaveAttribute('href', FOOT.url)
  expect(screen.getByRole('link', { name: /芙特/ })).toHaveFocus()
})
