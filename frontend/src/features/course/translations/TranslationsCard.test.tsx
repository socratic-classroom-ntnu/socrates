import { act, fireEvent, render, screen, within } from '@testing-library/react'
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

const show = (props: { dirty?: boolean } = {}) => render(<TranslationsCard kind="activities" id="a-1" version="v1" {...props} />)
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }

test('says where each translation stands and shows the one the original left behind', async () => {
  mockApi({ [`GET ${PATH}`]: view([
    locale('en', field({ status: 'ready', origin: 'ai', text: 'The trolley', over_limit: true }), ['regenerate', 'edit']),
    locale('es', field({ status: 'stale', previous_text: 'El tranvía' }), ['generate', 'edit']),
    locale('zh-Hans', field({ status: 'failed' }), ['generate', 'edit']),
  ]) })
  show()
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
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Trolley' } })
  await press('儲存譯文')
  expect(calls.find(call => call.key === `PUT ${PATH}/en`)?.body).toEqual({ fields: [{ field: 'title', text: 'Trolley', source_hash: HASH }] })
})

test('translating again asks first when it would replace what the teacher wrote', async () => {
  const calls = mockApi({
    [`GET ${PATH}`]: view([locale('en', field({ status: 'ready', origin: 'teacher', text: 'Mine' }), ['regenerate', 'edit'])]),
    [`POST ${PATH}/en`]: view([]),
  })
  show()
  await screen.findByRole('textbox')
  await press('重新翻譯')
  expect(calls.filter(call => call.key.startsWith('POST'))).toEqual([])
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '重新翻譯' })) })
  expect(calls.find(call => call.key === `POST ${PATH}/en`)?.body).toEqual({ force: true })
})

test('unsaved text cannot be translated, and a refused request says why', async () => {
  mockApi({ [`GET ${PATH}`]: view([locale('en', field(), ['generate', 'edit'])]) })
  const first = show({ dirty: true })
  expect(await screen.findByRole('button', { name: '產生翻譯' })).toBeDisabled()
  first.unmount()
  mockApi({
    [`GET ${PATH}`]: view([locale('en', field({ status: 'failed' }), ['generate', 'edit'])]),
    [`POST ${PATH}/en`]: () => { throw new ApiError(424, 'TRANSLATION_UNAVAILABLE') },
  })
  show()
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
  fireEvent.change(await screen.findByRole('textbox'), { target: { value: 'Trolley' } })
  hash = NEW
  await act(async () => { rerender(<TranslationsCard kind="activities" id="a-1" version="v2" />) })
  expect(screen.getByRole('textbox')).toHaveValue('Trolley')
  expect(screen.getByText(/你打字之後原文改過了/)).toBeInTheDocument()
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/en`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'Trolley', source_hash: HASH }] })
  expect(screen.getByRole('textbox')).toHaveValue('Trolley')
  await press('已對照，保留我的文字')
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/en`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'Trolley', source_hash: NEW }] })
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
  const [title, scenario] = await screen.findAllByRole('textbox')
  fireEvent.change(title, { target: { value: 'El dilema' } })
  fireEvent.change(scenario, { target: { value: 'No tiene frenos' } })
  await press('儲存譯文')
  expect(title).toHaveValue('El dilema')
  expect(scenario).toHaveValue('Sin frenos')
  await press('儲存譯文')
  expect(calls.filter(call => call.key === `PUT ${PATH}/es`).at(-1)?.body).toEqual({ fields: [{ field: 'title', text: 'El dilema', source_hash: HASH }] })
})
