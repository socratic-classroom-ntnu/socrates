import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ApiError } from '../../../contract/classroomClient'
import { mockApi } from '../../../testing/pageHarness'
import { translateMissing } from './translationApi'
import { TranslationsCard } from './TranslationsCard'

jest.mock('../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../contract/classroomClient')>('../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const HASH = 'a'.repeat(64)
const field = (extra: Record<string, unknown> = {}) => ({
  field: 'title', status: 'missing', origin: null, text: '', source_hash: HASH, previous_text: null,
  over_limit: false, max_length: 80, editable: true, ...extra,
})
const locale = (code: string, value: Record<string, unknown>, actions: string[]) => ({ locale: code, fields: [value], available_actions: actions })
const view = (locales: unknown[], extra: Record<string, unknown> = {}) => ({ enabled: true, connected: true, locales, ...extra })
const PATH = '/activities/a-1/translations'

const show = (props: { dirty?: boolean; round?: number; changing?: string[]; kind?: 'activities' } = {}) => render(<TranslationsCard kind="activities" id="a-1" version="v1" {...props} />)
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }
const toggle = () => screen.findByRole('button', { name: '多語版本' })
const flip = async () => { const button = await toggle(); await act(async () => { fireEvent.click(button) }) }
/** What the closed line says beside the title. */
const summary = async () => within((await screen.findByRole('heading', { level: 2, name: '多語版本' })).parentElement as HTMLElement).getByRole('status')

test('says where each translation stands and shows the one the original left behind', async () => {
  mockApi({ [`GET ${PATH}`]: view([
    locale('en', field({ status: 'ready', origin: 'ai', text: 'The trolley', over_limit: true }), ['regenerate', 'edit']),
    locale('es', field({ status: 'stale', previous_text: 'El tranvía' }), ['generate', 'edit']),
    locale('zh-Hans', field({ status: 'failed' }), ['generate', 'edit']),
  ]) })
  show()
  await flip()
  const english = await screen.findByRole('region', { name: 'English' })
  expect(within(english).getByRole('textbox')).toHaveValue('The trolley')
  expect(within(english).getByText('機器翻譯')).toBeInTheDocument()
  expect(within(english).getByText('譯文超過一般長度，建議檢查')).toBeInTheDocument()
  const spanish = screen.getByRole('region', { name: 'Español' })
  expect(within(spanish).getByText('原文改過了')).toBeInTheDocument()
  expect(within(spanish).getByText('El tranvía')).toBeInTheDocument()
  const simplified = screen.getByRole('region', { name: '简体中文' })
  expect(within(simplified).getByText('翻譯失敗，學生目前看到原文')).toBeInTheDocument()
  expect(within(simplified).getByRole('button', { name: '再試一次' })).toBeEnabled()
})

test('a correction is saved with the original it was read against', async () => {
  const calls = mockApi({
    [`GET ${PATH}`]: view([locale('en', field({ status: 'ready', origin: 'ai', text: 'Trolly' }), ['regenerate', 'edit'])]),
    [`PUT ${PATH}/en`]: view([]),
  })
  show()
  await flip()
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Trolley' } })
  await press('儲存譯文')
  expect(calls.find(call => call.key === `PUT ${PATH}/en`)?.body).toEqual({ fields: [{ field: 'title', text: 'Trolley', source_hash: HASH, replaces: 'Trolly' }] })
})

test('translating again asks first when it would replace what the teacher wrote', async () => {
  const calls = mockApi({
    [`GET ${PATH}`]: view([locale('en', field({ status: 'ready', origin: 'teacher', text: 'Mine' }), ['regenerate', 'edit'])]),
    [`POST ${PATH}/en`]: view([]),
  })
  show()
  await flip()
  await screen.findByRole('textbox')
  await press('重新翻譯')
  expect(calls.filter(call => call.key.startsWith('POST'))).toEqual([])
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新翻譯' })) })
  expect(calls.find(call => call.key === `POST ${PATH}/en`)?.body).toEqual({ force: true })
})

test('unsaved text cannot be translated, and a refused request says why', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', field(), ['generate', 'edit'])]) })
  const first = show({ dirty: true })
  await flip()
  expect(await screen.findByRole('button', { name: '產生翻譯' })).toBeDisabled()
  first.unmount()
  mockApi({
    [`GET ${PATH}`]: view([locale('en', field({ status: 'failed' }), ['generate', 'edit'])]),
    [`POST ${PATH}/en`]: () => { throw new ApiError(424, 'TRANSLATION_UNAVAILABLE') },
  })
  show()
  await flip()
  await screen.findByRole('textbox')
  await press('再試一次')
  expect(screen.getByRole('alert')).toHaveTextContent('目前沒有可用的 AI 連線')
})

test('asks once more for a language the first answers showed to be missing, then counts the failures', async () => {
  const reads = [
    view([locale('en', field(), ['generate', 'edit'])]),
    view([locale('en', field({ status: 'failed' }), ['generate', 'edit']), locale('zh-Hant', field(), ['generate', 'edit'])]),
    view([locale('en', field({ status: 'failed' }), ['generate', 'edit']), locale('zh-Hant', field({ status: 'ready', origin: 'ai', text: '電車' }), ['edit'])]),
  ]
  const calls = mockApi({ [`GET ${PATH}`]: () => reads.shift(), [`POST ${PATH}/en`]: {}, [`POST ${PATH}/zh-Hant`]: {} })
  await expect(translateMissing('activities', 'a-1')).resolves.toEqual({ untranslated: 1, pending: false })
  expect(calls.filter(call => call.key.startsWith('POST')).map(call => call.key)).toEqual([`POST ${PATH}/en`, `POST ${PATH}/zh-Hant`])
})

test('with no connection there is nothing to report', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', field(), ['edit'])], { connected: false }) })
  await expect(translateMissing('activities', 'a-1')).resolves.toEqual({ untranslated: 0, pending: false })
})

test('a draft typed before the original changed is kept, flagged and sent with what it was read against', async () => {
  const NEW = 'b'.repeat(64)
  let hash = HASH
  const calls = mockApi({
    [`GET ${PATH}`]: () => view([locale('en', field({ status: 'ready', origin: 'ai', text: 'Trolly', source_hash: hash }), ['regenerate', 'edit'])]),
    [`PUT ${PATH}/en`]: () => { throw new ApiError(409, 'TRANSLATION_SOURCE_CHANGED') },
  })
  const { rerender } = show()
  await flip()
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Trolley' } })
  hash = NEW
  await act(async () => { rerender(<TranslationsCard kind="activities" id="a-1" version="v2" />) })
  expect(screen.getByRole('textbox')).toHaveValue('Trolley')
  expect(screen.getByText(/你打字之後原文改過了/)).toBeInTheDocument()
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/en`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'Trolley', source_hash: HASH, replaces: 'Trolly' }] })
  expect(screen.getByRole('textbox')).toHaveValue('Trolley')
  await press('已對照，保留我的文字')
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/en`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'Trolley', source_hash: NEW, replaces: 'Trolly' }] })
})

test('a draft of a language a student has since started with gives way to the words that stay', async () => {
  let started = false
  const scenario = (extra: Record<string, unknown>) => field({ field: 'scenario', status: 'ready', origin: 'ai', max_length: 3000, ...extra })
  const calls = mockApi({
    [`GET ${PATH}`]: () => view([
      locale('es', scenario({ text: 'El tranvía', editable: !started }), started ? [] : ['regenerate', 'edit']),
      locale('en', scenario({ text: 'The trolley' }), ['regenerate', 'edit']),
    ]),
    [`PUT ${PATH}/es`]: () => { started = true; throw new ApiError(409, 'TRANSLATION_LOCKED') },
  })
  show()
  await flip()
  const spanish = await screen.findByRole('region', { name: 'Español' })
  fireEvent.change(within(spanish).getByRole('textbox'), { target: { value: 'Un tranvía' } })
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/es`)).toHaveLength(1)
  expect(screen.getByRole('alert')).toHaveTextContent('這個語言的情境譯文不能再修改')
  expect(within(spanish).getByRole('textbox')).toHaveValue('El tranvía')
  expect(within(spanish).getByRole('textbox')).toHaveAttribute('readonly')
  expect(within(spanish).getByText('已有學生用這個語言的譯文開始作答，這段譯文不能再改。')).toBeInTheDocument()
  expect(within(spanish).queryByRole('button')).not.toBeInTheDocument()
  const english = screen.getByRole('region', { name: 'English' })
  expect(within(english).getByRole('textbox')).not.toHaveAttribute('readonly')
  expect(within(english).getByRole('button', { name: '重新翻譯' })).toBeEnabled()
})

test('a title typed beside a scenario that has since been locked can still be saved', async () => {
  let started = false
  const cell = (extra: Record<string, unknown>) => field({ status: 'ready', origin: 'ai', ...extra })
  const calls = mockApi({
    [`GET ${PATH}`]: () => view([{ locale: 'es', available_actions: ['regenerate', 'edit'], fields: [
      cell({ text: 'El tranvía' }),
      cell({ field: 'scenario', text: 'Sin frenos', max_length: 3000, editable: !started }),
    ] }]),
    [`PUT ${PATH}/es`]: () => {
      if (started) return view([])
      started = true
      throw new ApiError(409, 'TRANSLATION_LOCKED')
    },
  })
  show()
  await flip()
  const [title, scenario] = await screen.findAllByRole('textbox')
  fireEvent.change(title, { target: { value: 'El dilema' } })
  fireEvent.change(scenario, { target: { value: 'No tiene frenos' } })
  await press('儲存譯文')
  expect(title).toHaveValue('El dilema')
  expect(scenario).toHaveValue('Sin frenos')
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/es`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'El dilema', source_hash: HASH, replaces: 'El tranvía' }] })
})

const ready = (extra: Record<string, unknown> = {}) => field({ status: 'ready', origin: 'ai', text: 'The trolley', ...extra })

test('starts closed on one line, and opens with a click or the keyboard', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', field(), ['generate', 'edit'])]) })
  show()
  const button = await toggle()
  expect(button).toHaveAttribute('aria-expanded', 'false')
  expect(document.getElementById(button.getAttribute('aria-controls') as string)).not.toBeVisible()
  expect(button).toHaveAccessibleDescription('1 種語言尚未翻譯')
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '產生翻譯' })).not.toBeInTheDocument()
  fireEvent.click(button)
  expect(button).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('textbox')).toBeVisible()
  expect(screen.getByRole('button', { name: '產生翻譯' })).toBeVisible()
  const user = userEvent.setup()
  button.focus()
  await user.keyboard('{Enter}')
  expect(button).toHaveAttribute('aria-expanded', 'false')
  await user.keyboard(' ')
  expect(button).toHaveAttribute('aria-expanded', 'true')
})

test.each<[string, unknown[], Record<string, unknown>, string]>([
  ['a failure before everything else', [locale('en', field({ status: 'failed' }), []), locale('es', field({ status: 'pending' }), []), locale('zh-Hans', field(), [])], {}, '1 種語言翻譯失敗'],
  ['a translation being written', [locale('en', field({ status: 'pending' }), []), locale('es', field(), [])], {}, '翻譯中'],
  ['languages without one', [locale('en', field(), []), locale('es', field(), []), locale('zh-Hans', field({ status: 'stale' }), [])], {}, '2 種語言尚未翻譯'],
  ['an original that changed', [locale('en', ready(), []), locale('es', field({ status: 'stale' }), [])], {}, '1 種語言的譯文過期'],
  ['all of them done', [locale('en', ready(), []), locale('es', ready(), [])], {}, '2 種語言已翻譯'],
  ['nothing to translate', [], {}, '沒有需要翻譯的文字'],
  ['no connection', [locale('en', field(), [])], { connected: false }, '尚未翻譯，沒有 AI 連線'],
  ['translations done before the connection went', [locale('en', ready(), [])], { connected: false }, '1 種語言已翻譯'],
  ['translation turned off', [locale('en', field({ status: 'failed' }), [])], { enabled: false }, '自動翻譯已停用'],
])('the closed line tells of %s', async (_, locales, extra, text) => {
  mockApi({ [`GET ${PATH}`]: view(locales, extra) })
  const { unmount } = show()
  expect((await summary()).lastElementChild).toHaveTextContent(text)
  unmount()
})

test('a draft is still there after closing and opening, and the closed line says it is unsaved', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', ready(), ['regenerate', 'edit'])]) })
  show()
  await flip()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Trolley' } })
  await flip()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(await summary()).toHaveTextContent('有未儲存的譯文')
  await flip()
  expect(screen.getByRole('textbox')).toHaveValue('Trolley')
  expect(screen.getByRole('button', { name: '儲存譯文' })).toBeEnabled()
})

test('a language that failed does not hide a draft of another one: the closed line tells of both', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', ready(), ['regenerate', 'edit']), locale('es', field({ status: 'failed' }), ['generate', 'edit'])]) })
  show()
  expect(await toggle()).toHaveAccessibleDescription('1 種語言翻譯失敗')
  await flip()
  fireEvent.change(within(screen.getByRole('region', { name: 'English' })).getByRole('textbox'), { target: { value: 'Trolley' } })
  await flip()
  expect(await toggle()).toHaveAccessibleDescription('1 種語言翻譯失敗 有未儲存的譯文')
})

test('closed, it still translates what the page saved', async () => {
  let written = false
  let finish = () => {}
  const calls = mockApi({
    [`GET ${PATH}`]: () => view([written ? locale('en', ready(), ['edit']) : locale('en', field(), ['generate', 'edit'])]),
    [`POST ${PATH}/en`]: () => new Promise(resolve => { finish = () => { written = true; resolve({}) } }),
  })
  const { rerender } = show()
  await toggle()
  await act(async () => { rerender(<TranslationsCard kind="activities" id="a-1" version="v2" round={1} />) })
  expect(await summary()).toHaveTextContent('翻譯中')
  await waitFor(() => expect(calls.filter(call => call.key === `POST ${PATH}/en`)).toHaveLength(1))
  await act(async () => finish())
  await waitFor(async () => expect(await summary()).toHaveTextContent('1 種語言已翻譯'))
  expect(await toggle()).toHaveAttribute('aria-expanded', 'false')
})

test('closed, it keeps looking until a translation someone else asked for is done', async () => {
  jest.useFakeTimers()
  try {
    let done = false
    const calls = mockApi({ [`GET ${PATH}`]: () => view([locale('en', done ? ready() : field({ status: 'pending', editable: false }), [])]) })
    await act(async () => { show() })
    expect(await summary()).toHaveTextContent('翻譯中')
    done = true
    await act(async () => { await jest.advanceTimersByTimeAsync(3000) })
    expect(await summary()).toHaveTextContent('1 種語言已翻譯')
    const reads = calls.length
    await act(async () => { await jest.advanceTimersByTimeAsync(9000) })
    expect(calls).toHaveLength(reads)
  } finally {
    jest.useRealTimers()
  }
})

test('closed, a refused request still says why', async () => {
  mockApi({
    [`GET ${PATH}`]: view([locale('en', ready(), ['regenerate', 'edit'])]),
    [`PUT ${PATH}/en`]: () => { throw new ApiError(409, 'TRANSLATION_LOCKED') },
  })
  show()
  await flip()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Trolley' } })
  await press('儲存譯文')
  await flip()
  expect(screen.getByRole('alert')).toBeVisible()
  expect(screen.getByRole('alert')).toHaveTextContent('這個語言的情境譯文不能再修改')
  expect(await summary()).toHaveTextContent('有未儲存的譯文')
})

test('a failed read says so without opening anything, and can be tried again', async () => {
  let down = true
  mockApi({ [`GET ${PATH}`]: () => { if (down) throw new ApiError(503, 'unavailable'); return view([locale('en', ready(), ['edit'])]) } })
  show()
  const retry = await screen.findByRole('button', { name: '再試一次' })
  expect(retry).toBeVisible()
  down = false
  await act(async () => { fireEvent.click(retry) })
  expect(await summary()).toHaveTextContent('1 種語言已翻譯')
})

test('a translation that could not be written again is said to be the earlier one', async () => {
  mockApi({
    [`GET ${PATH}`]: view([locale('en', ready(), ['regenerate', 'edit'])]),
    [`POST ${PATH}/en`]: view([], { not_rewritten: ['title'] }),
  })
  show()
  await flip()
  await screen.findByRole('textbox')
  await press('重新翻譯')
  expect(screen.getByRole('alert')).toHaveTextContent('English 這次沒翻成（活動名稱），保留原本的譯文。')
  expect(screen.getByRole('textbox')).toHaveValue('The trolley')
})

test.each<[string, string, Record<string, unknown>, boolean]>([
  ['重新翻譯', '重新翻譯', ready(), true],
  ['再試一次', '再試一次', field({ status: 'failed' }), false],
])('%s asks before it throws away typed text', async (name, confirm, cell, force) => {
  const calls = mockApi({
    [`GET ${PATH}`]: view([locale('en', cell, cell.status === 'failed' ? ['generate', 'edit'] : ['regenerate', 'edit'])]),
    [`POST ${PATH}/en`]: view([]),
  })
  show()
  await flip()
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Typed, not saved' } })
  await press(name)
  expect(calls.filter(call => call.key.startsWith('POST'))).toEqual([])
  expect(screen.getByRole('dialog')).toHaveTextContent('你打了還沒儲存的文字會不見。')
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' })) })
  expect(screen.getByRole('textbox')).toHaveValue('Typed, not saved')
  await press(name)
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: confirm })) })
  expect(calls.find(call => call.key === `POST ${PATH}/en`)?.body).toEqual({ force })
})

test('a translation saved elsewhere meanwhile is not written over, and the typed text stays', async () => {
  let text = 'Trolly'
  const calls = mockApi({
    [`GET ${PATH}`]: () => view([locale('en', ready({ text }), ['regenerate', 'edit'])]),
    [`PUT ${PATH}/en`]: (body: unknown) => {
      if ((body as { fields: { replaces: string }[] }).fields[0].replaces !== text) throw new ApiError(409, 'TRANSLATION_CHANGED')
      return view([])
    },
  })
  show()
  await flip()
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Mine' } })
  text = 'Theirs'
  await press('儲存譯文')
  expect(screen.getByRole('alert')).toHaveTextContent('這段譯文在別處改過了，沒有儲存。你打的文字還在')
  expect(screen.getByRole('textbox')).toHaveValue('Mine')
  expect(screen.getByText('目前儲存的版本')).toBeInTheDocument()
  expect(screen.getByText('Theirs')).toBeInTheDocument()
  await press('已對照，保留我的文字')
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/en`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'Mine', source_hash: HASH, replaces: 'Theirs' }] })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a language whose request failed is named, with the reason', async () => {
  mockApi({
    [`GET ${PATH}`]: view([locale('en', field(), ['generate', 'edit']), locale('es', field(), ['generate', 'edit'])]),
    [`POST ${PATH}/en`]: {},
    [`POST ${PATH}/es`]: () => { throw new ApiError(500, 'boom') },
  })
  show()
  await flip()
  await press('產生翻譯')
  expect(screen.getByRole('alert')).toHaveTextContent(/^Español 沒有翻成。/)
})

test('a language someone else is writing is not reported as failed', async () => {
  mockApi({
    [`GET ${PATH}`]: view([locale('en', field(), ['generate', 'edit'])]),
    [`POST ${PATH}/en`]: () => { throw new ApiError(409, 'TRANSLATION_IN_PROGRESS') },
  })
  await expect(translateMissing('activities', 'a-1')).resolves.toEqual({ untranslated: 1, pending: false })
})

test('an emptied field says why it cannot be saved and can be put back', async () => {
  const calls = mockApi({
    [`GET ${PATH}`]: view([{ locale: 'en', available_actions: ['edit'], fields: [ready(), ready({ field: 'scenario', text: 'No brakes' })] }]),
    [`PUT ${PATH}/en`]: view([]),
  })
  show()
  await flip()
  const [title, scenario] = await screen.findAllByRole('textbox')
  fireEvent.change(title, { target: { value: '' } })
  fireEvent.change(scenario, { target: { value: 'It has no brakes' } })
  expect(screen.getByRole('button', { name: '儲存譯文' })).toBeDisabled()
  expect(screen.getByText(/譯文不能留空/)).toBeInTheDocument()
  await press('還原')
  expect(title).toHaveValue('The trolley')
  await press('儲存譯文')
  expect(calls.find(call => call.key === `PUT ${PATH}/en`)?.body).toEqual({ fields: [{ field: 'scenario', text: 'It has no brakes', source_hash: HASH, replaces: 'No brakes' }] })
})

test('a locked translation the teacher wrote is not said to be replaced', async () => {
  const calls = mockApi({
    [`GET ${PATH}`]: view([{ locale: 'en', available_actions: ['regenerate', 'edit'], fields: [
      ready(), ready({ field: 'scenario', origin: 'teacher', text: 'Mine', editable: false }),
    ] }]),
    [`POST ${PATH}/en`]: view([]),
  })
  show()
  await flip()
  await screen.findAllByRole('textbox')
  await press('重新翻譯')
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(calls.find(call => call.key === `POST ${PATH}/en`)?.body).toEqual({ force: true })
})

test('a course name changed in the form warns about the hand-made translation, closed card and all', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', ready({ origin: 'teacher' }), ['regenerate', 'edit'])]) })
  const { rerender } = show()
  await toggle()
  expect(screen.queryByText(/手改過/)).not.toBeInTheDocument()
  rerender(<TranslationsCard kind="activities" id="a-1" version="v1" changing={['title']} />)
  expect(screen.getByText(/^儲存改過的原文後，你手改過的 English 譯文/)).toBeVisible()
  rerender(<TranslationsCard kind="activities" id="a-1" version="v1" changing={['scenario']} />)
  expect(screen.queryByText(/手改過/)).not.toBeInTheDocument()
})
