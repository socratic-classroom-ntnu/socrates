import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { activityMaterialFile, api, type ActivityMaterial } from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { loadPdf } from './materials/pdfLoader'
import { SoloSide } from './SoloSide'
import type { SoloScenario } from './soloView'

jest.mock('../../contract/classroomClient', () => ({ api: jest.fn(), activityMaterialFile: jest.fn() }))
jest.mock('./materials/pdfLoader', () => ({ loadPdf: jest.fn() }))

beforeAll(() => { void applyLocale('zh-Hant') })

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

function routes(map: Record<string, unknown>) {
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (!(path in map)) throw new Error('unexpected ' + path)
    const value = map[path]
    if (value instanceof Error) throw value
    return value
  })
}

function show(ended = false) {
  return render(<SoloSide activityId="a-1" ended={ended} scenario={scenario}>
    {(tabs, panel) => <aside>{tabs}{panel}<div hidden={Boolean(panel)}><p>黑板上的情境</p></div></aside>}
  </SoloSide>)
}

test('the 情境 tab is first; 老師的資料 shows how many there are', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show()
  await screen.findByLabelText('4 份')
  const tabs = screen.getAllByRole('tab')
  expect(tabs.map(tab => tab.textContent)).toEqual(['情境', '老師的資料4'])
  expect(tabs[0]).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(tabs[1])
  expect(screen.getByRole('tabpanel')).toHaveTextContent('點一下在站上打開')
  // The scenario folds into one line with a way back
  expect(screen.getByText(scenario.text)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '展開情境' }))
  expect(screen.getAllByRole('tab')[0]).toHaveAttribute('aria-selected', 'true')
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
  expect(screen.getByText(/閱讀模式 · 這個網站不允許嵌入/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '開原網頁' })).toHaveAttribute('href', 'https://course.example.org/week3')
  expect(screen.getByText('排版和原網頁不一樣時，以原網頁為準。')).toBeInTheDocument()
})

test('a PDF opens in the site’s viewer, a page at a time', async () => {
  routes({ '/activities/a-1/materials': { items } })
  const render = jest.fn(() => ({ promise: Promise.resolve(), cancel: jest.fn() }))
  const page = { getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }), render }
  const getPage = jest.fn(async () => page)
  jest.mocked(activityMaterialFile).mockResolvedValue(new ArrayBuffer(8))
  jest.mocked(loadPdf).mockResolvedValue({ numPages: 3, getPage, destroy: jest.fn(async () => undefined) })
  HTMLCanvasElement.prototype.getContext = jest.fn(() => ({})) as unknown as typeof HTMLCanvasElement.prototype.getContext
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 400 })
  show()
  fireEvent.click(screen.getAllByRole('tab')[1])
  fireEvent.click(await screen.findByRole('button', { name: /講義\.pdf/ }))
  const toolbar = await screen.findByRole('toolbar', { name: 'PDF 工具列' })
  await waitFor(() => expect(within(toolbar).getByText('1 / 3')).toBeInTheDocument())
  expect(activityMaterialFile).toHaveBeenCalledWith('a-1', 'm-1', expect.any(AbortSignal))
  await waitFor(() => expect(getPage).toHaveBeenCalledWith(1))
  expect(within(toolbar).getByRole('button', { name: /上一頁/ })).toBeDisabled()
  await act(async () => { fireEvent.click(within(toolbar).getByRole('button', { name: /下一頁/ })) })
  expect(within(toolbar).getByText('2 / 3')).toBeInTheDocument()
  await waitFor(() => expect(getPage).toHaveBeenCalledWith(2))
  fireEvent.click(within(toolbar).getByRole('button', { name: '放大' }))
  expect(within(toolbar).getByText('125%')).toBeInTheDocument()
})

test('an ended activity still opens the materials and says so', async () => {
  routes({ '/activities/a-1/materials': { items } })
  show(true)
  fireEvent.click(screen.getAllByRole('tab')[1])
  expect(await screen.findByRole('note')).toHaveTextContent('活動已結束：老師的資料仍然可以看。')
  expect(screen.getAllByRole('button', { name: /講義|Justice|補充|Doing/ })).toHaveLength(4)
})
