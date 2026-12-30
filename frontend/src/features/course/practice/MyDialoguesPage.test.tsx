/** @jest-environment <rootDir>/test/taipeiTimeEnvironment.cjs */
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { ApiError } from '../../../contract/classroomClient'
import { LanguageSwitcher, languageServer, switchLanguage } from '../../../testing/languageSwitch'
import { mockApi, renderAt, signedIn } from '../../../testing/pageHarness'
import { MyDialoguesPage, type Dialogue } from './MyDialoguesPage'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  const api = jest.fn()
  return {
    ApiError: actual.ApiError, api, command: jest.fn(), setCSRF: jest.fn(),
    typedApi: (path: string, method: string, options: { path: { attempt_id: string } }) =>
      api(path.replace('{attempt_id}', options.path.attempt_id), method),
  }
})

const BANK = [
  { id: 'llm-school', title: '語言模型與學校學習', body: '請問在 2026 年的現在，我們在學校的學習是不是也要開放使用語言模型？', category: 'tech', recommended: true },
  { id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。你會拉下拉桿嗎？', category: 'life', recommended: true },
  { id: 'lie-to-save-friend', title: '說謊救朋友', body: '你的朋友躲進了你家。你會說謊嗎？', category: 'honesty', recommended: true },
  { id: 'ship-of-theseus', title: '忒修斯之船', body: '全部換完之後，它還是同一艘船嗎？', category: 'self', recommended: true },
]
// 比六題多：第一次進來和訪客全部列出，手機「還可以聊這些」只放其中六題
const MANY = Array.from({ length: 10 }, (_, index) => ({
  id: `topic-${index + 1}`, title: `題目 ${index + 1}`, body: `第 ${index + 1} 題的情境。`, category: 'tech', recommended: true,
}))
const NOT_RECOMMENDED = { id: 'not-recommended', title: '不推薦的題目', body: '只在全部題目裡出現。', category: 'self', recommended: false }
const cardTitles = () => screen.getAllByRole('button', { name: /開始練習/ }).map(card => card.querySelector('b')?.textContent ?? '')
// 2026-11-13（五）12:00 台北
const THURSDAY = Date.UTC(2026, 10, 13, 4, 0) / 1000
const dialogue = (extra: Partial<Dialogue> = {}): Dialogue => ({
  activity_id: 'a-1', attempt_id: 't-1', topic_id: 'llm-school', title: '語言模型與學校學習',
  body: '請問在 2026 年的現在，我們在學校的學習是不是也要開放使用語言模型？', category: 'tech',
  status: 'in_progress', created_at: THURSDAY, updated_at: THURSDAY,
  conclusion: null, conclusion_unconfirmed: false, available_actions: ['delete'], ...extra,
})
const quota = (used: number) => ({ limit: 5, used_today: used, remaining: 5 - used })

const desktopMatchMedia = window.matchMedia
afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, value: desktopMatchMedia }) })
function phone() {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: query.includes('max-width: 767px'), media: query, onchange: null, addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }) })
}

const where = () => screen.getByTestId('where').textContent

function open(dialogues: unknown[] = [], used = 0, routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /solo/practice/bank': BANK,
    'GET /solo/practice': { dialogues, quota: quota(used) },
    ...routes,
  })
  renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
  return calls
}

describe('first time (MyDialogFirst)', () => {
  test('every topic is a card that starts a dialogue', async () => {
    const calls = open([], 0, { 'POST /solo/practice': { activity_id: 'a-9', attempt_id: 't-9', resumed: false } })
    expect(await screen.findByRole('heading', { level: 1, name: '我的練習' })).toBeInTheDocument()
    // 標題要等題庫和列表都回來才出現
    expect(await screen.findByRole('heading', { name: '挑一個題目開始' })).toBeInTheDocument()
    const cards = screen.getAllByRole('button', { name: /開始練習/ })
    expect(cards).toHaveLength(4)
    expect(cards[1]).toHaveTextContent('電車難題')
    expect(cards[1]).toHaveTextContent('生命與責任')
    expect(cards[1]).toHaveTextContent('一輛失控的電車')
    await act(async () => { fireEvent.click(cards[1]) })
    expect(calls.find(call => call.key === 'POST /solo/practice')?.body).toEqual({ bank_item_id: 'trolley' })
    await waitFor(() => expect(where()).toBe('/learn/activities/a-9/dialogue'))
    expect(screen.getByTestId('where')).toHaveAttribute('data-state', JSON.stringify({ resumed: false }))
  })

  test('a larger bank lists every recommended topic in bank order, the same on each visit', async () => {
    const all = MANY.map(topic => topic.title)
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.99)
    try {
      open([], 0, { 'GET /solo/practice/bank': [...MANY, NOT_RECOMMENDED] })
      await screen.findByRole('heading', { name: '挑一個題目開始' })
      // 不推薦的題目只留給挑題視窗
      expect(cardTitles()).toEqual(all)
      cleanup()

      random.mockReturnValue(0)
      open([], 0, { 'GET /solo/practice/bank': [...MANY, NOT_RECOMMENDED] })
      await screen.findByRole('heading', { name: '挑一個題目開始' })
      expect(cardTitles()).toEqual(all)
    } finally {
      random.mockRestore()
    }
  })
})

describe('with dialogues (MyDialogList)', () => {
  test('continues and reviews practices when an older backend omits available actions', async () => {
    function legacyDialogue(extra: Partial<Dialogue> = {}) {
      const record: Partial<Dialogue> = dialogue(extra)
      delete record.available_actions
      return record
    }

    open([
      legacyDialogue(),
      legacyDialogue({ activity_id: 'a-2', attempt_id: 't-2', status: 'completed' }),
    ], 2)
    const list = await screen.findByRole('list', { name: '最近的練習' })
    expect(within(list).getByRole('link', { name: /繼續練習/ })).toHaveAttribute('href', '/learn/activities/a-1/dialogue')
    expect(within(list).getByRole('link', { name: /看回顧/ })).toHaveAttribute('href', '/learn/activities/a-2/dialogue')
    expect(within(list).queryByRole('button', { name: /管理練習/ })).not.toBeInTheDocument()
  })

  test('dialogue cards show the topic, status, date and the right link', async () => {
    open([
      dialogue(),
      dialogue({ activity_id: 'a-2', attempt_id: 't-2', topic_id: 'trolley', title: '電車難題', body: '一輛失控的電車正駛向五名工人。你會拉下拉桿嗎？', category: 'life', status: 'completed' }),
    ], 2)
    const list = await screen.findByRole('list', { name: '最近的練習' })
    const [first, second] = within(list).getAllByRole('listitem')
    expect(first).toHaveTextContent('語言模型與學校學習')
    expect(first).toHaveTextContent('練習中')
    expect(first).toHaveTextContent('請問在 2026 年')
    // fb009：要看得出哪一年、幾點開始
    expect(first).toHaveTextContent(/開始於 2026\/11\/13（五）\d{2}:\d{2}/)
    expect(within(first).getByRole('link', { name: /繼續練習/ })).toHaveAttribute('href', '/learn/activities/a-1/dialogue')
    expect(second).toHaveTextContent('已完成')
    expect(within(second).getByRole('link', { name: /看回顧/ })).toHaveAttribute('href', '/learn/activities/a-2/dialogue')
    expect(screen.getByText('今天還能開 3 段')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /最近的練習/ })).toHaveTextContent('2')
  })

  test('「還可以聊這些」lists only topics never started, two on a computer', async () => {
    open([dialogue(), dialogue({ activity_id: 'a-2', topic_id: 'trolley', status: 'completed' })], 2)
    const more = await screen.findByRole('region', { name: '還可以聊這些' })
    expect(within(more).getAllByRole('button', { name: /開始練習/ }).map(card => card.textContent))
      .toEqual([expect.stringContaining('說謊救朋友'), expect.stringContaining('忒修斯之船')])
  })

  test('the section disappears once every topic has been started', async () => {
    open(BANK.map((topic, index) => dialogue({ activity_id: `a-${index}`, topic_id: topic.id })), 4)
    await screen.findByRole('list', { name: '最近的練習' })
    expect(screen.queryByRole('region', { name: '還可以聊這些' })).toBeNull()
  })

  test('新練習 opens the picker; picking a topic previews it and starts it', async () => {
    const calls = open([dialogue()], 1, { 'POST /solo/practice': { activity_id: 'a-7', attempt_id: 't-7' } })
    fireEvent.click(await screen.findByRole('button', { name: '新練習' }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    // Figma M3：電腦版是 820 寬的左清單右預覽
    expect(picker).toHaveClass('dialog__panel--wide')
    expect(within(picker).getByText('送出第一封訊息後，練習會出現在「我的練習」· 今天還能開 4 段')).toBeInTheDocument()
    fireEvent.click(within(picker).getByRole('option', { name: /忒修斯之船/ }))
    expect(within(picker).getByText('全部換完之後，它還是同一艘船嗎？')).toBeInTheDocument()
    expect(within(picker).getByText('沒有標準答案。蘇格拉底會從這個問題出發，問你為什麼這樣想。')).toBeInTheDocument()
    await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: '開始練習' })) })
    expect(calls.find(call => call.key === 'POST /solo/practice')?.body).toEqual({ bank_item_id: 'ship-of-theseus' })
    await waitFor(() => expect(where()).toBe('/learn/activities/a-7/dialogue'))
  })

  test('看全部題目 opens the same picker; cancel closes it', async () => {
    open([dialogue()], 1)
    fireEvent.click(await screen.findByRole('button', { name: '看全部題目' }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    fireEvent.click(within(picker).getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('no new dialogues left today (MyDialogQuota)', () => {
  test('new dialogue is off, the notice explains, topic cards say come back tomorrow', async () => {
    open([dialogue()], 5)
    expect(await screen.findByRole('button', { name: '新練習' })).toBeDisabled()
    expect(screen.getByText('今天的 5 次新練習用完了，明天再來。之前的練習可以繼續。')).toHaveAttribute('role', 'status')
    const more = screen.getByRole('region', { name: '還可以聊這些' })
    const cards = within(more).getAllByRole('button').filter(button => button.textContent !== '看全部題目')
    expect(cards).toHaveLength(2)
    for (const card of cards) {
      expect(card).toBeDisabled()
      expect(card).toHaveTextContent('明天再來')
    }
    expect(screen.getByRole('link', { name: /繼續練習/ })).toBeInTheDocument()
  })

  test('a limit hit while starting reloads the quota and explains it', async () => {
    let used = 4
    mockApi({
      'GET /solo/practice/bank': BANK,
      'GET /solo/practice': () => ({ dialogues: [dialogue()], quota: quota(used) }),
      'POST /solo/practice': () => { used = 5; throw new ApiError(429, 'PRACTICE_DAILY_LIMIT') },
    })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    const more = await screen.findByRole('region', { name: '還可以聊這些' })
    await act(async () => { fireEvent.click(within(more).getAllByRole('button', { name: /開始練習/ })[0]) })
    expect(await screen.findByText('今天的 5 次新練習用完了，明天再來。之前的練習可以繼續。')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '新練習' })).toBeDisabled())
  })

  // 回饋：沒有系統 AI 金鑰時，錯誤原本放在所有卡片下面，第一次練習的畫面要往下捲才看得到
  test('practice unavailable pops up a notice that stays on the page', async () => {
    open([], 0, { 'POST /solo/practice': () => { throw new ApiError(503, 'PRACTICE_UNAVAILABLE') } })
    const cards = await screen.findAllByRole('button', { name: /開始練習/ })
    await act(async () => { fireEvent.click(cards[0]) })
    const notice = await screen.findByRole('dialog', { name: '沒辦法開始練習' })
    expect(notice).toHaveTextContent('練習暫時無法使用，請稍後再試。')
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(within(notice).getByRole('button', { name: '知道了' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(where()).toBe('/my-dialogues')
  })

  test('a start that fails in the picker closes the picker and pops up the notice', async () => {
    open([dialogue()], 1, { 'POST /solo/practice': () => { throw new ApiError(503, 'PRACTICE_UNAVAILABLE') } })
    fireEvent.click(await screen.findByRole('button', { name: '新練習' }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    fireEvent.click(within(picker).getByRole('option', { name: /忒修斯之船/ }))
    await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: '開始練習' })) })
    expect(screen.queryByRole('dialog', { name: '挑一個想聊的題目' })).toBeNull()
    expect(screen.getByRole('dialog', { name: '沒辦法開始練習' })).toHaveTextContent('練習暫時無法使用，請稍後再試。')
  })
})

describe('guest (MyDialogGuest)', () => {
  test('a guest sees the sign-up invitation and locked topics, and never asks for a list', async () => {
    const calls = mockApi({
      'GET /auth/me': { ...signedIn, kind: 'guest', email: '' },
      'GET /solo/practice/bank': BANK,
    })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    expect(await screen.findByText('註冊帳號，就能隨時跟蘇格拉底練習')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '註冊帳號' })).toHaveAttribute('href', '/guest/register')
    // 邀請文字一開始就有；鎖住的題目要等題庫回來才畫出來，所以這裡要等。
    const locked = await screen.findByRole('region', { name: '註冊後可以聊這些' })
    for (const card of within(locked).getAllByRole('button')) {
      expect(card).toBeDisabled()
      expect(card).toHaveTextContent('註冊後可以開始')
    }
    expect(calls.some(call => call.key === 'GET /solo/practice')).toBe(false)
  })

  test('a guest sees every recommended topic locked, in bank order', async () => {
    mockApi({
      'GET /auth/me': { ...signedIn, kind: 'guest', email: '' },
      'GET /solo/practice/bank': [...MANY, NOT_RECOMMENDED],
    })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    const locked = await screen.findByRole('region', { name: '註冊後可以聊這些' })
    expect(within(locked).getAllByRole('button').map(card => card.querySelector('b')?.textContent))
      .toEqual(MANY.map(topic => topic.title))
  })
})

describe('phone', () => {
  test('the scan / code / join row sits on top of the page', async () => {
    phone()
    open([dialogue()], 1)
    expect(await screen.findByRole('button', { name: '掃描' })).toBeInTheDocument()
    expect(screen.getByLabelText('課程代碼')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '加入' })).toBeInTheDocument()
  })

  test('「還可以聊這些」shows at most six topics never started, a random six on each visit', async () => {
    phone()
    const random = jest.spyOn(Math, 'random').mockReturnValue(0)
    try {
      open([dialogue({ topic_id: 'topic-1' })], 1, { 'GET /solo/practice/bank': MANY })
      const more = await screen.findByRole('region', { name: '還可以聊這些' })
      expect(within(more).getAllByRole('button', { name: /開始練習/ }).map(card => card.querySelector('b')?.textContent))
        .toEqual(['題目 2', '題目 3', '題目 4', '題目 5', '題目 6', '題目 7'])
    } finally {
      random.mockRestore()
    }
  })

  test('the picker is a list that opens one topic at a time', async () => {
    phone()
    open([dialogue()], 1, { 'POST /solo/practice': { activity_id: 'a-8', attempt_id: 't-8' } })
    fireEvent.click(await screen.findByRole('button', { name: /新練習/ }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    expect(picker).not.toHaveClass('dialog__panel--wide')
    const trolley = within(picker).getByRole('button', { name: /電車難題/ })
    expect(trolley).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trolley)
    expect(trolley).toHaveAttribute('aria-expanded', 'true')
    expect(within(picker).getByText('一輛失控的電車正駛向五名工人。你會拉下拉桿嗎？')).toBeInTheDocument()
    await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: '開始練習' })) })
    await waitFor(() => expect(where()).toBe('/learn/activities/a-8/dialogue'))
  })
})

test('a failed list load says so', async () => {
  mockApi({
    'GET /solo/practice/bank': BANK,
    'GET /solo/practice': () => { throw new ApiError(500, 'BOOM') },
  })
  renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
  expect(await screen.findByRole('alert')).toHaveTextContent('我的練習沒有載入成功。')
})

test('a failed topic-bank load says so instead of showing an empty start page', async () => {
  mockApi({
    'GET /solo/practice/bank': () => { throw new ApiError(500, 'BOOM') },
    'GET /solo/practice': { dialogues: [], quota: quota(0) },
  })
  renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
  expect(await screen.findByRole('alert')).toHaveTextContent('我的練習沒有載入成功。')
  expect(screen.queryByRole('heading', { name: '挑一個題目開始' })).toBeNull()
  expect(screen.queryByRole('button', { name: '新練習' })).toBeNull()
})

test('a guest whose topic bank fails to load is told so under the invitation', async () => {
  mockApi({
    'GET /auth/me': { ...signedIn, kind: 'guest', email: '' },
    'GET /solo/practice/bank': () => { throw new ApiError(500, 'BOOM') },
  })
  renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
  expect(await screen.findByRole('alert')).toHaveTextContent('我的練習沒有載入成功。')
  expect(screen.getByRole('link', { name: '註冊帳號' })).toBeInTheDocument()
  expect(screen.queryByRole('heading', { name: '註冊後可以聊這些' })).toBeNull()
})

test('看全部題目 lists every topic; the cards only show the recommended ones', async () => {
  const extra = { id: 'extra-topic', title: '不推薦的題目', body: '只在全部題目裡出現。', category: 'self', recommended: false }
  mockApi({
    'GET /solo/practice/bank': [...BANK, extra],
    'GET /solo/practice': { dialogues: [dialogue()], quota: quota(1) },
  })
  renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
  fireEvent.click(await screen.findByRole('button', { name: '看全部題目' }))
  const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
  expect(within(picker).getByRole('option', { name: /不推薦的題目/ })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: '還可以聊這些' })).not.toHaveTextContent('不推薦的題目')
})

// 使用者回饋 fb009：最近的練習依開始時間排，可以照狀態、標籤、開始日期篩
describe('filtering and ordering recent dialogues', () => {
  const DAY = 24 * 60 * 60
  const three = () => [
    dialogue({ activity_id: 'a-old', topic_id: 'trolley', title: '電車難題', category: 'life', status: 'completed', created_at: THURSDAY - 10 * DAY }),
    dialogue({ activity_id: 'a-new', created_at: THURSDAY }),
    dialogue({ activity_id: 'a-mid', topic_id: 'lie-to-save-friend', title: '說謊救朋友', category: 'honesty', created_at: THURSDAY - 5 * DAY }),
  ]
  const titles = () => within(screen.getByRole('list', { name: '最近的練習' })).getAllByRole('heading').map(heading => heading.textContent)
  const day = (seconds: number) => {
    const date = new Date(seconds * 1000)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }

  const status = () => within(screen.getByRole('group', { name: '狀態' })).getAllByRole('button').map(button => button.textContent)
  const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
  const toggle = () => screen.getByRole('button', { name: /^篩選( \d+ 項已套用)?$/ })
  async function openPanel(dialogues: unknown[] = three()) {
    open(dialogues, 1)
    await screen.findByRole('list', { name: '最近的練習' })
    fireEvent.click(toggle())
  }

  test('the panel opens and closes only with 篩選; picking an option keeps it open', async () => {
    open(three(), 1)
    await screen.findByRole('list', { name: '最近的練習' })
    const panel = document.getElementById(toggle().getAttribute('aria-controls') as string)
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
    expect(panel).not.toBeVisible()
    fireEvent.click(toggle())
    expect(toggle()).toHaveAttribute('aria-expanded', 'true')
    expect(panel).toBeVisible()
    press('誠實')
    expect(screen.getByRole('button', { name: '誠實', pressed: true })).toBeVisible()
    fireEvent.click(toggle())
    expect(panel).not.toBeVisible()
  })

  test('newest start first by default, oldest first on request', async () => {
    await openPanel()
    expect(titles()).toEqual(['語言模型與學校學習', '說謊救朋友', '電車難題'])
    press('舊的在前')
    expect(titles()).toEqual(['電車難題', '說謊救朋友', '語言模型與學校學習'])
    // 排序不算篩選：按鈕沒有數量，也沒有「清除篩選」
    expect(toggle()).toHaveTextContent(/^篩選$/)
    expect(screen.queryByRole('button', { name: '清除篩選' })).toBeNull()
  })

  test('status buttons narrow the list and count what the tag and time leave', async () => {
    await openPanel()
    expect(status()).toEqual(['全部 3', '練習中 2', '已完成 1'])
    press('已完成 1')
    expect(titles()).toEqual(['電車難題'])
    expect(screen.getByText('符合的練習 1 段，共 3 段', { selector: '[aria-hidden]' })).toBeVisible()
    expect(toggle()).toHaveTextContent(/^篩選$/)
    press('誠實')
    expect(status()).toEqual(['全部 1', '練習中 1', '已完成 0'])
    expect(screen.queryByRole('list', { name: '最近的練習' })).toBeNull()
    expect(screen.getByText('沒有符合篩選的練習。')).toBeInTheDocument()
    press('全部 1')
    expect(titles()).toEqual(['說謊救朋友'])
  })

  test('篩選 shows how many of tag and time apply; clearing resets all but the order and returns focus', async () => {
    await openPanel()
    press('舊的在前')
    press('誠實')
    expect(toggle()).toHaveTextContent('篩選 1')
    press('自訂日期…')
    // 還沒填日期，等於沒有套用
    expect(toggle()).toHaveTextContent('篩選 1')
    fireEvent.change(screen.getByLabelText('從'), { target: { value: day(THURSDAY - 5 * DAY) } })
    expect(toggle()).toHaveTextContent('篩選 2')
    press('清除篩選')
    expect(toggle()).toHaveTextContent(/^篩選$/)
    expect(toggle()).toHaveFocus()
    expect(titles()).toEqual(['電車難題', '說謊救朋友', '語言模型與學校學習'])
    expect(screen.queryByLabelText('從')).toBeNull()
    expect(screen.queryByRole('button', { name: '清除篩選' })).toBeNull()
  })

  test('clearing puts the status back to 全部 and empties the custom dates', async () => {
    await openPanel()
    press('自訂日期…')
    fireEvent.change(screen.getByLabelText('從'), { target: { value: day(THURSDAY - 5 * DAY) } })
    fireEvent.change(screen.getByLabelText('到'), { target: { value: day(THURSDAY) } })
    press('練習中 2')
    press('清除篩選')
    expect(screen.getByRole('button', { name: '全部 3', pressed: true })).toBeInTheDocument()
    expect(titles()).toHaveLength(3)
    press('自訂日期…')
    expect(screen.getByLabelText('從')).toHaveValue('')
    expect(screen.getByLabelText('到')).toHaveValue('')
  })

  test('with the panel closed, the result is still announced and 篩選 says what its number means', async () => {
    await openPanel()
    press('誠實')
    fireEvent.click(toggle())
    expect(toggle()).toHaveAccessibleName('篩選 1 項已套用')
    expect(screen.getByRole('status')).toHaveTextContent('符合的練習 1 段，共 3 段')
    press('已完成 0')
    expect(screen.getByRole('status')).toHaveTextContent('符合的練習 0 段，共 3 段')
  })

  test('with no match, 清除篩選 sits under the message while the panel is closed, and only in the panel while it is open', async () => {
    await openPanel()
    press('自我與身分')
    const message = () => screen.getByText('沒有符合篩選的練習。').parentElement as HTMLElement
    expect(screen.getAllByRole('button', { name: '清除篩選' })).toHaveLength(1)
    expect(within(message()).queryByRole('button')).toBeNull()
    fireEvent.click(toggle())
    expect(screen.getAllByRole('button', { name: '清除篩選' })).toHaveLength(1)
    fireEvent.click(within(message()).getByRole('button', { name: '清除篩選' }))
    expect(titles()).toHaveLength(3)
    expect(toggle()).toHaveTextContent(/^篩選$/)
    expect(toggle()).toHaveFocus()
    expect(toggle()).toHaveAttribute('aria-expanded', 'false')
  })

  test('a custom date range keeps the dialogues started on those days, both ends included', async () => {
    await openPanel()
    expect(screen.queryByLabelText('從')).toBeNull()
    press('自訂日期…')
    fireEvent.change(screen.getByLabelText('從'), { target: { value: day(THURSDAY - 5 * DAY) } })
    expect(titles()).toEqual(['語言模型與學校學習', '說謊救朋友'])
    fireEvent.change(screen.getByLabelText('到'), { target: { value: day(THURSDAY - 5 * DAY) } })
    expect(titles()).toEqual(['說謊救朋友'])
    // 換回「不限時間」就不再看自訂日期
    press('不限時間')
    expect(titles()).toHaveLength(3)
  })

  test.each([['最近 7 天', 7], ['最近 30 天', 30]])('%s counts whole local days, today included', async (name, days) => {
    // 當地當天的 00:00 與前一天的 23:59：差一分鐘，只有前者在範圍內
    const start = new Date()
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() - (days - 1))
    const first = start.getTime() / 1000
    await openPanel([
      dialogue({ activity_id: 'a-today', title: '今天', created_at: Math.floor(Date.now() / 1000) }),
      dialogue({ activity_id: 'a-first', title: '第一天', created_at: first }),
      dialogue({ activity_id: 'a-before', title: '前一天', created_at: first - 60 }),
    ])
    press(name)
    expect(titles()).toEqual(['今天', '第一天'])
    expect(toggle()).toHaveTextContent('篩選 1')
  })
})

// 使用者回饋 fb008：挑題時看得出哪些聊過，可以回去看，不是只能再開一段
describe('topics already talked about, in the picker', () => {
  test('a finished topic is marked and offers its review next to a new dialogue', async () => {
    const calls = open([
      dialogue({ activity_id: 'a-2', topic_id: 'trolley', title: '電車難題', category: 'life', status: 'completed' }),
      dialogue({ activity_id: 'a-3', topic_id: 'ship-of-theseus', status: 'in_progress' }),
    ], 2, { 'POST /solo/practice': { activity_id: 'a-9', attempt_id: 't-9' } })
    fireEvent.click(await screen.findByRole('button', { name: '新練習' }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    expect(within(picker).getByRole('option', { name: /電車難題/ })).toHaveTextContent('已完成')
    expect(within(picker).getByRole('option', { name: /忒修斯之船/ })).toHaveTextContent('練習中')
    expect(within(picker).getByRole('option', { name: /說謊救朋友/ })).not.toHaveTextContent(/已完成|練習中/)

    fireEvent.click(within(picker).getByRole('option', { name: /電車難題/ }))
    expect(within(picker).getByText(/你在 2026\/11\/13（五）\d{2}:\d{2} 聊過這題/)).toBeInTheDocument()
    expect(within(picker).getByRole('link', { name: /看回顧/ })).toHaveAttribute('href', '/learn/activities/a-2/dialogue')
    expect(within(picker).queryByRole('button', { name: '開始練習' })).toBeNull()

    fireEvent.click(within(picker).getByRole('option', { name: /忒修斯之船/ }))
    expect(within(picker).getByRole('link', { name: /繼續練習/ })).toHaveAttribute('href', '/learn/activities/a-3/dialogue')
    // fb023: a topic still in dialogue is only continued, never opened a second time.
    expect(within(picker).getByText(/還沒完成。完成後可以再開一段/)).toBeInTheDocument()
    expect(within(picker).queryByRole('button', { name: '再開一段新練習' })).toBeNull()

    fireEvent.click(within(picker).getByRole('option', { name: /電車難題/ }))
    await act(async () => { fireEvent.click(within(picker).getByRole('button', { name: '再開一段新練習' })) })
    expect(calls.find(call => call.key === 'POST /solo/practice')?.body).toEqual({ bank_item_id: 'trolley' })
    await waitFor(() => expect(where()).toBe('/learn/activities/a-9/dialogue'))
  })

  test('a topic never talked about still just starts', async () => {
    open([dialogue({ activity_id: 'a-2', topic_id: 'trolley', status: 'completed' })], 1)
    fireEvent.click(await screen.findByRole('button', { name: '新練習' }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    fireEvent.click(within(picker).getByRole('option', { name: /說謊救朋友/ }))
    expect(within(picker).getByRole('button', { name: '開始練習' })).toBeEnabled()
    expect(within(picker).queryByRole('link', { name: /看回顧|繼續練習/ })).toBeNull()
  })

  test('on a phone the opened topic shows the same choice', async () => {
    phone()
    open([dialogue({ activity_id: 'a-2', topic_id: 'trolley', title: '電車難題', category: 'life', status: 'completed' })], 1)
    fireEvent.click(await screen.findByRole('button', { name: /新練習/ }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    const trolley = within(picker).getByRole('button', { name: /電車難題/ })
    expect(trolley).toHaveTextContent('已完成')
    fireEvent.click(trolley)
    expect(within(picker).getByRole('link', { name: /看回顧/ })).toHaveAttribute('href', '/learn/activities/a-2/dialogue')
    expect(within(picker).getByRole('button', { name: '再開一段新練習' })).toBeEnabled()
  })

  test('fb023: an older unfinished dialogue wins over a newer finished one, as on the backend', async () => {
    open([
      dialogue({ activity_id: 'a-old', topic_id: 'ship-of-theseus', title: '忒修斯之船', category: 'self', status: 'in_progress', created_at: THURSDAY - 2 * 86_400 }),
      dialogue({ activity_id: 'a-new', topic_id: 'ship-of-theseus', title: '忒修斯之船', category: 'self', status: 'completed', created_at: THURSDAY }),
    ], 1)
    fireEvent.click(await screen.findByRole('button', { name: /新練習/ }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    fireEvent.click(within(picker).getByRole('option', { name: /忒修斯之船/ }))
    expect(within(picker).getByRole('link', { name: /繼續練習/ })).toHaveAttribute('href', '/learn/activities/a-old/dialogue')
    expect(within(picker).queryByRole('button', { name: '再開一段新練習' })).toBeNull()
  })

  test('fb023: on a phone a topic still in dialogue offers only to continue it', async () => {
    phone()
    open([dialogue({ activity_id: 'a-3', topic_id: 'trolley', title: '電車難題', category: 'life', status: 'in_progress' })], 1)
    fireEvent.click(await screen.findByRole('button', { name: /新練習/ }))
    const picker = screen.getByRole('dialog', { name: '挑一個想聊的題目' })
    fireEvent.click(within(picker).getByRole('button', { name: /電車難題/ }))
    expect(within(picker).getByRole('link', { name: /繼續練習/ })).toHaveAttribute('href', '/learn/activities/a-3/dialogue')
    expect(within(picker).queryByRole('button', { name: '再開一段新練習' })).toBeNull()
  })
})

describe('loading and card layout', () => {
  test('while the bank and list are on their way, skeleton cards and a loading text show instead of a blank panel', async () => {
    mockApi({ 'GET /solo/practice/bank': () => new Promise(() => {}), 'GET /solo/practice': () => new Promise(() => {}) })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    const panel = await screen.findByRole('region', { name: '我的練習' })
    expect(panel).toHaveAttribute('aria-busy', 'true')
    expect(panel.querySelectorAll('.skeleton')).toHaveLength(2)
    // 骨架只是畫面，報讀器聽到的是「載入中」那句；那句在忙碌區塊外，才會主動播報
    expect(panel.querySelector('.grid')).toHaveAttribute('aria-hidden', 'true')
    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('正在載入我的練習…')
    expect(panel).not.toContainElement(status)
  })

  test('once everything is in, the skeleton and the loading text go away and the panel is no longer busy', async () => {
    open([], 0)
    expect(await screen.findByRole('heading', { name: '挑一個題目開始' })).toBeInTheDocument()
    const panel = screen.getByRole('region', { name: '我的練習' })
    expect(panel).toHaveAttribute('aria-busy', 'false')
    expect(panel.querySelector('.skeleton')).toBeNull()
    expect(screen.queryByText('正在載入我的練習…')).toBeNull()
  })

  test('when loading fails, the skeleton goes away and only the failure is left', async () => {
    mockApi({
      'GET /solo/practice/bank': BANK,
      'GET /solo/practice': () => { throw new ApiError(500, 'BOOM') },
    })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('我的練習沒有載入成功。')
    const panel = screen.getByRole('region', { name: '我的練習' })
    expect(panel).toHaveAttribute('aria-busy', 'false')
    expect(panel.querySelector('.skeleton')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  test('a guest waiting for the bank sees the same skeleton', async () => {
    mockApi({ 'GET /auth/me': { ...signedIn, kind: 'guest', email: '' }, 'GET /solo/practice/bank': () => new Promise(() => {}) })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    expect(await screen.findByRole('status')).toHaveTextContent('正在載入我的練習…')
    expect(screen.getByRole('region', { name: '我的練習' }).querySelectorAll('.skeleton')).toHaveLength(2)
  })

  test('a topic card is named by its action and title; its category and the long scenario are its description', async () => {
    const body = '一輛失控的電車正駛向五名工人。'.repeat(10)
    open([], 0, { 'GET /solo/practice/bank': [{ ...BANK[1], body }] })
    const card = await screen.findByRole('button', { name: '開始練習：電車難題' })
    // 名稱用了 aria-label，分類標籤要接進描述，報讀器才念得到
    expect(card).toHaveAccessibleDescription(`生命與責任 ${body}`)
    expect(card).toHaveTextContent('生命與責任')
  })

  test('a card that cannot start says why in its name', async () => {
    open([dialogue()], 5)
    const more = await screen.findByRole('region', { name: '還可以聊這些' })
    expect(within(more).getByRole('button', { name: '說謊救朋友：明天再來' })).toBeDisabled()
  })

  test('in English the card is named "Start practice: <title>" and the long category label is on the card', async () => {
    mockApi({
      'GET /auth/me': { ...signedIn, locale: 'en' },
      'GET /solo/practice/bank': BANK,
      'GET /solo/practice': { dialogues: [], quota: quota(0) },
    })
    renderAt('/my-dialogues', '/my-dialogues', <MyDialoguesPage />)
    const card = await screen.findByRole('button', { name: 'Start practice: 電車難題' })
    expect(within(card).getByText('Life and responsibility')).toHaveClass('categoryPill')
  })

  test('a long category label wraps under the title, and every card keeps its button at the bottom', async () => {
    const stylesheet = document.createElement('style')
    stylesheet.textContent = readFileSync(`${process.cwd()}/src/features/course/practice/MyDialogues.module.css`, 'utf8')
    document.head.append(stylesheet)
    try {
      open([dialogue()], 1)
      const more = await screen.findByRole('region', { name: '還可以聊這些' })
      const card = within(more).getAllByRole('button', { name: /開始練習/ })[0]
      const head = card.querySelector('.cardHead') as HTMLElement
      // 標籤可以換到下一行，不再把標題擠窄；太長就省略
      expect(getComputedStyle(head).flexWrap).toBe('wrap')
      // 標題的基準寬度是 12em：放不下標題加標籤時，換行的是標籤，不是把標題擠窄
      expect(getComputedStyle(head.querySelector('b') as HTMLElement).flexBasis).toBe('12em')
      const pill = head.querySelector('.categoryPill') as HTMLElement
      expect(getComputedStyle(pill).maxWidth).toBe('100%')
      expect(getComputedStyle(pill).textOverflow).toBe('ellipsis')
      // 標題一行或三行，「開始練習」和「繼續練習」都貼齊卡片底部
      expect(getComputedStyle(card.querySelector('.start') as HTMLElement).marginTop).toBe('auto')
      const resume = screen.getByRole('link', { name: /繼續練習/ })
      expect(getComputedStyle(resume).marginTop).toBe('auto')
      expect(getComputedStyle(resume.closest('li') as HTMLElement).display).toBe('flex')
    } finally {
      stylesheet.remove()
    }
  })
})

test('switching language reads the list again, so its titles change too', async () => {
  const server = languageServer()
  mockApi({
    ...server.routes,
    'GET /solo/practice/bank': BANK,
    'GET /solo/practice': () => ({ dialogues: [dialogue({ title: server.say('電車難題', 'The trolley problem') })], quota: quota(1) }),
  })
  renderAt('/my-dialogues', '/my-dialogues', <><LanguageSwitcher /><MyDialoguesPage /></>)
  const list = await screen.findByRole('list', { name: '最近的練習' })
  expect(within(list).getByText('電車難題')).toBeInTheDocument()
  await switchLanguage('en')
  expect(await screen.findByText('The trolley problem')).toBeInTheDocument()
})

describe('fb014: a finished dialogue shows its conclusion', () => {
  test('the completed card says what it concluded; an open one does not', async () => {
    open([
      dialogue({ activity_id: 'a-2', attempt_id: 't-2', topic_id: 'trolley', title: '電車難題', category: 'life', status: 'completed', conclusion: '看情況，但人數不是唯一的理由' }),
      dialogue({ conclusion: null }),
    ], 2)
    const list = await screen.findByRole('list', { name: '最近的練習' })
    const [done, going] = within(list).getAllByRole('article')
    expect(within(done).getByText('結論：看情況，但人數不是唯一的理由')).toBeInTheDocument()
    expect(within(going).queryByText(/^結論：/)).toBeNull()
  })

  test('a completed dialogue finished without any summary shows no conclusion line', async () => {
    open([dialogue({ status: 'completed', conclusion: null })], 1)
    const list = await screen.findByRole('list', { name: '最近的練習' })
    expect(within(list).queryByText(/^結論：/)).toBeNull()
  })

  test('a conclusion kept as 未確認 says so on the card', async () => {
    open([dialogue({ status: 'completed', conclusion: '看情況', conclusion_unconfirmed: true })], 1)
    const list = await screen.findByRole('list', { name: '最近的練習' })
    expect(within(list).getByText('結論（未確認）：看情況')).toBeInTheDocument()
  })
})

function confirmPracticeDeletion() {
  fireEvent.click(within(screen.getByRole('dialog', { name: '刪除練習' })).getByRole('button', { name: '確認刪除' }))
}

describe('private practice deletion', () => {
  test('only the offered action is available, with a danger menu and keyboard focus on phone', async () => {
    phone()
    open([dialogue(), dialogue({ attempt_id: 't-2', activity_id: 'a-2', title: '電車難題', status: 'completed', available_actions: [] })], 5)
    const trigger = await screen.findByRole('button', { name: '管理練習：語言模型與學校學習' })
    expect(screen.queryByRole('button', { name: '管理練習：電車難題' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /繼續練習/ }).getAttribute('href')).toBe('/learn/activities/a-1/dialogue')
    trigger.focus()
    fireEvent.click(trigger)
    const item = screen.getByRole('menuitem', { name: '刪除：語言模型與學校學習' })
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    expect(item).toHaveClass('menu__item--danger')
    expect(item).toHaveFocus()
    fireEvent.keyDown(item, { key: 'Escape' })
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  test('cancelling the delete confirmation preserves the card and sends no request', async () => {
    const calls = open([dialogue()], 1)
    const trigger = await screen.findByRole('button', { name: '管理練習：語言模型與學校學習' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitem'))
    const confirmation = screen.getByRole('dialog', { name: '刪除練習' })
    expect(within(confirmation).getByText(/確定要刪除練習「語言模型與學校學習」/)).toBeInTheDocument()
    expect(within(confirmation).getByText(/已使用的額度也不會退還/)).toBeInTheDocument()
    const cancel = within(confirmation).getByRole('button', { name: '取消' })
    expect(cancel).toHaveFocus()
    fireEvent.click(cancel)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(calls.filter(call => call.key.startsWith('DELETE'))).toHaveLength(0)
  })

  test('delete keeps other cards enabled, removes the card and refreshes quota', async () => {
    let succeed!: () => void
    let reads = 0
    const old = dialogue()
    const other = dialogue({ attempt_id: 't-2', activity_id: 'a-2', title: '電車難題' })
    const calls = open([], 0, {
      'GET /solo/practice': () => ({ dialogues: ++reads === 1 ? [old, other] : [other], quota: quota(2) }),
      'DELETE /solo/practice/t-1': () => new Promise<void>(resolve => { succeed = resolve }),
    })
    const trigger = await screen.findByRole('button', { name: '管理練習：語言模型與學校學習' })
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('menuitem'), { key: 'Enter' })
    expect(calls.filter(call => call.key.startsWith('DELETE'))).toHaveLength(0)
    confirmPracticeDeletion()
    expect(trigger).toBeDisabled()
    expect(screen.getByRole('button', { name: '管理練習：電車難題' })).toBeEnabled()
    fireEvent.click(trigger)
    expect(calls.filter(call => call.key === 'DELETE /solo/practice/t-1')).toHaveLength(1)
    await act(async () => succeed())
    expect(reads).toBe(2)
    expect(screen.queryByRole('heading', { name: '語言模型與學校學習' })).not.toBeInTheDocument()
    expect(where()).toBe('/my-dialogues')
  })

  test('a failed deletion keeps the card and reports the failure', async () => {
    open([dialogue()], 1, { 'DELETE /solo/practice/t-1': () => { throw new ApiError(500, 'error') } })
    fireEvent.click(await screen.findByRole('button', { name: '管理練習：語言模型與學校學習' }))
    fireEvent.click(screen.getByRole('menuitem'))
    confirmPracticeDeletion()
    expect(await screen.findByRole('alert')).toHaveTextContent('練習未能刪除')
    expect(screen.getByRole('button', { name: '管理練習：語言模型與學校學習' })).toBeEnabled()
  })

  test.each([false, true])('deleting the final card keeps it gone even when refresh fails (%s)', async fail => {
    let reads = 0
    open([], 0, {
      'GET /solo/practice': () => {
        if (++reads === 1) return { dialogues: [dialogue()], quota: quota(5) }
        if (fail) throw new ApiError(500, 'error')
        return { dialogues: [], quota: quota(5) }
      },
      'DELETE /solo/practice/t-1': null,
    })
    fireEvent.click(await screen.findByRole('button', { name: '管理練習：語言模型與學校學習' }))
    fireEvent.click(screen.getByRole('menuitem'))
    confirmPracticeDeletion()
    expect(await screen.findByRole('heading', { name: '挑一個題目開始' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理練習：語言模型與學校學習' })).not.toBeInTheDocument()
    expect(screen.getByText(/今天的 5 次新練習用完了/)).toBeInTheDocument()
    if (fail) expect(await screen.findByRole('alert')).toHaveTextContent('練習列表未能更新')
    else expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

test('after deleting the last practice, a non-recommended topic is still available to reopen', async () => {
  let reads = 0
  const record = dialogue({ title: NOT_RECOMMENDED.title, topic_id: NOT_RECOMMENDED.id })
  const calls = open([], 1, {
    'GET /solo/practice/bank': [...BANK, NOT_RECOMMENDED],
    'GET /solo/practice': () => ({ dialogues: ++reads === 1 ? [record] : [], quota: quota(1) }),
    'DELETE /solo/practice/t-1': null,
    'POST /solo/practice': { activity_id: 'a-9', attempt_id: 't-9', resumed: false },
  })
  fireEvent.click(await screen.findByRole('button', { name: '管理練習：不推薦的題目' }))
  fireEvent.click(screen.getByRole('menuitem'))
  confirmPracticeDeletion()
  await screen.findByRole('heading', { name: '挑一個題目開始' })
  fireEvent.click(screen.getByRole('button', { name: '看全部題目' }))
  const picker = screen.getByRole('dialog')
  fireEvent.click(within(picker).getByRole('option', { name: /不推薦的題目/ }))
  fireEvent.click(within(picker).getByRole('button', { name: '開始練習' }))
  await waitFor(() => expect(where()).toBe('/learn/activities/a-9/dialogue'))
  expect(calls.find(call => call.key === 'POST /solo/practice')?.body).toEqual({ bank_item_id: NOT_RECOMMENDED.id })
})
