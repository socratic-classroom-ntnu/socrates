import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { ApiError, api } from '../../../../contract/classroomClient'
import { applyLocale } from '../../../../i18n'
import { TranscriptChat } from './TranscriptChat'
import { talking } from './transcriptFixtures'
import { AGAIN_MS, forgetLimit, SETTLE_MS, TranslationBar, TranslationContext } from './translation'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

const POLL_MS = 10_000
// What the server would answer: how much is left, and what the page reads.
let untranslated = 0
let failedCount = 0
let answers: (() => unknown)[] = []
const bodies = () => jest.mocked(api).mock.calls.map(call => call[2])
const paths = () => jest.mocked(api).mock.calls.map(call => call[0])

/** A page that reads itself again every ten seconds, as the real ones do. */
function Page({ path = '/s/1', locale = 'en' }: { path?: string; locale?: string }) {
  const read = () => ({ locale, enabled: true, connected: true, available: true, untranslated_count: untranslated, failed_count: failedCount })
  const [, setState] = useState(read)
  poll = () => setState(read())
  return <TranslationBar path={path} state={read()} translated pending={false} reload={async () => { setState(read()) }} />
}
let poll = () => {}

async function pass(ms: number) {
  for (let left = ms; left > 0; left -= POLL_MS) await act(async () => { await jest.advanceTimersByTimeAsync(Math.min(left, POLL_MS)); poll() })
}
const finishes = () => { untranslated = 0; return { remaining_batches: 0 } }
const refuse = (status: number, code: string) => () => { throw new ApiError(status, { detail: { code } }) }
function setTabHidden(value: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value })
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}

beforeEach(async () => {
  // A little after a full hour, so the next one is far away.
  jest.useFakeTimers({ now: Date.UTC(2026, 11, 29, 3, 5) })
  forgetLimit()
  await applyLocale('en')
  untranslated = 4; failedCount = 0; answers = []
  jest.mocked(api).mockReset().mockImplementation(async () => (answers.shift() ?? finishes)())
})
afterEach(() => { setTabHidden(false); jest.useRealTimers(); void applyLocale('zh-Hant') })

test('readings every ten seconds ask once; what students write later waits three minutes, and never asks for the failed ones', async () => {
  render(<Page />)
  await pass(SETTLE_MS)
  expect(bodies()).toEqual([{ force: false, retry: false }])
  untranslated = 1
  await pass(AGAIN_MS - 2 * POLL_MS)
  expect(bodies()).toHaveLength(1)
  await pass(3 * POLL_MS)
  expect(bodies()).toEqual([{ force: false, retry: false }, { force: false, retry: false }])
})

test('readings while a request is under way do not send another', async () => {
  let release: (value: unknown) => void = () => {}
  answers = [() => new Promise(resolve => { release = resolve })]
  render(<Page />)
  await pass(60_000)
  expect(bodies()).toHaveLength(1)
  await act(async () => { release(finishes()) })
  expect(bodies()).toHaveLength(1)
})

test('students only clicked past are not translated', async () => {
  const { rerender } = render(<Page path="/s/1" />)
  await pass(SETTLE_MS - 100)
  rerender(<Page path="/s/2" />)
  await pass(SETTLE_MS - 100)
  rerender(<Page path="/s/3" />)
  await pass(SETTLE_MS)
  expect(paths()).toEqual(['/s/3/translations'])
})

test('another interface language is translated at once', async () => {
  const { rerender } = render(<Page />)
  await pass(SETTLE_MS)
  untranslated = 4
  rerender(<Page locale="es" />)
  await pass(SETTLE_MS)
  expect(bodies()).toHaveLength(2)
})

test('leaving the page asks for no more batches', async () => {
  let release: (value: unknown) => void = () => {}
  answers = [() => new Promise(resolve => { release = resolve })]
  const { unmount } = render(<Page />)
  await pass(SETTLE_MS)
  unmount()
  await act(async () => { release({ remaining_batches: 5 }); await jest.advanceTimersByTimeAsync(AGAIN_MS) })
  expect(bodies()).toHaveLength(1)
})

test('a tab in the background asks for nothing until it is looked at', async () => {
  setTabHidden(true)
  render(<Page />)
  await pass(AGAIN_MS)
  expect(bodies()).toHaveLength(0)
  setTabHidden(false)
  await pass(SETTLE_MS)
  expect(bodies()).toHaveLength(1)
})

test('a tab left halfway goes on once it is looked at again', async () => {
  let release: (value: unknown) => void = () => {}
  answers = [() => new Promise(resolve => { release = resolve })]
  render(<Page />)
  await pass(SETTLE_MS)
  setTabHidden(true)
  await act(async () => { release({ remaining_batches: 5 }) })
  await pass(AGAIN_MS)
  expect(bodies()).toHaveLength(1)
  setTabHidden(false)
  await pass(SETTLE_MS)
  expect(bodies()).toHaveLength(2)
})

test('a failed request is not repeated by itself, only when the teacher presses', async () => {
  answers = [refuse(424, 'TRANSLATION_UNAVAILABLE')]
  render(<Page />)
  await pass(SETTLE_MS)
  expect(screen.getByRole('alert')).toBeInTheDocument()
  await pass(2 * AGAIN_MS)
  expect(bodies()).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await pass(SETTLE_MS)
  expect(bodies()[1]).toEqual({ force: false, retry: true })
  expect(screen.queryByRole('alert')).toBeNull()
})

test('over the hour’s limit no student’s page asks by itself before the next hour', async () => {
  answers = [refuse(429, 'RATE_LIMITED')]
  const { rerender } = render(<Page path="/s/1" />)
  await pass(SETTLE_MS)
  expect(screen.getByText(/^This hour’s translation limit is used up/)).toBeInTheDocument()
  rerender(<Page path="/s/2" />)
  await pass(50 * 60_000)
  expect(paths()).toEqual(['/s/1/translations'])
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  await pass(6 * 60_000)
  expect(paths()).toEqual(['/s/1/translations', '/s/2/translations'])
})

test('over the limit the teacher can still ask', async () => {
  answers = [refuse(429, 'RATE_LIMITED')]
  render(<Page />)
  await pass(SETTLE_MS)
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await pass(SETTLE_MS)
  expect(bodies()).toHaveLength(2)
  expect(screen.queryByText(/translation limit/)).toBeNull()
})

test('one round without fewer batches is a student writing, not a failure', async () => {
  answers = [() => ({ remaining_batches: 2 }), () => ({ remaining_batches: 2 })]
  render(<Page />)
  await pass(SETTLE_MS)
  expect(bodies()).toHaveLength(3)
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
})

test('two in a row stop it for good, until the teacher presses', async () => {
  answers = Array.from({ length: 9 }, () => () => ({ remaining_batches: 2 }))
  render(<Page />)
  await pass(SETTLE_MS)
  expect(bodies()).toHaveLength(3)
  await pass(2 * AGAIN_MS)
  expect(bodies()).toHaveLength(3)
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
})

describe('a quote opened from the analysis', () => {
  // Where its message stands; a translation above it moves it.
  let top = 0
  beforeEach(() => { Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get: () => top }) })
  afterEach(() => { delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop })

  const attempt = talking()
  const focus = { message_id: attempt.messages.find(message => message.role === 'student')!.id, start: 0, end: 2 }
  const chat = (items: Record<string, { status: 'ready'; parts: Record<string, string> }>) => <TranslationContext.Provider value={{ items, locale: 'en' }}>
    <TranscriptChat attempt={attempt} studentName="Mei" footer="" focus={focus} startAtTop />
  </TranslationContext.Provider>
  const late = { 'text:0': { status: 'ready' as const, parts: { text: 'A much longer scenario.' } } }

  test('stays in view when translations arrive later', () => {
    top = 300
    const { rerender } = render(chat({}))
    expect(screen.getByTestId('transcript-scroll').scrollTop).toBe(300)
    top = 500
    rerender(chat(late))
    expect(screen.getByTestId('transcript-scroll').scrollTop).toBe(500)
  })

  test('but does not pull back a reader who scrolled away', () => {
    top = 300
    const { rerender } = render(chat({}))
    screen.getByTestId('transcript-scroll').scrollTop = 40
    top = 500
    rerender(chat(late))
    expect(screen.getByTestId('transcript-scroll').scrollTop).toBe(40)
  })
})
