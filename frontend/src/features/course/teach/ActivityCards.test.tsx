import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { ApiError } from '../../../contract/classroomClient'
import { formatDateTime } from '../../../i18n/format'
import type hantTeach from '../../../i18n/locales/zh-Hant/teach'
import { resources } from '../../../i18n/resources'
import { mockApi, renderAt } from '../../../testing/pageHarness'
import { ActivityCards } from './ActivityCards'
import { publishActivity } from './publishActivity'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('qrcode', () => ({ toDataURL: jest.fn(async (value: string) => 'data:' + value) }))

const now = Math.floor(Date.now() / 1000)
type Card = {
  id: string; title: string; status: 'draft' | 'scheduled' | 'open' | 'ended'; locked: boolean
  has_unpublished_changes: boolean; starts_at: number | null; ends_at: number | null
  available_actions: string[]
}
function card(id: string, status: Card['status'], extra: Partial<Card> = {}): Card {
  const actions: Record<Card['status'], string[]> = {
    draft: ['update', 'publish', 'copy', 'delete'],
    scheduled: ['update', 'update_details', 'publish', 'start_now', 'end_now', 'copy', 'delete'],
    open: ['update', 'update_details', 'publish', 'end_now', 'copy', 'delete'],
    ended: ['copy', 'delete'],
  }
  const times: Record<Card['status'], [number | null, number]> = {
    draft: [null, now + 86400], scheduled: [now + 3600, now + 7200], open: [now - 60, now + 3600], ended: [now - 7200, now - 60],
  }
  return {
    id, title: `活動${id}`, status, locked: false, has_unpublished_changes: false, 
    starts_at: times[status][0], ends_at: times[status][1], available_actions: actions[status], ...extra,
  }
}

const four = [card('open', 'open'), card('sched', 'scheduled'), card('draft', 'draft'), card('ended', 'ended')]
const where = () => screen.getByTestId('where').textContent
// Intl 的日期裡有不換行空白；jest-dom 會把元素文字的空白正規化，期望值也要一樣
const at = (seconds: number | null, style: Parameters<typeof formatDateTime>[2]) => formatDateTime(seconds as number, 'zh-Hant', style).replace(/\s+/g, ' ')
const listKey = 'GET /courses/c-1/activities?role=teacher'

/** Publishing also reads the translations: translation is off here. */
const untranslatable = { enabled: false, connected: false, locales: [] }
function open(items: Card[] | (() => Card[]), routes: Record<string, unknown> = {}, url = '/teach/courses/c-1') {
  const calls = mockApi({ [listKey]: () => ({ role: 'teacher', items: typeof items === 'function' ? items() : items }), 'GET /activities/a/translations': untranslatable, ...routes })
  renderAt(url, '/teach/courses/:courseId', <ActivityCards courseId="c-1" canCreate />)
  return calls
}

async function menuOf(title: string) {
  const trigger = await screen.findByRole('button', { name: `「${title}」的更多動作` })
  await act(async () => { fireEvent.click(trigger) })
  return screen.getByRole('menu', { name: `「${title}」的更多動作` })
}

const saved = (extra: Record<string, unknown> = {}) => ({ id: 'a', course_id: 'c-1', status: 'draft', draft: { title: '活動a' }, draft_version: 'v1', expansion: null, ...extra })

const names = (menu: HTMLElement) => within(menu).getAllByRole('menuitem').map(item => item.textContent)

test.each([
  ['open', card('a', 'open'), ['投影活動 QR', '統計分析', '編輯', '複製成新活動', '提早結束', '刪除活動']],
  ['scheduled', card('a', 'scheduled'), ['投影活動 QR', '編輯', '取消排程', '複製成新活動', '刪除活動']],
  ['draft', card('a', 'draft'), ['編輯', '發布', '複製成新活動', '刪除活動']],
  ['ended', card('a', 'ended'), ['統計分析', '複製成新活動', '刪除活動']],
  ['open and locked', card('a', 'open', { locked: true, available_actions: ['update_details', 'end_now', 'copy', 'delete'] }),
    ['投影活動 QR', '統計分析', '編輯', '複製成新活動', '提早結束', '刪除活動']],
  ['open without copy', card('a', 'open', { available_actions: ['update', 'end_now', 'delete'] }),
    ['投影活動 QR', '統計分析', '編輯', '提早結束', '刪除活動']],
])('menu entries follow status and available_actions: %s', async (_, item, expected) => {
  open([item])
  expect(names(await menuOf('活動a'))).toEqual(expected)
})

test('start activity posts start_now and refreshes', async () => {
  const calls = open([card('a', 'scheduled')], { 'POST /activities/a/start_now': {} })
  const start = await screen.findByRole('button', { name: '開始活動' })
  await act(async () => { fireEvent.click(start) })
  expect(calls.some(call => call.key === 'POST /activities/a/start_now')).toBe(true)
  await waitFor(() => expect(calls.filter(call => call.key === listKey)).toHaveLength(2))
})

test('only scheduled cards with start_now show the start button', async () => {
  open([card('a', 'scheduled', { available_actions: ['end_now', 'copy', 'delete'] }), card('b', 'open'), card('c', 'draft')])
  await screen.findByText('活動a')
  expect(screen.queryByRole('button', { name: '開始活動' })).toBeNull()
})

test('stale action refreshes and explains', async () => {
  const calls = open([card('a', 'scheduled')], {
    'POST /activities/a/start_now': () => { throw new ApiError(409, 'ACTIVITY_ACTION_UNAVAILABLE') },
  })
  const start = await screen.findByRole('button', { name: '開始活動' })
  await act(async () => { fireEvent.click(start) })
  expect(await screen.findByRole('alert')).toHaveTextContent('活動狀態已經改變，已重新整理')
  expect(calls.filter(call => call.key === listKey)).toHaveLength(2)
})

test('end early asks first', async () => {
  const calls = open([card('a', 'open')], { 'POST /activities/a/end_now': {} })
  fireEvent.click(within(await menuOf('活動a')).getByRole('menuitem', { name: '提早結束' }))
  const dialog = screen.getByRole('dialog', { name: '提早結束活動' })
  expect(dialog).toHaveTextContent('確定要提早結束「活動a」嗎？結束後學生不能再開始。')
  expect(dialog).toHaveTextContent('裡面的 PDF 和連結會永久刪除，無法復原。結束後，這個活動不能再打開。')
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(calls.some(call => call.key === 'POST /activities/a/end_now')).toBe(false)

  fireEvent.click(within(await menuOf('活動a')).getByRole('menuitem', { name: '提早結束' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '確認結束' })) })
  expect(calls.some(call => call.key === 'POST /activities/a/end_now')).toBe(true)
})

test('delete asks for confirmation then removes the card', async () => {
  let items = [card('a', 'ended')]
  const calls = open(() => items, { 'DELETE /activities/a': () => { items = []; return null } })
  fireEvent.click(within(await menuOf('活動a')).getByRole('menuitem', { name: '刪除活動' }))
  const dialog = screen.getByRole('dialog', { name: '刪除活動' })
  expect(dialog).toHaveTextContent('確定要刪除活動「活動a」嗎？')
  expect(dialog).toHaveTextContent('刪除後，這個活動將不再顯示，學生也無法進入。目前無法從介面復原。')
  expect(dialog.textContent).not.toMatch(/\d/)
  expect(dialog.textContent).not.toContain('永久移除')
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(calls.some(call => call.key === 'DELETE /activities/a')).toBe(false)

  fireEvent.click(within(await menuOf('活動a')).getByRole('menuitem', { name: '刪除活動' }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '確認刪除' })) })
  expect(calls.some(call => call.key === 'DELETE /activities/a')).toBe(true)
  await waitFor(() => expect(screen.queryByText('活動a')).toBeNull())
})

const MATERIALS_GONE = '如果放了「給學生看的資料」，裡面的 PDF 和連結會永久刪除，無法復原。'

test.each([
  ['提早結束', '提早結束活動', card('a', 'open')],
  ['取消排程', '取消排程', card('a', 'scheduled')],
  ['刪除活動', '刪除活動', card('a', 'draft')],
])('%s says the materials for students are deleted for good', async (entry, title, item) => {
  open([item])
  fireEvent.click(within(await menuOf('活動a')).getByRole('menuitem', { name: entry }))
  expect(screen.getByRole('dialog', { name: title })).toHaveTextContent(MATERIALS_GONE)
})

test('every language says so in each dialog that ends or deletes an activity', () => {
  const said = { 'zh-Hant': /永久刪除/, 'zh-Hans': /永久删除/, en: /permanently deleted/, es: /eliminan de forma permanente/ }
  for (const [locale, words] of Object.entries(said) as [keyof typeof resources, RegExp][]) {
    const { cards, live } = resources[locale].teach as typeof hantTeach
    for (const dialog of [cards.endDialog, cards.cancelDialog, cards.deleteDialog, live.endDialog]) expect(dialog.body).toMatch(words)
    // Both places that end an activity early word it alike.
    expect(live.endDialog.body).toBe(cards.endDialog.body)
  }
})

test('copy opens editor of the new draft', async () => {
  open([card('a', 'ended')], { 'POST /activities/a/copy': { id: 'a-2' } })
  const menu = await menuOf('活動a')
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '複製成新活動' })) })
  await waitFor(() => expect(where()).toBe('/teach/activities/a-2/edit'))
  expect(JSON.parse(screen.getByTestId('where').dataset.state ?? '{}')).toEqual({ copiedFrom: '活動a' })
})

test('publish error shows translated message', async () => {
  open([card('a', 'draft')], {
    'GET /activities/a': saved({ expansion: {} }),
    'POST /activities/a/publish': () => { throw new ApiError(422, 'ACTIVITY_TIME_INVALID') },
  })
  const menu = await menuOf('活動a')
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '發布' })) })
  expect(await screen.findByRole('alert')).toHaveTextContent('結束時間已經過了，請先編輯活動')
})

test('edit goes to the editor', async () => {
  open([card('a', 'draft')])
  const menu = await menuOf('活動a')
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '編輯' })) })
  expect(where()).toBe('/teach/activities/a/edit')
})

test('filter chips count and filter', async () => {
  open(four)
  const chips = await screen.findByRole('group', { name: '篩選活動' })
  expect(within(chips).getAllByRole('button').map(button => button.textContent)).toEqual(['全部 4', '進行中 1', '未開始 2', '已結束 1'])
  fireEvent.click(within(chips).getByRole('button', { name: '未開始 2' }))
  expect(where()).toBe('/teach/courses/c-1?filter=upcoming')
  expect(within(chips).getByRole('button', { name: '未開始 2' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('活動sched')).toBeInTheDocument()
  expect(screen.getByText('活動draft')).toBeInTheDocument()
  expect(screen.queryByText('活動open')).toBeNull()
  expect(screen.queryByText('活動ended')).toBeNull()
  expect(screen.getByRole('link', { name: '新增活動' })).toHaveAttribute('href', '/teach/courses/c-1/activities/new')
})

test('card click opens activity page but menu click does not', async () => {
  open([card('a', 'open')])
  await menuOf('活動a')
  expect(where()).toBe('/teach/courses/c-1')
  fireEvent.click(screen.getByRole('link', { name: '活動a' }))
  expect(where()).toBe('/teach/activities/a')
})

test('open and scheduled activity QR open invite dialog with activity url', async () => {
  open([card('a', 'open'), card('b', 'scheduled')])
  for (const id of ['a', 'b']) {
    const menu = await menuOf('活動' + id)
  await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: '投影活動 QR' })) })
    const dialog = screen.getByRole('dialog', { name: `邀請學生參加「活動${id}」` })
    expect(await within(dialog).findByRole('img', { name: /QR code/ })).toHaveAttribute('src', `data:http://localhost/activities/${id}/join`)
    fireEvent.click(within(dialog).getByRole('button', { name: '關閉' }))
  }
})

test('pending changes badge follows backend flag', async () => {
  open([card('a', 'open', { has_unpublished_changes: true }), card('b', 'draft', { has_unpublished_changes: false })])
  await screen.findByText('活動a')
  expect(screen.getAllByText('有未發布的變更')).toHaveLength(1)
  expect(screen.getByText('活動a').closest('article')).toHaveTextContent('有未發布的變更')
})

test('draft card shows planned end and no side note', async () => {
  const draft = card('a', 'draft')
  open([draft])
  const article = (await screen.findByText('活動a')).closest('article') as HTMLElement
  expect(article).toHaveTextContent(`預定到 ${at(draft.ends_at, 'dateTime')}`)
  expect(article).not.toHaveTextContent('學生看不到')
  expect(within(article).getByText('草稿')).toBeInTheDocument()
})

test('scheduled, open and ended cards describe their window', async () => {
  open(four)
  const text = async (title: string) => (((await screen.findByText(title)).closest('article') as HTMLElement).textContent ?? '').replace(/\s+/g, ' ')
  const [o, s, , e] = four
  expect(await text('活動open')).toContain(`開放到 ${at(o.ends_at, 'weekdayDateTime')}`)
  expect(await text('活動sched')).toContain(`${at(s.starts_at, 'weekdayDateTime')} 自動開放 ・ 到 ${at(s.ends_at, 'dateTime')}`)
  expect(await text('活動sched')).not.toContain('還沒開放')
  expect(await text('活動ended')).toContain(`${at(e.ends_at, 'weekdayDate')} 結束`)
})

test('open card shows started and done from progress', async () => {
  open([card('a', 'open')], {
    'GET /solo/activities/a/progress': {
      summary: { enrolled: 35, started: 18, done: 9, unconfirmed_by_question: [4, 8], attention: 2 },
    },
  })

  const article = (await screen.findByText('活動a')).closest('article') as HTMLElement
  expect(await within(article).findByText('已開始 18／35')).toBeInTheDocument()
  expect(within(article).getByText('完成 9／35')).toBeInTheDocument()
})

test('ended card shows started and done like an open card', async () => {
  open([card('a', 'ended')], {
    'GET /solo/activities/a/progress': {
      summary: { enrolled: 35, started: 35, done: 32, unconfirmed_by_question: [0, 0], attention: 0 },
    },
  })

  const article = (await screen.findByText('活動a')).closest('article') as HTMLElement
  expect(await within(article).findByText('已開始 35／35')).toBeInTheDocument()
  expect(within(article).getByText('完成 32／35')).toBeInTheDocument()
  expect(within(article).queryByText(/改變立場/)).toBeNull()
})

test('scheduled and draft cards do not fetch progress', async () => {
  const calls = open([card('scheduled', 'scheduled'), card('draft', 'draft')])

  await screen.findByText('活動scheduled')
  expect(screen.getByText('活動draft')).toBeInTheDocument()
  expect(calls.some(call => call.key.endsWith('/progress'))).toBe(false)
})

test('progress failure leaves the card usable', async () => {
  open([card('a', 'open')], {
    'GET /solo/activities/a/progress': () => { throw new ApiError(500, 'SERVER_ERROR') },
  })

  expect(await screen.findByRole('link', { name: '活動a' })).toHaveAttribute('href', '/teach/activities/a')
  expect(screen.getByRole('button', { name: '「活動a」的更多動作' })).toBeEnabled()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('open activity card uses the muted green border', async () => {
  const stylesheet = document.createElement('style')
  stylesheet.textContent = readFileSync(`${process.cwd()}/src/styles/teach.css`, 'utf8')
  document.head.append(stylesheet)
  open([card('a', 'open')])

  const article = (await screen.findByText('活動a')).closest('article') as HTMLElement
  expect(getComputedStyle(article).borderTopColor).toBe('#b7cbc1')
  stylesheet.remove()
})

test('no activities shows the T2 empty state', async () => {
  open([])
  expect(await screen.findByRole('heading', { name: '這門課還沒有活動' })).toBeInTheDocument()
})


test('double click posts start_now once', async () => {
  let finish: (value: unknown) => void = () => {}
  const calls = open([card('a', 'scheduled')], { 'POST /activities/a/start_now': () => new Promise(resolve => { finish = resolve }) })
  const start = await screen.findByRole('button', { name: '開始活動' })
  await act(async () => { fireEvent.click(start); fireEvent.click(start) })
  expect(start).toBeDisabled()
  expect(screen.getByRole('button', { name: '「活動a」的更多動作' })).toBeDisabled()
  await act(async () => { finish({}) })
  expect(calls.filter(call => call.key === 'POST /activities/a/start_now')).toHaveLength(1)
})

const published = 'POST /activities/a/publish'
const expanded = 'POST /activities/a/expansion'
const posts = (calls: { key: string }[]) => calls.map(call => call.key).filter(key => key.startsWith('POST'))

async function publishFromMenu(title = '活動a') {
  const item = within(await menuOf(title)).getByRole('menuitem', { name: '發布' })
  await act(async () => { fireEvent.click(item) })
}

test('publish from the menu writes the reasons first, showing it on that card only', async () => {
  let finish: (value: unknown) => void = () => {}
  const calls = open([card('a', 'draft'), card('b', 'draft')], {
    'GET /activities/a': saved(), [expanded]: () => new Promise(resolve => { finish = resolve }), [published]: {},
  })
  await publishFromMenu()
  const status = screen.getByRole('status')
  expect(status).toHaveTextContent(/^準備中…$/)
  expect(status.querySelector('svg')).not.toBeNull()
  // 在 ⋮ 的左邊，只有這一張
  expect(status.nextElementSibling).toContainElement(screen.getByRole('button', { name: '「活動a」的更多動作' }))
  expect(screen.getByRole('button', { name: '「活動a」的更多動作' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '「活動b」的更多動作' })).toBeEnabled()
  expect(posts(calls)).toEqual([expanded])
  await act(async () => { finish({}) })
  expect(posts(calls)).toEqual([expanded, published])
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.getByRole('button', { name: '「活動a」的更多動作' })).toBeEnabled()
})

test.each([
  ['no AI connection', new ApiError(424, 'EXPANSION_UNAVAILABLE'), /^「活動a」已發布，但這次沒有產生立場與理由。 還沒有可用的 AI 連線，所以沒辦法幫這一題寫。 前往 AI 連線設定$/],
  ['gateway timeout', new ApiError(504, 'timeout'), /^「活動a」已發布，但這次沒有產生立場與理由。 AI 這次沒有成功。 再試一次$/],
])('publish from the menu goes on when the reasons cannot be written: %s', async (_, failure, told) => {
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved(), [expanded]: () => { throw failure }, [published]: {} })
  await publishFromMenu()
  expect(posts(calls)).toEqual([expanded, published])
  expect(await screen.findByRole('alert')).toHaveTextContent(told)
  expect(screen.queryByRole('status')).toBeNull()
})

test('trying again writes the reasons for the version that was published, then publishes it', async () => {
  let answer: () => unknown = () => { throw new ApiError(424, 'EXPANSION_FAILED') }
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved(), [expanded]: () => answer(), [published]: {} })
  await publishFromMenu()
  answer = () => ({})
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '再試一次' })) })
  expect(posts(calls)).toEqual([expanded, published, expanded, published])
  expect(calls.filter(call => call.key === published).map(call => call.body)).toEqual([{ draft_version: 'v1' }, { draft_version: 'v1' }])
  expect(screen.queryByRole('alert')).toBeNull()
})

test.each([
  ['it fails again', new ApiError(424, 'EXPANSION_FAILED'), 'AI 這次沒有成功。', 1],
  ['a student has started', new ApiError(409, 'EXPANSION_LOCKED'), '已經有學生開始作答，這個活動不能再加上立場與理由。', 0],
])('trying again says so when %s', async (_, second, told, buttons) => {
  let failure = new ApiError(504, 'timeout')
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved(), [expanded]: () => { throw failure }, [published]: {} })
  await publishFromMenu()
  failure = second
  await act(async () => { fireEvent.click(await screen.findByRole('button', { name: '再試一次' })) })
  expect(posts(calls)).toEqual([expanded, published, expanded])
  expect(await screen.findByRole('alert')).toHaveTextContent(told)
  expect(screen.queryAllByRole('button', { name: '再試一次' })).toHaveLength(buttons)
})

test.each([
  ['the draft was saved again while the AI failed', new ApiError(424, 'EXPANSION_UNAVAILABLE'), new ApiError(409, 'ACTIVITY_DRAFT_CHANGED'), [expanded, published]],
  ['the reasons came back for an older narrative', new ApiError(409, 'EXPANSION_STALE'), null, [expanded]],
])('publish from the menu says it did not publish: %s', async (_, writing, publishing, sent) => {
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved(), [expanded]: () => { throw writing }, [published]: () => { throw publishing } })
  await publishFromMenu()
  expect(posts(calls)).toEqual(sent)
  expect(await screen.findByRole('alert')).toHaveTextContent('「活動a」沒有發布：等待期間內容又改過了，請確認後再發布一次。')
  expect(calls.filter(call => call.key === listKey)).toHaveLength(2)
})

test('publish names the draft that was there when it was pressed', async () => {
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved(), [expanded]: {}, [published]: {} })
  await publishFromMenu()
  expect(calls.find(call => call.key === published)?.body).toEqual({ draft_version: 'v1' })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('publish from the menu does not write the reasons again', async () => {
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved({ expansion: { stances: [] } }), [published]: {} })
  await publishFromMenu()
  expect(posts(calls)).toEqual([published])
})

test.each(['EXPANSION_LOCKED', 'ACTIVITY_ACTION_UNAVAILABLE'])('publish from the menu stops on 409 %s and refreshes', async code => {
  const calls = open([card('a', 'draft')], { 'GET /activities/a': saved(), [expanded]: () => { throw new ApiError(409, code) } })
  await publishFromMenu()
  expect(posts(calls)).toEqual([expanded])
  expect(await screen.findByRole('alert')).toHaveTextContent('「活動a」沒有發布。活動狀態已經改變，已重新整理')
  expect(screen.queryByRole('status')).toBeNull()
})

test('a publish that fails takes the waiting label away', async () => {
  open([card('a', 'draft')], { 'GET /activities/a': saved({ expansion: {} }), [published]: () => { throw new ApiError(422, 'ACTIVITY_TIME_INVALID') } })
  await publishFromMenu()
  expect(screen.queryByRole('status')).toBeNull()
  expect(await screen.findByRole('alert')).toBeInTheDocument()
})

test('a scheduled activity still publishing from the editor cannot be started or changed here', async () => {
  let finish: (value: unknown) => void = () => {}
  open([card('a', 'scheduled')], { [published]: {}, [expanded]: () => new Promise(resolve => { finish = resolve }) })
  const start = await screen.findByRole('button', { name: '開始活動' })
  await act(async () => { void publishActivity(saved({ status: 'scheduled' }) as never) })
  expect(start).toBeDisabled()
  expect(screen.getByText('準備中…')).toBeInTheDocument()
  await act(async () => { finish({}) })
  expect(start).toBeEnabled()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('copying shows no waiting label', async () => {
  let finish: (value: unknown) => void = () => {}
  open([card('a', 'draft')], { 'POST /activities/a/copy': () => new Promise(resolve => { finish = resolve }) })
  const item = within(await menuOf('活動a')).getByRole('menuitem', { name: '複製成新活動' })
  await act(async () => { fireEvent.click(item) })
  expect(screen.queryByRole('status')).toBeNull()
  await act(async () => { finish({ id: 'a-2' }) })
})

test('every language has the waiting label', () => {
  for (const [locale, label] of [['zh-Hant', '準備中…'], ['zh-Hans', '准备中…'], ['en', 'Preparing…'], ['es', 'Preparando…']] as const) {
    expect((resources[locale].teach as typeof hantTeach).cards.preparing).toBe(label)
  }
})

test('empty filter explains itself', async () => {
  open([card('a', 'open')], {}, '/teach/courses/c-1?filter=ended')
  expect(await screen.findByText('沒有符合的活動')).toBeInTheDocument()
})

test('ended cards show the weekday', async () => {
  const ended = card('e', 'ended')
  open([ended])
  const article = (await screen.findByText('活動e')).closest('article') as HTMLElement
  expect(article.textContent?.replace(/\s+/g, ' ')).toContain(`${at(ended.ends_at, 'weekdayDate')} 結束`)
})

describe('a card changes by itself when its time comes', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })

  test.each([
    ['an open one ends', card('a', 'open', { ends_at: now + 60 }), 'ended', '已結束'],
    ['a scheduled one opens', card('a', 'scheduled', { starts_at: now + 60 }), 'open', '進行中'],
  ] as const)('%s', async (_, before, after, label) => {
    let items: Card[] = [before, card('later', 'open')]
    const calls = open(() => items)
    await act(async () => {})
    const head = () => screen.getByRole('link', { name: '活動a' }).closest('article') as HTMLElement
    expect(within(head()).queryByText(label)).toBeNull()
    items = [card('a', after), items[1]]
    await act(async () => { await jest.advanceTimersByTimeAsync(40_000) })
    expect(calls.filter(call => call.key === listKey)).toHaveLength(1)
    await act(async () => { await jest.advanceTimersByTimeAsync(30_000) })
    expect(calls.filter(call => call.key === listKey)).toHaveLength(2)
    expect(within(head()).getByText(label)).toBeInTheDocument()
  })
})

test('the second click of a double click never opens a card (it fell through the dialog the first one closed)', async () => {
  open([card('a', 'open')])
  const link = await screen.findByRole('link', { name: '活動a' })
  fireEvent.click(link, { detail: 2 })
  expect(where()).toBe('/teach/courses/c-1')
  fireEvent.click(link, { detail: 1 })
  expect(where()).toBe('/teach/activities/a')
})
