import { act, fireEvent, screen, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { AppShell } from '../../../app/AppShell'
import { ApiError } from '../../../contract/classroomClient'
import { applyLocale } from '../../../i18n'
import { mockApi, renderAt, signedIn } from '../../../testing/pageHarness'
import { LanguageSwitcher, languageServer, switchLanguage } from '../../../testing/languageSwitch'
import { readableText } from '../../auth/testText'
import { StudentCoursePage } from './StudentCoursePage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const now = Math.floor(Date.now() / 1000)
const course = { role: 'student', id: 'c-1', name: '哲學導論', teacher_name: '王思齊', intro: '', code: '3CKTGE7Q', display_name: '小美' }
const card = (id: string, status: 'open' | 'scheduled' | 'ended', title: string) => ({
  id, title, status, 
  starts_at: status === 'scheduled' ? now + 3600 : now - 7200,
  ends_at: status === 'ended' ? now - 60 : now + 86400,
  progress: 'not_started',
})
const items = [
  card('o1', 'open', '第三週倫理討論'), card('o2', 'open', '說謊可以嗎？'),
  card('s1', 'scheduled', '器官該分給誰？'), card('e1', 'ended', 'AI 作品能參賽嗎？'),
]
const where = () => screen.getByTestId('where').textContent

const desktopMatchMedia = window.matchMedia
afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, value: desktopMatchMedia }) })
function phone() {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }) })
}

function open(overrides: Record<string, unknown> = {}, list = items, url = '/learn/courses/c-1') {
  mockApi({
    'GET /courses/c-1?role=student': { ...course, ...overrides },
    'GET /courses/c-1/activities?role=student': { role: 'student', items: list },
  })
  renderAt(url, '/learn/courses/:courseId', <StudentCoursePage />)
}

const section = (name: string) => screen.getByRole('region', { name })

test('groups activities into sections in order', async () => {
  open()
  expect(await screen.findByRole('heading', { level: 1, name: '哲學導論' })).toBeInTheDocument()
  expect(screen.getByText('王思齊')).toBeInTheDocument()
  // 「課程 / 課程名」：「課程」回首頁
  const path = screen.getByRole('navigation', { name: '課程路徑' })
  expect(within(path).getByRole('link', { name: '課程' })).toHaveAttribute('href', '/?tab=learn')
  expect(path).toHaveTextContent('課程 / 哲學導論')
  const headings = screen.getAllByRole('heading', { level: 2 }).map(h => h.textContent)
  expect(headings).toEqual(['進行中', '即將開始', '已結束'])
  expect(within(section('進行中')).getByText('第三週倫理討論')).toBeInTheDocument()
  expect(within(section('進行中')).getByText('說謊可以嗎？')).toBeInTheDocument()
  expect(within(section('即將開始')).getByText('器官該分給誰？')).toBeInTheDocument()
  expect(within(section('已結束')).getByText('AI 作品能參賽嗎？')).toBeInTheDocument()
})

test('empty sections are hidden and no activities says so', async () => {
  open({}, [])
  expect(await screen.findByText('老師還沒有開放活動')).toBeInTheDocument()
  expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
})

test('desktop open card is a whole-card link and keeps the start button', async () => {
  open()
  const start = (await within(await screen.findByRole('region', { name: '進行中' })).findAllByRole('link', { name: /開始/ }))[0]
  expect(start).toHaveAttribute('href', '/learn/activities/o1')
  const article = start.closest('article') as HTMLElement
  // The title link stretches over the whole card (CSS ::after); the button stays on top of it.
  const card = within(article).getByRole('link', { name: '第三週倫理討論' })
  expect(card).toHaveAttribute('href', '/learn/activities/o1')
  expect(card).toHaveClass('learn-card__stretch')
  expect(within(article).getAllByRole('link')).toHaveLength(2)
  expect(article).toHaveTextContent('開放到')
})

test('phone open card is a whole-card link without buttons', async () => {
  phone()
  open()
  const link = await screen.findByRole('link', { name: /第三週倫理討論/ })
  expect(link).toHaveAttribute('href', '/learn/activities/o1')
  expect(link).toHaveTextContent('開放到')
  expect(screen.queryByRole('link', { name: /^開始/ })).toBeNull()
  expect(screen.queryAllByRole('button').filter(button => button.closest('article'))).toHaveLength(0)
})

test('scheduled cards have no link or button', async () => {
  open()
  const region = await screen.findByRole('region', { name: '即將開始' })
  expect(within(region).queryAllByRole('link')).toHaveLength(0)
  expect(within(region).queryAllByRole('button')).toHaveLength(0)
  expect(section('即將開始')).toHaveTextContent('開放')
})

test('fb015: an ended activity links to its page, where the student reads back the dialogue', async () => {
  open()
  const region = await screen.findByRole('region', { name: '已結束' })
  expect(within(region).getByRole('link', { name: /AI 作品能參賽嗎？/ })).toHaveAttribute('href', '/learn/activities/e1')
  expect(within(region).queryAllByRole('button')).toHaveLength(0)
  expect(section('已結束')).toHaveTextContent('結束')
})

test('filter chips count and filter', async () => {
  open()
  const chips = await screen.findByRole('group', { name: '篩選活動' })
  expect(within(chips).getAllByRole('button').map(button => button.textContent)).toEqual(['全部 4', '進行中 2', '即將開始 1', '已結束 1'])
  fireEvent.click(within(chips).getByRole('button', { name: '即將開始 1' }))
  expect(where()).toBe('/learn/courses/c-1?filter=scheduled')
  expect(screen.queryByRole('region', { name: '進行中' })).toBeNull()
  expect(screen.getByRole('region', { name: '即將開始' })).toBeInTheDocument()
})

test('code box hidden when code is null and copy works when present', async () => {
  const writeText = jest.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  open()
  expect(await screen.findByText('3CKTGE7Q')).toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '複製課程代碼' })) })
  expect(writeText).toHaveBeenCalledWith('3CKTGE7Q')
})

test('no code box when the code is turned off', async () => {
  open({ code: null })
  await screen.findByRole('heading', { level: 1, name: '哲學導論' })
  expect(screen.queryByText('課程代碼')).toBeNull()
})

test('no progress wording yet', async () => {
  open()
  await screen.findByRole('heading', { level: 1, name: '哲學導論' })
  expect(document.body).not.toHaveTextContent(/已完成|沒有參加|對話中|繼續對話|察看我的想法|已截止/)
})

test('unknown course shows not found', async () => {
  mockApi({
    'GET /courses/c-1?role=student': () => { throw new ApiError(404, 'COURSE_NOT_FOUND') },
    'GET /courses/c-1/activities?role=student': () => { throw new ApiError(404, 'COURSE_NOT_FOUND') },
  })
  renderAt('/learn/courses/c-1', '/learn/courses/:courseId', <StudentCoursePage />)
  expect(await screen.findByRole('heading', { name: '找不到這門課' })).toBeInTheDocument()
})

test('es locale renders without Chinese', async () => {
  await applyLocale('es')
  mockApi({
    'GET /auth/me': { ...signedIn, locale: 'es' },
    'GET /courses/c-1?role=student': { ...course, name: 'Ethics', teacher_name: 'Ana' },
    'GET /courses/c-1/activities?role=student': { role: 'student', items: [card('o1', 'open', 'Trolley'), card('s1', 'scheduled', 'Organs'), card('e1', 'ended', 'Lies')] },
  })
  renderAt('/learn/courses/c-1', '/learn/courses/:courseId', <StudentCoursePage />)
  expect(await screen.findByRole('heading', { level: 1, name: 'Ethics' })).toBeInTheDocument()
  expect(readableText(document.body)).not.toMatch(/[\u3400-\u9fff\u3000-\u303f\u30fb\uff00-\uffef]/)
})


test('empty filter explains itself', async () => {
  open({}, [card('o1', 'open', '第三週倫理討論')], '/learn/courses/c-1?filter=ended')
  expect(await screen.findByText('沒有符合的活動')).toBeInTheDocument()
})

// P33：手機頂部列是「‹ 首頁」（畫布 S5m）：首頁已經沒有課程分頁
test('the phone top bar goes back to home', async () => {
  phone()
  mockApi({ 'GET /courses/c-1?role=student': course, 'GET /courses/c-1/activities?role=student': { role: 'student', items } })
  renderAt('/learn/courses/c-1', '/unused', null, <Route element={<AppShell />}><Route path="/learn/courses/:courseId" element={<StudentCoursePage />} /></Route>)
  // 底部導覽也有一個「首頁」，一開始就在；頂部列的返回連結要等頁面把返回目標設好才出現，所以要等的是頂部列那一個。
  const back = await within(await screen.findByRole('banner')).findByRole('link', { name: '首頁' })
  expect(back).toHaveAttribute('href', '/')
})

test('a translated course name shows its original only when asked for', async () => {
  open({ name: 'Introducción a la filosofía', original_name: '哲學導論', intro: 'Leemos dilemas\ny discutimos.' })
  expect(await screen.findByRole('heading', { level: 1, name: 'Introducción a la filosofía' })).toBeInTheDocument()
  expect(screen.queryByText(/哲學導論$/, { selector: 'p' })).toBeNull()
  expect(screen.getByText(/Leemos dilemas/)).toHaveClass('learn-intro')
  fireEvent.click(screen.getByRole('button', { name: '看原文' }))
  expect(screen.getByText('原名：哲學導論')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '看譯文' }))
  expect(screen.queryByText('原名：哲學導論')).toBeNull()
})

test('one press shows the original of both the course name and its introduction', async () => {
  open({ name: 'Ética', original_name: '倫理學', intro: 'Un curso de ética', original_intro: '倫理課', intro_origin: 'ai', intro_lang: 'es', original_intro_lang: 'zh-Hant' })
  await screen.findByText('Un curso de ética')
  expect(screen.queryByText('原名：倫理學')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '看原文' }))
  expect(screen.getByText('原名：倫理學')).toBeInTheDocument()
  expect(screen.getByText('倫理課')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '看原文' })).toBeNull()
})

test.each([
  ['in_progress', '繼續'],
  ['completed', '查看'],
])('an open activity the student has %s is not offered as a new start', async (progress, label) => {
  open({}, [{ ...card('o1', 'open', '第三週倫理討論'), progress }])
  const region = await screen.findByRole('region', { name: '進行中' })
  expect(within(region).getByRole('link', { name: new RegExp('^' + label) })).toHaveAttribute('href', '/learn/activities/o1')
  expect(within(region).queryByRole('link', { name: /開始/ })).toBeNull()
})

test('an empty description and an untranslated name add nothing', async () => {
  open({ intro: '  ', original_name: null })
  await screen.findByRole('heading', { level: 1, name: '哲學導論' })
  expect(screen.queryByText(/^原名/)).toBeNull()
  expect(document.querySelector('.learn-intro')).toBeNull()
})

test('a machine-translated introduction says so and shows the original', async () => {
  open({ intro: 'Un curso de ética', original_intro: '倫理課', intro_origin: 'ai', intro_lang: 'es', original_intro_lang: 'zh-Hant' })
  const intro = await screen.findByText('Un curso de ética')
  expect(intro).toHaveAttribute('lang', 'es')
  expect(screen.getByText('機器翻譯')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '看原文' }))
  expect(screen.getByText('倫理課')).toHaveAttribute('lang', 'zh-Hant')
  expect(screen.queryByText('Un curso de ética')).toBeNull()
})

test('cards change section by themselves when an activity opens or ends', async () => {
  const at = Date.now() / 1000 + 0.3
  const over = () => Date.now() / 1000 > at
  mockApi({
    'GET /courses/c-1?role=student': course,
    'GET /courses/c-1/activities?role=student': () => ({ role: 'student', items: [
      { ...card('o1', over() ? 'ended' : 'open', '快到期的'), ends_at: at },
      { ...card('s1', over() ? 'open' : 'scheduled', '快開始的'), starts_at: at },
    ] }),
  })
  renderAt('/learn/courses/c-1', '/learn/courses/:courseId', <StudentCoursePage />)
  expect(within(await screen.findByRole('region', { name: '進行中' })).getByText('快到期的')).toBeInTheDocument()
  expect(within(section('即將開始')).getByText('快開始的')).toBeInTheDocument()
  expect(await within(section('進行中')).findByText('快開始的', {}, { timeout: 3500 })).toBeInTheDocument()
  expect(within(section('已結束')).getByText('快到期的')).toBeInTheDocument()
})

test('switching language changes the course name, the intro and the activity titles, and keeps the filter', async () => {
  const server = languageServer()
  mockApi({
    ...server.routes,
    'GET /courses/c-1?role=student': () => ({ ...course, name: server.say('哲學導論', 'Introduction to Philosophy'), intro: server.say('一起想問題', 'Thinking together') }),
    'GET /courses/c-1/activities?role=student': () => ({ role: 'student', items: [card('o1', 'open', server.say('第三週倫理討論', 'Week 3 ethics')), card('e1', 'ended', 'x')] }),
  })
  renderAt('/learn/courses/c-1?filter=open', '/learn/courses/:courseId', <><LanguageSwitcher /><StudentCoursePage /></>)
  expect(await screen.findByRole('heading', { level: 1, name: '哲學導論' })).toBeInTheDocument()
  await switchLanguage('en')
  expect(await screen.findByRole('heading', { level: 1, name: 'Introduction to Philosophy' })).toBeInTheDocument()
  expect(screen.getByText('Thinking together')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Week 3 ethics' })).toBeInTheDocument()
  expect(where()).toBe('/learn/courses/c-1?filter=open')
  await act(async () => { await applyLocale('zh-Hant') })
})
