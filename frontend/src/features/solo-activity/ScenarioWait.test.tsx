import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ApiError } from '../../contract/classroomClient'
import { AppRoutes } from '../../app/routes'
import { AuthProvider } from '../auth/AuthContext'
import { applyLocale } from '../../i18n'
import { mockApi, signedIn, Where } from '../../testing/pageHarness'
import { ScenarioText } from './ScenarioText'
import type { SoloScenario } from './soloView'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('../../app/legacyRoutes', () => ({
  LegacyClassroomRoute: () => null,
  LegacyTeacherCourseRoute: () => null,
  LegacyTeacherRoute: () => null,
}))

const activity = {
  activity_id: 'a-1', title: 'The trolley', course_id: 'c-1', course_name: 'Ethics',
  status: 'open', ends_at: 1_900_000_000, attempt: null,
}
const given = { id: 'attempt-1', state: 'answering', scenario_index: 0, current_turn: 0, review_status: 'not_started', progress: [{ index: 0, status: 'in_dialogue' }] }
const CHECK = 'GET /solo/activities/a-1/scenario-translation'
const START = 'POST /solo/activities/a-1/attempt'
const PREPARING = 'Getting your language ready…'

type Routes = Parameters<typeof mockApi>[0]

async function open(routes: Routes) {
  // Once started the activity has its attempt, or the dialogue page sends the student back.
  let started = false
  const calls = mockApi({
    'GET /auth/me': { ...signedIn, locale: 'en' },
    'GET /solo/activities/a-1': () => started ? { ...activity, attempt: given } : activity,
    [START]: () => { started = true; return { id: 'attempt-1' } },
    'GET /solo/attempts/attempt-1': () => new Promise(() => {}),
    ...routes,
  })
  const page = render(<MemoryRouter initialEntries={['/learn/activities/a-1']}>
    <AuthProvider><AppRoutes /><Where /></AuthProvider>
  </MemoryRouter>)
  const button = await screen.findByRole('button', { name: /Start dialogue|Continue dialogue/ }, { timeout: 5000 })
  const count = (key: string) => calls.filter(call => call.key === key).length
  return { ...page, button, count }
}

const press = (button: HTMLElement) => act(async () => { fireEvent.click(button) })
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms) })
const waitingLine = () => screen.queryAllByRole('status').find(node => node.textContent === PREPARING)
const inDialogue = () => screen.getByTestId('where').textContent === '/learn/activities/a-1/dialogue'

beforeEach(async () => {
  await applyLocale('en')
})
afterEach(() => {
  jest.useRealTimers()
})

test('waits with a spoken status while the scenario is being translated, then starts once', async () => {
  let translating = true
  const page = await open({ [CHECK]: () => ({ translating }) })
  jest.useFakeTimers()
  await press(page.button)

  expect(waitingLine()).toBeDefined()
  expect(page.button).toBeDisabled()
  await pass(4500)
  expect(page.count(CHECK)).toBeGreaterThanOrEqual(3)
  expect(page.count(START)).toBe(0)

  translating = false
  await pass(1500)
  expect(page.count(START)).toBe(1)
  expect(inDialogue()).toBe(true)
})

test('starts with the original after 30 seconds, even if a check never answers', async () => {
  let asked = 0
  const page = await open({ [CHECK]: () => (asked++ < 3 ? { translating: true } : new Promise(() => {})) })
  jest.useFakeTimers()
  await press(page.button)

  await pass(29_900)
  expect(page.count(START)).toBe(0)
  await pass(200)
  expect(page.count(START)).toBe(1)
  expect(inDialogue()).toBe(true)
})

test('nothing to wait for: starts at once and never says it is preparing', async () => {
  const page = await open({ [CHECK]: { translating: false } })
  jest.useFakeTimers()
  await press(page.button)

  expect(page.count(CHECK)).toBe(1)
  expect(page.count(START)).toBe(1)
  expect(waitingLine()).toBeUndefined()
})

test('a double press while waiting makes one attempt', async () => {
  let translating = true
  const page = await open({ [CHECK]: () => ({ translating }) })
  jest.useFakeTimers()
  await press(page.button)
  await press(page.button)
  translating = false
  await pass(3000)

  expect(page.count(START)).toBe(1)
})

test('leaving while waiting starts nothing and takes the student nowhere', async () => {
  let translating = true
  const page = await open({ [CHECK]: () => ({ translating }), 'GET /courses/c-1': () => new Promise(() => {}), 'GET /courses/c-1/activities': () => new Promise(() => {}) })
  jest.useFakeTimers()
  await press(page.button)
  await press(screen.getByRole('link', { name: 'Back to the course' }))
  translating = false
  await pass(31_000)

  expect(page.count(START)).toBe(0)
  expect(screen.getByTestId('where').textContent).toBe('/learn/courses/c-1')
})

test('resuming an attempt asks nothing and waits for nothing', async () => {
  const page = await open({
    'GET /solo/activities/a-1': { ...activity, attempt: given },
  })
  await press(page.button)

  expect(page.count(CHECK)).toBe(0)
  expect(page.count(START)).toBe(0)
  expect(inDialogue()).toBe(true)
})

test('a check that fails before any waiting does not hold the start back', async () => {
  const page = await open({ [CHECK]: () => { throw new ApiError(500, 'SERVER_ERROR') } })
  jest.useFakeTimers()
  await press(page.button)

  expect(page.count(START)).toBe(1)
})

test('a lost connection in the middle of the wait is tried again', async () => {
  let asked = 0
  const page = await open({ [CHECK]: () => {
    asked += 1
    if (asked === 2) throw new TypeError('Failed to fetch')
    return { translating: asked < 4 }
  } })
  jest.useFakeTimers()
  await press(page.button)
  await pass(1500)
  expect(page.count(START)).toBe(0)
  await pass(3000)

  expect(page.count(START)).toBe(1)
})

test('an activity that closed meanwhile gives the usual message', async () => {
  let translating = true
  const page = await open({
    [CHECK]: () => ({ translating }),
    [START]: () => { throw new ApiError(409, 'ACTIVITY_NOT_OPEN') },
  })
  jest.useFakeTimers()
  await press(page.button)
  translating = false
  await pass(1500)

  expect(screen.getByRole('alert')).toHaveTextContent(/cannot be started|can't be started|not open/i)
  expect(waitingLine()).toBeUndefined()
  expect(page.button).toBeEnabled()
})

test('an attempt that began without a translation says why it is in the original', async () => {
  const scenario = { id: 's1', index: 0, text: '一輛電車', original_text: null, translation_origin: 'untranslated', text_lang: 'zh-Hant' } as SoloScenario
  const { rerender } = render(<ScenarioText scenario={scenario} />)

  const note = 'There was no translation in your language when you started, so this is the original.'
  expect(screen.getByText(note)).toBeInTheDocument()
  expect(screen.getByText('一輛電車')).toHaveAttribute('lang', 'zh-Hant')
  expect(screen.queryByRole('button')).toBeNull()
  rerender(<ScenarioText scenario={{ ...scenario, translation_origin: null }} />)
  expect(screen.queryByText(note)).toBeNull()
})
