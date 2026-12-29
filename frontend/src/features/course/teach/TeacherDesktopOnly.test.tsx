import { readFileSync } from 'node:fs'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { Link, Outlet, Route } from 'react-router-dom'
import { mockApi, renderAt } from '../../../testing/pageHarness'
import { CourseProjectorPage } from './ProjectorPages'
import { TeacherCoursePage } from './TeacherCoursePage'
import { TeacherDesktopOnly } from './TeacherDesktopOnly'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const desktopMatchMedia = window.matchMedia
afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, value: desktopMatchMedia }) })

function phone() {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }) })
}

const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '',
  code: '3CKTGE7Q', code_enabled: true, student_count: 0, activity_count: 0, available_actions: [],
}

function open() {
  const calls = mockApi({
    'GET /courses/c-1?role=teacher': course,
    'GET /courses/c-1/activities?role=teacher': { role: 'teacher', items: [] },
  })
  renderAt('/teach/courses/c-1', '/', null, <Route element={<TeacherDesktopOnly />}>
    <Route path="/teach/courses/:courseId" element={<TeacherCoursePage />} />
  </Route>)
  return calls
}

test('phone width shows S4m instead of the teacher course page', async () => {
  phone()
  const calls = open()
  expect(await screen.findByRole('heading', { name: '暫時不支援手機操作' })).toBeInTheDocument()
  expect(screen.getByText('老師的課程頁、出題和看學生的想法，目前只能在電腦上使用。請用電腦登入同一個帳號開啟。')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: '回首頁' })).toHaveAttribute('href', '/')
  expect(calls.some(call => call.key.startsWith('GET /courses/c-1'))).toBe(false)
})

test('a computer zoomed to 200% is as narrow as a phone and still gets the page', async () => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('max-width: 767px') || query === '(hover: hover) and (pointer: fine)', media: query, onchange: null,
    addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }) })
  open()
  expect(await screen.findByRole('heading', { level: 1, name: '科技倫理' })).toBeInTheDocument()
  expect(screen.queryByText('暫時不支援手機操作')).toBeNull()
})

test('desktop width renders the page', async () => {
  const calls = open()
  expect(await screen.findByRole('heading', { level: 1, name: '科技倫理' })).toBeInTheDocument()
  expect(screen.queryByText('暫時不支援手機操作')).toBeNull()
  await waitFor(() => expect(calls.some(call => call.key === 'GET /courses/c-1?role=teacher')).toBe(true))
})

// 投影頁是全螢幕、不包 AppShell：提示畫面若沒有自己的底色，就會露出舊版 body 的深紫漸層，深色字壓在深色底上。
// jsdom 不套用 CSS 檔、也不解 var()：這裡把 tokens.css 的值代進 placeholder-page.css 再掛進文件，讀算出來的樣式。
function withPlaceholderStyles(run: () => Promise<void>) {
  const tokens = new Map(Array.from(readFileSync(`${process.cwd()}/src/ui/tokens.css`, 'utf8').matchAll(/(--[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value.trim()]))
  const stylesheet = document.createElement('style')
  stylesheet.textContent = readFileSync(`${process.cwd()}/src/styles/placeholder-page.css`, 'utf8')
    .replace(/var\((--[\w-]+)\)/g, (token, name: string) => tokens.get(name) ?? token)
  document.head.append(stylesheet)
  return run().finally(() => stylesheet.remove())
}

test('on a full-screen teacher page (projector) the phone notice paints its own light page, a full screen high', () => withPlaceholderStyles(async () => {
  phone()
  mockApi({})
  renderAt('/teach/courses/c-1/projector', '/', null, <Route element={<TeacherDesktopOnly />}>
    <Route path="/teach/courses/:courseId/projector" element={<CourseProjectorPage />} />
  </Route>)
  const page = (await screen.findByRole('heading', { name: '暫時不支援手機操作' })).closest('main') as HTMLElement
  expect(getComputedStyle(page).backgroundColor).toBe('rgb(243, 243, 241)') // --ui-color-bg
  expect(getComputedStyle(page).minHeight).toMatch(/^100d?vh$/)
}))

test('inside the app shell the phone notice stays plain, on the shell\'s own background', () => withPlaceholderStyles(async () => {
  phone()
  mockApi({})
  renderAt('/teach/courses/c-1', '/', null, <Route element={<div className="app-shell"><Outlet /></div>}>
    <Route element={<TeacherDesktopOnly />}>
      <Route path="/teach/courses/:courseId" element={<TeacherCoursePage />} />
    </Route>
  </Route>)
  const page = (await screen.findByRole('heading', { name: '暫時不支援手機操作' })).closest('main') as HTMLElement
  expect(getComputedStyle(page).backgroundColor).toBe('transparent')
}))

describe('a window narrowed while a teacher page is open', () => {
  let narrow = false
  let changed: Array<() => void> = []
  beforeEach(() => {
    narrow = false
    changed = []
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
      get matches() { return narrow && query.includes('max-width: 767px') }, media: query,
      addEventListener(_: string, listener: () => void) { changed.push(listener) }, removeEventListener() {},
    }) })
  })
  const resize = (to: boolean) => act(() => { narrow = to; changed.forEach(listener => listener()) })

  function Editor() {
    return <main><input aria-label="標題" /><Link to="/teach/two">下一頁</Link></main>
  }
  function openEditor() {
    renderAt('/teach/one', '/', null, <Route element={<TeacherDesktopOnly />}>
      <Route path="/teach/one" element={<Editor />} />
      <Route path="/teach/two" element={<p>第二頁</p>} />
    </Route>)
  }

  test('shows the notice, and widening brings back what was being written', async () => {
    mockApi({})
    openEditor()
    const box = await screen.findByLabelText('標題')
    fireEvent.change(box, { target: { value: '打到一半' } })
    resize(true)
    expect(screen.getByRole('heading', { name: '暫時不支援手機操作' })).toBeInTheDocument()
    expect(box).not.toBeVisible()
    resize(false)
    expect(screen.queryByRole('heading', { name: '暫時不支援手機操作' })).toBeNull()
    expect(screen.getByLabelText('標題')).toBe(box)
    expect(box).toBeVisible()
    expect(box).toHaveValue('打到一半')
  })

  test('another page opened while narrow is not rendered', async () => {
    mockApi({})
    openEditor()
    const link = await screen.findByRole('link', { name: '下一頁' })
    resize(true)
    fireEvent.click(link)
    expect(screen.getByRole('heading', { name: '暫時不支援手機操作' })).toBeInTheDocument()
    expect(screen.queryByText('第二頁')).toBeNull()
  })
})
