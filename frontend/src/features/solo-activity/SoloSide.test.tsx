import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { activityMaterialFile, api, ApiError, typedApi, type ActivityMaterial } from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { loadPdf } from './materials/pdfLoader'
import { usePhone } from './materials/usePhone'
import { SoloSide } from './SoloSide'
import type { SoloScenario } from './soloView'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), typedApi: jest.fn(), activityMaterialFile: jest.fn() }
})
jest.mock('./materials/pdfLoader', () => ({ loadPdf: jest.fn() }))
jest.mock('./materials/usePhone', () => ({ usePhone: jest.fn(() => false) }))

beforeAll(() => { void applyLocale('zh-Hant') })
beforeEach(() => { jest.mocked(typedApi).mockReset() })

const scenario = { id: 's-1', index: 0, text: '一輛失控的電車沿著軌道衝過來。你會扳動轉轍器嗎？', answer: null } as unknown as SoloScenario

function material(extra: Partial<ActivityMaterial>): ActivityMaterial {
  return { id: 'm-1', kind: 'pdf', display: 'pdf', title: '講義.pdf', source: '', url: null, video_id: null, page_count: 8, visible: true, readable: true, ...extra }
}

const items = [
  material({}),
  material({ id: 'm-2', kind: 'youtube', display: 'youtube', title: 'Justice: Episode 01', source: 'YouTube · Harvard University', url: 'https://www.youtube.com/watch?v=kBdfcR-8hEY', video_id: 'kBdfcR-8hEY', page_count: null }),
  material({ id: 'm-3', kind: 'link', display: 'reader', title: '第 3 週補充：做與允許', source: 'course.example.org', url: 'https://course.example.org/week3', page_count: null }),
  material({ id: 'm-4', kind: 'link', display: 'embed', title: 'Doing vs. Allowing Harm', source: 'plato.stanford.edu', url: 'https://plato.stanford.edu/entries/doing-allowing/', page_count: null }),
]

const NO_SEARCHES = { limit: 10, used: 0, items: [] }

function routes(map: Record<string, unknown>) {
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/solo/activities/a-1/searches' && !(path in map)) return NO_SEARCHES
    if (!(path in map)) throw new Error('unexpected ' + path)
    const value = map[path]
    if (value instanceof Error) throw value
    return value
  })
}

const ENDED_KEPT = '活動已結束：不能再查新的，之前查到的還可以看。'

function show(ended = false, onTalk = jest.fn()) {
  return render(<SoloSide activityId="a-1" ended={ended} scenario={scenario} onTalk={onTalk}>
    {(tabs, panel) => <aside>{tabs}{panel}<div hidden={Boolean(panel)}><p>黑板上的情境</p></div></aside>}
  </SoloSide>)
}

test('the 情境 tab is first; 老師的資料 shows how many there are', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show()
  await screen.findByLabelText('4 份')
  const tabs = screen.getAllByRole('tab')
  expect(tabs.map(tab => tab.textContent)).toEqual(['情境', '老師的資料4', '查一查Alt K'])
  expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(tabs[1])
  expect(screen.getByRole('tabpanel')).toHaveTextContent('點一下在站上打開')
  // No scenario above another tab's panel; the 情境 tab brings it back
  expect(screen.queryByText(scenario.text)).not.toBeInTheDocument()
  expect(screen.queryByText('情境 1')).not.toBeInTheDocument()
  fireEvent.click(tabs[0])
  expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true')
})

test('the 查一查 tab shows the tabs and the search panel only, no scenario above it', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show()
  fireEvent.click(screen.getAllByRole('tab')[2])
  expect(screen.getAllByRole('tab')[2]).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('tabpanel')).toBeInTheDocument()
  expect(screen.queryByText(scenario.text)).not.toBeInTheDocument()
  expect(screen.queryByText('情境 1')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '展開情境' })).not.toBeInTheDocument()
})

test('arrow keys move between the tabs', async () => {
  routes({ '/activities/a-1/materials': { items: [] } })
  show()
  const first = screen.getAllByRole('tab')[0]
  first.focus()
  fireEvent.keyDown(first, { key: 'ArrowRight' })
  expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true')
  expect(screen.getAllByRole('tab')[1]).toHaveFocus()
})

test('no materials: an empty state, never an error', async () => {
  routes({ '/activities/a-1/materials': { items: [] } })
  show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  expect(await screen.findByText('老師這次沒有附資料')).toBeInTheDocument()
})

test('a video plays in YouTube’s own embedded player', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(await screen.findByRole('button', { name: /Justice: Episode 01/ }))
  const player = screen.getByTitle('YouTube 影片：Justice: Episode 01')
  expect(player).toHaveAttribute('src', 'https://www.youtube-nocookie.com/embed/kBdfcR-8hEY?rel=0')
  expect(screen.getByRole('link', { name: '在 YouTube 開啟' })).toHaveAttribute('href', 'https://www.youtube.com/watch?v=kBdfcR-8hEY')
  expect(screen.queryByText(/官方播放器/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '老師的資料' }))
  expect(screen.getByText('點一下在站上打開')).toBeInTheDocument()
})

test('a page that allows frames is shown in a sandboxed frame', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(await screen.findByRole('button', { name: /Doing vs. Allowing Harm/ }))
  const frame = screen.getByTitle('網頁：Doing vs. Allowing Harm')
  expect(frame).toHaveAttribute('src', 'https://plato.stanford.edu/entries/doing-allowing/')
  expect(frame.getAttribute('sandbox')).not.toContain('allow-top-navigation')
  // The teacher chose this page: its links may open new tabs.
  expect(frame.getAttribute('sandbox')?.split(' ')).toEqual(expect.arrayContaining(['allow-popups', 'allow-popups-to-escape-sandbox']))
})

test('a page that refuses frames is shown as the server read it, with the original a click away', async () => {
  routes({
    '/activities/a-1/materials': { items },
    '/activities/a-1/materials/m-3/reader': { id: 'm-3', title: '第 3 週補充：做與允許', url: 'https://course.example.org/week3', fetched_at: 1765324800, paragraphs: ['效益主義只看結果。', '義務論會追問另一件事。'] },
  })
  show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(await screen.findByRole('button', { name: /第 3 週補充/ }))
  expect(await screen.findByText('義務論會追問另一件事。')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '第 3 週補充：做與允許' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '開原網頁' })).toHaveAttribute('href', 'https://course.example.org/week3')
  expect(screen.getByText('排版和原網頁不一樣時，以原網頁為準。')).toBeInTheDocument()
})

test('a PDF opens in the site’s viewer: every page in one scroll, zoomed by buttons, Ctrl+wheel or two fingers', async () => {
  routes({ '/activities/a-1/materials': { items } })
  const render = jest.fn(() => ({ promise: Promise.resolve(), cancel: jest.fn() }))
  const page = { getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }), render }
  const getPage = jest.fn(async () => page)
  jest.mocked(activityMaterialFile).mockResolvedValue(new ArrayBuffer(8))
  jest.mocked(loadPdf).mockResolvedValue({ numPages: 3, getPage, destroy: jest.fn(async () => undefined) })
  HTMLCanvasElement.prototype.getContext = jest.fn(() => ({})) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 })
  // jsdom lays nothing out: give every box a size so a pinch has a page under the fingers.
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 376 })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 500 })
  try {
    show()
    fireEvent.click(screen.getAllByRole('tab')[1])
    fireEvent.click(await screen.findByRole('button', { name: /講義\.pdf/ }))
    const toolbar = await screen.findByRole('toolbar', { name: 'PDF 工具列' })
    // One header row: back, the title, nothing else — no 「PDF · N 頁 · 老師上傳」 line.
    expect(screen.getByRole('button', { name: '老師的資料' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /講義\.pdf/ })).toBeInTheDocument()
    expect(screen.queryByText(/老師上傳/)).not.toBeInTheDocument()
    await waitFor(() => expect(within(toolbar).getByText('1 / 3')).toBeInTheDocument())
    expect(activityMaterialFile).toHaveBeenCalledWith('a-1', 'm-1', expect.any(AbortSignal))
    // The pages run on one below the other in a single scrolling box.
    const pages = await screen.findByRole('region', { name: /講義\.pdf/ })
    expect(within(pages).getAllByRole('img').map(element => element.getAttribute('aria-label'))).toEqual(
      ['講義.pdf · 第 1 頁', '講義.pdf · 第 2 頁', '講義.pdf · 第 3 頁'],
    )
    await waitFor(() => expect(getPage).toHaveBeenCalledWith(2))
    expect(within(toolbar).getByRole('button', { name: /上一頁/ })).toBeDisabled()
    await act(async () => { fireEvent.click(within(toolbar).getByRole('button', { name: /下一頁/ })) })
    expect(within(toolbar).getByText('2 / 3')).toBeInTheDocument()

    expect(within(toolbar).getByRole('button', { name: '符合寬度' })).toBeDisabled()
    fireEvent.click(within(toolbar).getByRole('button', { name: '放大' }))
    expect(within(toolbar).getByText('125%')).toBeInTheDocument()
    fireEvent.click(within(toolbar).getByRole('button', { name: '符合寬度' }))
    expect(within(toolbar).getByText('100%')).toBeInTheDocument()

    // Ctrl+wheel (and a trackpad pinch) zooms the PDF and is kept from zooming the whole site.
    const wheel = new WheelEvent('wheel', { deltaY: -25, ctrlKey: true, bubbles: true, cancelable: true })
    act(() => { pages.dispatchEvent(wheel) })
    expect(wheel.defaultPrevented).toBe(true)
    expect(within(toolbar).getByText('128%')).toBeInTheDocument()
    const scroll = new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true })
    act(() => { pages.dispatchEvent(scroll) })
    expect(scroll.defaultPrevented).toBe(false)

    // Two fingers spreading twice as far apart double the zoom.
    fireEvent.touchStart(pages, { touches: [{ clientX: 100, clientY: 100 }, { clientX: 150, clientY: 100 }] })
    const spread = fireEvent.touchMove(pages, { touches: [{ clientX: 75, clientY: 100 }, { clientX: 175, clientY: 100 }] })
    expect(spread).toBe(false) // default prevented: the site itself does not zoom
    fireEvent.touchEnd(pages, { touches: [] })
    expect(within(toolbar).getByText('257%')).toBeInTheDocument()
  } finally {
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetWidth
    delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight
  }
})

test('an ended activity says its materials were removed, even ones still loaded', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show(true)
  fireEvent.click(screen.getAllByRole('tab')[1])
  expect(await screen.findByRole('note')).toHaveTextContent('活動已結束，老師的資料已移除。')
  expect(screen.queryByRole('button', { name: /講義|Justice|補充|Doing/ })).not.toBeInTheDocument()
  expect(screen.queryByText('老師這次沒有附資料')).not.toBeInTheDocument()
})

// ---- 查一查 ----------------------------------------------------------------------------------

function found(extra: Record<string, unknown> = {}) {
  return {
    id: 'q-1',
    kind: 'news',
    query: '',
    search_terms: '電車難題 真實案例',
    outcome: 'results',
    counted: true,
    summary: '研究團隊收集了許多國家的選擇，多數人傾向救較多的人。',
    sources: [{ url: 'https://www.nature.com/articles/x', title: 'The Moral Machine experiment', outlet: 'nature.com', excerpt: '多數人傾向救較多的人。' }],
    material: null,
    suggestions: [],
    experts: [],
    glossary: [],
    created_at: 1,
    ...extra,
  }
}

function searchTab() {
  fireEvent.click(screen.getAllByRole('tab')[2])
}

test('a suggested direction searches the web and shows sources', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found() as never)
  show()
  searchTab()
  expect(await screen.findByText('你查了什麼，蘇格拉底不會知道。')).toBeInTheDocument()
  expect(screen.queryByText(/還能查|不算次數/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /相關新聞/ }))
  expect(typedApi).toHaveBeenCalledWith('/solo/activities/{activity_id}/searches', 'POST', expect.objectContaining({
    path: { activity_id: 'a-1' },
    body: { kind: 'news', query: '', after: null },
  }))
  const card = await screen.findByRole('button', { name: /The Moral Machine experiment/ })
  expect(card).toHaveTextContent('在這裡看')
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
  expect(screen.getByText('老師的資料：沒有相符的段落')).toBeInTheDocument()
  expect(screen.queryByText(/還能查|不算次數/)).not.toBeInTheDocument()
})

test('typed words are searched, and a follow-up names the search before it', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ kind: 'free', query: '真實的例子' }) as never)
  show()
  searchTab()
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '真實的例子' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  await screen.findByRole('button', { name: /The Moral Machine/ })
  fireEvent.change(screen.getByRole('textbox', { name: '追問一句' }), { target: { value: '那醫院呢？' } })
  fireEvent.submit(screen.getByRole('textbox', { name: '追問一句' }))
  await waitFor(() => expect(typedApi).toHaveBeenLastCalledWith('/solo/activities/{activity_id}/searches', 'POST', expect.objectContaining({
    body: { kind: 'free', query: '那醫院呢？', after: 'q-1' },
  })))
})

test('asking for the answer is turned back to Socrates and does not count', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ outcome: 'declined', counted: false, sources: [], summary: '' }) as never)
  const onTalk = jest.fn()
  show(false, onTalk)
  searchTab()
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '到底要不要扳？' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  expect(await screen.findByText('這一題要你自己想')).toBeInTheDocument()
  expect(screen.queryByText(/還能查|不算次數/)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '回到對話，告訴蘇格拉底' }))
  expect(onTalk).toHaveBeenCalled()
})

test('nothing found offers other words to try', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ outcome: 'empty', counted: false, sources: [], suggestions: ['緊急避難 法律'] }) as never)
  show()
  searchTab()
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '很冷門的判決' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  expect(await screen.findByText('網路上也沒有找到相符的資料')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '緊急避難 法律' }))
  expect(typedApi).toHaveBeenLastCalledWith('/solo/activities/{activity_id}/searches', 'POST', expect.objectContaining({
    body: { kind: 'free', query: '緊急避難 法律', after: null },
  }))
})

test('a failed search keeps the words and can be tried again', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockRejectedValueOnce(new ApiError(502, 'SOLO_SEARCH_FAILED'))
  show()
  searchTab()
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '例子' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  expect(await screen.findByText('網路搜尋暫時沒有回應')).toBeInTheDocument()
  expect(screen.getByRole('searchbox')).toHaveValue('例子')
  expect(screen.queryByText(/還能查|不算次數/)).not.toBeInTheDocument()
  jest.mocked(typedApi).mockResolvedValueOnce(found() as never)
  fireEvent.click(screen.getByRole('button', { name: '再試一次' }))
  expect(await screen.findByRole('button', { name: /The Moral Machine/ })).toBeInTheDocument()
  expect(typedApi).toHaveBeenCalledTimes(2)
})

test('the same question again shows its result at once and is listed and counted once', async () => {
  // The last search but one is used: counted twice, it would close 查一查.
  routes({ '/activities/a-1/materials': { items }, '/solo/activities/a-1/searches': { limit: 10, used: 9, items: [found({ query: '例子', counted: true })] } })
  jest.mocked(typedApi).mockResolvedValue(found({ query: '例子', counted: true }) as never)
  show()
  searchTab()
  await screen.findByRole('button', { name: /例子.*1 筆/ })
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '例子' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  expect(await screen.findByRole('button', { name: /The Moral Machine/ })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '回到查一查' }))
  expect(await screen.findAllByRole('button', { name: /例子.*1 筆/ })).toHaveLength(1)
  expect(screen.getByRole('searchbox')).toBeEnabled()
})

test('once the limit is used up only what was found stays', async () => {
  routes({
    '/activities/a-1/materials': { items },
    '/solo/activities/a-1/searches': { limit: 10, used: 10, items: [found({ query: '真實的例子' })] },
  })
  show()
  searchTab()
  expect(await screen.findByText('目前無法繼續查詢')).toBeInTheDocument()
  expect(screen.queryByText(/10|次/)).not.toBeInTheDocument()
  expect(screen.getByRole('searchbox')).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: /真實的例子/ }))
  expect(screen.getByRole('button', { name: /The Moral Machine/ })).toBeInTheDocument()
})

test('a matched passage of the teacher’s materials opens it', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ material: { material_id: 'm-2', title: 'Justice: Episode 01', excerpt: '做與允許' } }) as never)
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /名詞解釋/ }))
  expect(await screen.findByText('老師的資料〈Justice: Episode 01〉有相關段落')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '打開' }))
  expect(screen.getAllByRole('tab')[1]).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByTitle('YouTube 影片：Justice: Episode 01')).toBeInTheDocument()
})

test('reopening a search asks the server again: a material the teacher took away since is not pointed at', async () => {
  const matched = { material_id: 'm-2', title: 'Justice: Episode 01', excerpt: '做與允許' }
  let listed: unknown = NO_SEARCHES
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/activities/a-1/materials') return { items }
    if (path === '/solo/activities/a-1/searches') return listed
    throw new Error('unexpected ' + path)
  })
  jest.mocked(typedApi).mockResolvedValue(found({ query: '做與允許', material: matched }) as never)
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /名詞解釋/ }))
  expect(await screen.findByText('老師的資料〈Justice: Episode 01〉有相關段落')).toBeInTheDocument()
  // The teacher removes it: the server's reading no longer points at it.
  listed = { limit: 10, used: 1, items: [found({ query: '做與允許', material: null })] }
  fireEvent.click(screen.getByRole('button', { name: '回到查一查' }))
  fireEvent.click(await screen.findByRole('button', { name: /做與允許/ }))
  expect(await screen.findByText('老師的資料：沒有相符的段落')).toBeInTheDocument()
  expect(screen.queryByText(/有相關段落/)).not.toBeInTheDocument()
  expect(screen.queryByText('做與允許', { selector: 'blockquote, q, p' })).not.toBeInTheDocument()
})

test('reopening a search shows the passage the server still points at, and none while the read fails', async () => {
  const matched = { material_id: 'm-2', title: 'Justice: Episode 01', excerpt: '做與允許' }
  let listed: unknown = { limit: 10, used: 1, items: [found({ query: '做與允許', material: matched })] }
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/activities/a-1/materials') return { items }
    if (path === '/solo/activities/a-1/searches') {
      if (listed instanceof Error) throw listed
      return listed
    }
    throw new Error('unexpected ' + path)
  })
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /做與允許/ }))
  expect(await screen.findByText('老師的資料〈Justice: Episode 01〉有相關段落')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '回到查一查' }))
  listed = new Error('offline')
  fireEvent.click(await screen.findByRole('button', { name: /做與允許/ }))
  expect(await screen.findByText('老師的資料：沒有相符的段落')).toBeInTheDocument()
  await act(async () => { await Promise.resolve() })
  expect(screen.queryByText(/有相關段落/)).not.toBeInTheDocument()
})

test('reopening the same search twice: the first, slower read cannot bring back a passage the second found gone', async () => {
  const matched = { material_id: 'm-2', title: 'Justice: Episode 01', excerpt: '做與允許' }
  const pointing = { limit: 10, used: 1, items: [found({ query: '做與允許', material: matched })] }
  const gone = { limit: 10, used: 1, items: [found({ query: '做與允許', material: null })] }
  // The first read is the page's own list; each reopening's read waits until the test answers it.
  const reads: Array<(list: unknown) => void> = []
  let opened = false
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/activities/a-1/materials') return { items }
    if (path === '/solo/activities/a-1/searches') {
      return !opened ? pointing : new Promise(resolve => { reads.push(resolve) })
    }
    throw new Error('unexpected ' + path)
  })
  show()
  searchTab()
  const entry = await screen.findByRole('button', { name: /做與允許/ })
  opened = true
  fireEvent.click(entry) // r1
  fireEvent.click(screen.getByRole('button', { name: '回到查一查' }))
  fireEvent.click(screen.getByRole('button', { name: /做與允許/ })) // r2
  expect(reads).toHaveLength(2)
  await act(async () => { reads[1](gone) })
  expect(screen.getByText('老師的資料：沒有相符的段落')).toBeInTheDocument()
  await act(async () => { reads[0](pointing) })
  expect(screen.getByText('老師的資料：沒有相符的段落')).toBeInTheDocument()
  expect(screen.queryByText(/有相關段落/)).not.toBeInTheDocument()
})

const DIGEST = {
  lead: '你想的「主動造成傷害」跟「袖手不作為」有沒有差別，剛好有兩個真實狀況可以參考。',
  points: [
    { label: '真實案例', text: '**2003 年洛杉磯**：調度員把失控的貨運列車換到第 4 軌。' },
    { label: '研究', text: '親手推人時，**情感區域**先參與。' },
  ],
  think: '把「轉移或旁觀」跟「主動做」放在一起，差在哪裡？',
}
const TRANSLATED = {
  url: 'https://en.wikipedia.org/wiki/Trolley_problem',
  title: '電車難題',
  outlet: 'en.wikipedia.org',
  excerpt: '這個區分反映了作為與不作為原則（act–omission doctrine）。',
  translated_from: 'en',
}

test('a result is a 重點卡 with the whole summary folded, and pages say what they were translated from', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({
    query: '主動造成傷害和袖手不作為有差別嗎',
    summary: '完整的整段摘要。',
    digest: DIGEST,
    sources: [TRANSLATED, { url: 'https://www.cna.com.tw/news/1', title: '電車難題的真實版本', outlet: '中央社', excerpt: '中央社報導', translated_from: null }],
  }) as never)
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /相關新聞/ }))
  const card = await screen.findByRole('region', { name: 'AI 整理' })
  expect(within(card).getByText('根據下方 2 筆網路資料')).toBeInTheDocument()
  expect(within(card).getByText(DIGEST.lead)).toBeInTheDocument()
  expect(within(card).getByText('真實案例')).toBeInTheDocument()
  // **key words** are bold, with no asterisks left on the page
  expect(within(card).getByText('2003 年洛杉磯').tagName).toBe('STRONG')
  expect(card).not.toHaveTextContent('**')
  expect(within(card).getByText(DIGEST.think)).toHaveTextContent(/^想一想：把/)
  expect(within(card).queryByText('完整的整段摘要。')).not.toBeInTheDocument()
  fireEvent.click(within(card).getByRole('button', { name: '看完整摘要' }))
  expect(within(card).getByText('完整的整段摘要。')).toBeInTheDocument()
  expect(within(card).getByRole('button', { name: '收起完整摘要' })).toHaveAttribute('aria-expanded', 'true')

  const english = screen.getByRole('button', { name: /電車難題 .*act–omission doctrine/ })
  expect(within(english).getByText('譯自英文')).toBeInTheDocument()
  expect(within(screen.getByRole('button', { name: /中央社報導/ })).queryByText(/譯自/)).not.toBeInTheDocument()
})

test('a page with no passage to show says so instead of making one up', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({
    query: '主動造成傷害和袖手不作為有差別嗎',
    digest: DIGEST,
    sources: [TRANSLATED, { url: 'https://zh.wikipedia.org/wiki/x', title: '義務倫理學 - 維基百科', outlet: 'zh.wikipedia.org', excerpt: '', translated_from: null }],
  }) as never)
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /相關新聞/ }))
  const bare = await screen.findByRole('button', { name: /義務倫理學/ })
  expect(within(bare).getByText('這個網頁沒有可顯示的摘錄，請點「在這裡看」閱讀。')).toBeInTheDocument()
  expect(within(screen.getByRole('button', { name: /電車難題/ })).queryByText(/沒有可顯示的摘錄/)).not.toBeInTheDocument()
})

test('the top row goes back, and tapping what was searched changes it', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ kind: 'free', query: '主動造成傷害和袖手不作為有差別嗎', digest: DIGEST }) as never)
  show()
  searchTab()
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '主動造成傷害和袖手不作為有差別嗎' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  const back = await screen.findByRole('button', { name: '回到查一查' })
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '修改查詢' }))
  await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
  expect(screen.getByRole('searchbox')).toHaveValue('主動造成傷害和袖手不作為有差別嗎')
  expect(back).not.toBeInTheDocument()
})

test('a search kept before the 重點卡 shows its whole summary', async () => {
  routes({
    '/activities/a-1/materials': { items },
    '/solo/activities/a-1/searches': { limit: 10, used: 1, items: [found({ query: '舊的查詢', digest: null })] },
  })
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /舊的查詢/ }))
  const card = screen.getByRole('region', { name: 'AI 整理' })
  expect(within(card).getByText('研究團隊收集了許多國家的選擇，多數人傾向救較多的人。')).toBeInTheDocument()
  expect(within(card).queryByRole('button', { name: '看完整摘要' })).not.toBeInTheDocument()
})

test('Alt+K opens 查一查 with the cursor in the search box', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show()
  fireEvent.keyDown(window, { key: 'k', code: 'KeyK', altKey: true })
  expect(screen.getAllByRole('tab')[2]).toHaveAttribute('aria-selected', 'true')
  await waitFor(() => expect(screen.getByRole('searchbox')).toHaveFocus())
})

test('no materials: the empty state offers 查一查', async () => {
  routes({ '/activities/a-1/materials': { items: [] } })
  show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(await screen.findByRole('button', { name: '去查一查' }))
  expect(screen.getAllByRole('tab')[2]).toHaveAttribute('aria-selected', 'true')
})

test('an ended activity closes 查一查', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show(true)
  const search = screen.getAllByRole('tab')[2]
  expect(search).toHaveAttribute('aria-disabled', 'true')
  expect(within(search).getByLabelText('活動已結束，查一查已關閉')).toBeInTheDocument()
  fireEvent.click(search)
  fireEvent.keyDown(window, { key: 'k', code: 'KeyK', altKey: true })
  expect(search).toHaveAttribute('aria-selected', 'false')
  expect(typedApi).not.toHaveBeenCalled()
})

test('an ended activity keeps 查一查 open for what was found before, as links, with nothing new to ask', async () => {
  routes({ '/activities/a-1/materials': { items: [] }, '/solo/activities/a-1/searches': { limit: 10, used: 1, available: true, ended: true, items: [found({ query: '真實的例子' })] } })
  show(true)
  await waitFor(() => expect(screen.getAllByRole('tab')[2]).not.toHaveAttribute('aria-disabled'))
  const search = screen.getAllByRole('tab')[2]
  expect(screen.queryByLabelText('活動已結束，查一查已關閉')).not.toBeInTheDocument()
  fireEvent.keyDown(window, { key: 'k', code: 'KeyK', altKey: true })
  expect(search).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByText(ENDED_KEPT)).toBeInTheDocument()
  expect(screen.getByRole('searchbox')).toBeDisabled()
  expect(screen.queryByRole('button', { name: /相關新聞/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /真實的例子/ }))
  expect(await screen.findByRole('link', { name: /The Moral Machine/ })).toHaveAttribute('href', 'https://www.nature.com/articles/x')
  expect(screen.queryByLabelText('追問一句')).not.toBeInTheDocument()
  expect(typedApi).not.toHaveBeenCalled()
  // 老師的資料 is as before: removed.
  fireEvent.click(screen.getAllByRole('tab')[1])
  expect(await screen.findByRole('note')).toHaveTextContent('活動已結束，老師的資料已移除。')
})

test('only searches that found something keep 查一查 open after the end', async () => {
  routes({ '/activities/a-1/materials': { items }, '/solo/activities/a-1/searches': { limit: 10, used: 0, available: true, ended: true, items: [found({ outcome: 'empty', sources: [] })] } })
  show(true)
  await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
  expect(screen.getAllByRole('tab')[2]).toHaveAttribute('aria-disabled', 'true')
})

test('a result on screen when the activity ends stays, says so, and becomes a link', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found() as never)
  const side = (ended: boolean) => <SoloSide activityId="a-1" ended={ended} scenario={scenario} onTalk={jest.fn()}>
    {(tabs, panel) => <aside>{tabs}{panel}</aside>}
  </SoloSide>
  const { rerender } = render(side(false))
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /相關新聞/ }))
  await screen.findByRole('button', { name: /The Moral Machine/ })
  expect(screen.queryByText(ENDED_KEPT)).not.toBeInTheDocument()
  rerender(side(true))
  expect(screen.getByText(ENDED_KEPT)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /The Moral Machine/ })).toHaveAttribute('target', '_blank')
  expect(screen.queryByLabelText('追問一句')).not.toBeInTheDocument()
})

test('名詞解釋 lists each term with a short meaning, no overview card, sources below', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({
    kind: 'terms',
    summary: '',
    digest: null,
    glossary: [
      { term: '效益主義', meaning: '看一件事讓多少人過得更好，來決定它對不對。', url: 'https://www.nature.com/articles/x' },
      { term: '義務論', meaning: '有些事本身就不能做，不管結果多好。', url: 'https://www.nature.com/articles/x' },
    ],
  }) as never)
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /名詞解釋/ }))
  const glossary = await screen.findByRole('region', { name: '名詞解釋' })
  // The label is all there is above the terms: no line explaining what the card is.
  expect(within(glossary).getByText('名詞解釋').parentElement).toHaveTextContent(/^名詞解釋$/)
  expect(within(glossary).getByText('效益主義')).toBeInTheDocument()
  expect(within(glossary).getByText('看一件事讓多少人過得更好，來決定它對不對。')).toBeInTheDocument()
  expect(within(glossary).getByText('義務論')).toBeInTheDocument()
  expect(screen.queryByText('想一想')).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'AI 整理' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /The Moral Machine experiment/ })).toBeInTheDocument()
})

const FOOT = {
  name: '菲莉帕・芙特（Philippa Foot）',
  identity: '哲學家',
  view: '她提出電車難題，區分做與讓它發生。',
  url: 'https://plato.stanford.edu/entries/doing-allowing/',
  outlet: 'plato.stanford.edu',
  title: 'Doing vs. Allowing Harm',
}
const PROFESSOR = { name: '某位教授', identity: '倫理學者', view: '認為救多數人比較好。', url: 'https://www.cna.com.tw/news/2', outlet: '中央社', title: '中央社' }

test('專家怎麼說 shows one card per person', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ kind: 'experts', sources: [], summary: '', experts: [FOOT, PROFESSOR] }) as never)
  show()
  searchTab()
  expect(screen.queryByRole('button', { name: /哲學家怎麼看/ })).not.toBeInTheDocument()
  fireEvent.click(await screen.findByRole('button', { name: /專家怎麼說/ }))
  expect(typedApi).toHaveBeenCalledWith('/solo/activities/{activity_id}/searches', 'POST', expect.objectContaining({
    body: { kind: 'experts', query: '', after: null },
  }))
  expect(await screen.findByText('不同立場並列，不判斷誰對')).toBeInTheDocument()
  const cards = screen.getAllByRole('button', { name: /在這裡看/ })
  expect(cards).toHaveLength(2)
  expect(within(cards[0]).getByText('哲學家')).toBeInTheDocument()
  expect(within(cards[0]).getByText(FOOT.name)).toBeInTheDocument()
  expect(within(cards[0]).getByText(FOOT.view)).toBeInTheDocument()
  expect(within(cards[1]).getByText('倫理學者')).toBeInTheDocument()
})

test('專家怎麼說 that found no one says so, with no card made up', async () => {
  routes({ '/activities/a-1/materials': { items } })
  jest.mocked(typedApi).mockResolvedValue(found({ kind: 'experts', outcome: 'empty', counted: false, sources: [], summary: '', experts: [] }) as never)
  show()
  searchTab()
  fireEvent.click(await screen.findByRole('button', { name: /專家怎麼說/ }))
  expect(await screen.findByText('網路上也沒有找到相符的資料')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /在這裡看/ })).not.toBeInTheDocument()
})

// ---- on a phone ------------------------------------------------------------------------------

function onPhone() {
  jest.mocked(usePhone).mockReturnValue(true)
  return () => { jest.mocked(usePhone).mockReturnValue(false) }
}

function showOnPhone(ended = false, onTalk = jest.fn()) {
  const dock = document.createElement('div')
  document.body.appendChild(dock)
  const view = render(<SoloSide activityId="a-1" ended={ended} scenario={scenario} onTalk={onTalk} dockSlot={dock}>
    {(tabs, panel) => <aside data-testid="board">{tabs}{panel}<p>黑板上的情境</p></aside>}
  </SoloSide>)
  return { ...view, dock }
}

test('on a phone two buttons above the answer box open the tabs in a sheet', async () => {
  const restore = onPhone()
  try {
    routes({ '/activities/a-1/materials': { items } })
    const { dock } = showOnPhone()
    // The board keeps only the scenario.
    expect(within(screen.getByTestId('board')).queryByRole('tab')).not.toBeInTheDocument()
    const open = await within(dock).findByRole('button', { name: /老師的資料/ })
    await within(dock).findByLabelText('4 份')
    fireEvent.click(open)
    const sheet = screen.getByRole('dialog', { name: '老師的資料與查一查' })
    expect(within(sheet).getAllByRole('tab').map(tab => tab.textContent)).toEqual(['情境', '老師的資料4', '查一查'])
    expect(within(sheet).getAllByRole('tab')[1]).toHaveFocus()
    expect(within(sheet).getByRole('button', { name: '拉高到全螢幕' })).toBeInTheDocument()
    // Opening a material takes the whole sheet.
    fireEvent.click(within(sheet).getByRole('button', { name: /Justice: Episode 01/ }))
    expect(within(sheet).getByRole('button', { name: '縮回半高' })).toBeInTheDocument()
    fireEvent.keyDown(sheet, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(open).toHaveFocus()
  } finally {
    restore()
  }
})

test('on a phone the sheet can be lowered with a material open, and opening one raises it again', async () => {
  const restore = onPhone()
  try {
    routes({ '/activities/a-1/materials': { items } })
    jest.mocked(typedApi).mockResolvedValue(found({ material: { material_id: 'm-2', title: 'Justice: Episode 01', excerpt: '做與允許' } }) as never)
    const { dock } = showOnPhone()
    await within(dock).findByLabelText('4 份')
    fireEvent.click(within(dock).getByRole('button', { name: /老師的資料/ }))
    const sheet = screen.getByRole('dialog')
    const lower = () => within(sheet).queryByRole('button', { name: '縮回半高' })
    fireEvent.click(within(sheet).getByRole('button', { name: /Justice: Episode 01/ }))
    fireEvent.click(lower() as HTMLElement)
    expect(within(sheet).getByRole('button', { name: '拉高到全螢幕' })).toBeInTheDocument()
    expect(within(sheet).getByTitle('YouTube 影片：Justice: Episode 01')).toBeInTheDocument()

    // Another one opened from the list takes the whole sheet, as before.
    fireEvent.click(within(sheet).getByRole('button', { name: '老師的資料' }))
    expect(lower()).not.toBeInTheDocument()
    fireEvent.click(within(sheet).getByRole('button', { name: /Doing vs\. Allowing Harm/ }))
    expect(lower()).toBeInTheDocument()

    // So does 打開 on a passage 查一查 found, even in the material already open behind that tab.
    fireEvent.click(within(sheet).getByRole('button', { name: '老師的資料' }))
    fireEvent.click(within(sheet).getByRole('button', { name: /Justice: Episode 01/ }))
    fireEvent.click(lower() as HTMLElement)
    fireEvent.click(within(sheet).getByRole('tab', { name: /查一查/ }))
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: '做與允許' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '查' }))
    fireEvent.click(await within(sheet).findByRole('button', { name: '打開' }))
    expect(lower()).toBeInTheDocument()
  } finally {
    restore()
  }
})

test('on a phone 查一查 opens with the search box and goes back to the answer box', async () => {
  const restore = onPhone()
  try {
    routes({ '/activities/a-1/materials': { items } })
    jest.mocked(typedApi).mockResolvedValue(found({ outcome: 'declined', counted: false, sources: [], summary: '' }) as never)
    const onTalk = jest.fn()
    const { dock } = showOnPhone(false, onTalk)
    fireEvent.click(within(dock).getByRole('button', { name: '查一查' }))
    const sheet = screen.getByRole('dialog')
    await waitFor(() => expect(within(sheet).getByRole('searchbox')).toHaveFocus())
    fireEvent.change(within(sheet).getByRole('searchbox'), { target: { value: '到底要不要扳？' } })
    fireEvent.click(within(sheet).getByRole('button', { name: '查' }))
    fireEvent.click(await within(sheet).findByRole('button', { name: '回到對話，告訴蘇格拉底' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onTalk).toHaveBeenCalled()
  } finally {
    restore()
  }
})

test('on a phone an ended activity still opens what 查一查 found before', async () => {
  const restore = onPhone()
  try {
    routes({ '/activities/a-1/materials': { items }, '/solo/activities/a-1/searches': { limit: 10, used: 1, available: true, ended: true, items: [found({ query: '真實的例子' })] } })
    const { dock } = showOnPhone(true)
    await waitFor(() => expect(within(dock).getByRole('button', { name: /查一查/ })).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(within(dock).getByRole('button', { name: /查一查/ }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /真實的例子/ }))
    expect(await screen.findByRole('link', { name: /The Moral Machine/ })).toBeInTheDocument()
  } finally {
    restore()
  }
})

test('on a phone an ended activity opens 老師的資料 (removed), not 查一查', async () => {
  const restore = onPhone()
  try {
    routes({ '/activities/a-1/materials': { items } })
    const { dock } = showOnPhone(true)
    const search = within(dock).getByRole('button', { name: /查一查/ })
    expect(search).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(search)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(within(dock).getByRole('button', { name: /老師的資料/ }))
    expect(await screen.findByRole('note')).toHaveTextContent('活動已結束，老師的資料已移除。')
  } finally {
    restore()
  }
})

// 我的練習: 情境 and 查一查 only, on the 系統 AI.
function showAlone() {
  return render(<SoloSide activityId="a-1" ended={false} scenario={scenario} onTalk={jest.fn()} materials={false}>
    {(tabs, panel) => <aside>{tabs}{panel}<div hidden={Boolean(panel)}><p>黑板上的情境</p></div></aside>}
  </SoloSide>)
}

test('without 老師的資料 the column is 情境 and 查一查 with its four directions', async () => {
  routes({})
  jest.mocked(api).mockClear()
  showAlone()
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['情境', '查一查Alt K'])
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  for (const name of [/相關新聞/, /專家怎麼說/, /反方怎麼說/, /名詞解釋/]) {
    expect(await screen.findByRole('button', { name })).toBeEnabled()
  }
  expect(screen.queryByText(/老師的資料/)).not.toBeInTheDocument()
  expect(api).not.toHaveBeenCalledWith('/activities/a-1/materials')
})

test('an AI that cannot search is said before the student types', async () => {
  routes({ '/solo/activities/a-1/searches': { limit: 20, used: 0, available: false, items: [] } })
  showAlone()
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('還沒有設定好，或不支援網路搜尋')
  expect(screen.getByRole('searchbox')).toBeDisabled()
  expect(screen.queryByText(/老師的資料/)).not.toBeInTheDocument()
})

test('a question off the scenario is turned back with a short reason and the directions', async () => {
  routes({})
  jest.mocked(typedApi).mockResolvedValue(found({ kind: 'free', query: '原神深淵怎麼打', outcome: 'off_topic', counted: false, sources: [], summary: '', digest: null }) as never)
  showAlone()
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  fireEvent.change(await screen.findByRole('searchbox'), { target: { value: '原神深淵怎麼打' } })
  fireEvent.click(screen.getByRole('button', { name: '查' }))
  expect(await screen.findByText('這個問題跟這一題無關')).toBeInTheDocument()
  expect(screen.getByText(/只找跟這一題情境有關的資料/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /反方怎麼說/ })).toBeInTheDocument()
  expect(screen.queryByText(/老師的資料/)).not.toBeInTheDocument()
})

test('an AI that cannot search still lets the student read what they looked up before', async () => {
  routes({ '/solo/activities/a-1/searches': { limit: 20, used: 1, available: false, items: [found({ kind: 'free', query: '真實的例子' })] } })
  showAlone()
  fireEvent.click(screen.getByRole('tab', { name: /查一查/ }))
  expect(await screen.findByRole('alert')).toHaveTextContent('查一查暫時不能用')
  expect(screen.getByRole('searchbox')).toBeDisabled()
  expect(screen.queryByRole('button', { name: /相關新聞/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /真實的例子/ }))
  expect(await screen.findByRole('button', { name: /The Moral Machine/ })).toBeInTheDocument()
  // Reading an old search asks nothing new: no follow-up box while searching is off.
  expect(screen.queryByRole('textbox', { name: '追問一句' })).toBeNull()
  expect(typedApi).not.toHaveBeenCalled()
})
