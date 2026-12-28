import { act, fireEvent, screen, within } from '@testing-library/react'
import { Route } from 'react-router-dom'
import { mockApi, renderAt } from '../../../../testing/pageHarness'
import { ActivityEditorPage } from './ActivityEditorPage'
import { memoryKV, setDraftBackend } from './draftStorage'

jest.mock('../../../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../../../contract/classroomClient')>('../../../../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

beforeEach(() => setDraftBackend(memoryKV()))
afterAll(() => setDraftBackend(null))

const now = Math.floor(Date.now() / 1000)
const course = {
  role: 'teacher', id: 'c-1', name: '科技倫理', teacher_name: 'Fizzy', intro: '', goals: '', code: 'AB12CD34',
  code_enabled: true, student_count: 0, activity_count: 1, available_actions: [],
}
const draft = { title: '第三週倫理討論', scenario: '一輛失控的電車正駛向五名工人。', starts_at: null, ends_at: now + 86400 }
const activity = (scenario: string, version: string) => ({
  id: 'a-1', course_id: 'c-1', status: 'draft', locked: false, has_unpublished_changes: false, revision: null, expansion: null,
  draft_version: version, draft: { ...draft, scenario }, starts_at: null, ends_at: draft.ends_at,
  available_actions: ['update', 'publish', 'copy', 'delete'],
})
const translations = (field: Record<string, unknown>) => ({
  enabled: true, connected: true, locales: [{ locale: 'en', available_actions: ['edit'], fields: [{
    field: 'scenario', status: 'ready', origin: 'teacher', text: 'My wording', source_hash: 'a'.repeat(64), previous_text: null,
    previous_by_teacher: false, over_limit: false, max_length: 3000, editable: true, ...field,
  }] }],
})

test('a saved scenario is told at once to the card, and the hand-made translation is warned about beside the field', async () => {
  let saved = activity(draft.scenario, 'v1')
  const calls = mockApi({
    'GET /activities/a-1': () => saved, 'GET /activities/a-1/materials': { items: [] }, 'GET /courses/c-1?role=teacher': course,
    'GET /activities/a-1/translations': () => saved.draft_version === 'v1' ? translations({})
      : translations({ status: 'stale', origin: null, text: '', previous_text: 'My wording', previous_by_teacher: true, source_hash: 'b'.repeat(64) }),
    'PUT /activities/a-1': (body: unknown) => (saved = activity((body as { scenario: string }).scenario, 'v2')),
  })
  renderAt('/teach/activities/a-1/edit', '/__none', null,
    <Route path="/teach/activities/:activityId/edit" element={<ActivityEditorPage />} />)
  const card = () => screen.getByRole('heading', { level: 2, name: '多語版本' }).closest('section') as HTMLElement
  const input = await screen.findByLabelText(/^情境描述/)
  expect(await screen.findByRole('button', { name: '多語版本' })).toHaveAccessibleDescription('1 種語言已翻譯')
  expect(screen.queryByText(/你手改過/)).not.toBeInTheDocument()

  fireEvent.change(input, { target: { value: '另一個情境。' } })
  const warning = screen.getByText(/^儲存改過的原文後，你手改過的 English 譯文就不再給學生看/)
  // In the card of the two fields, not down in the closed translations card
  expect(warning.closest('section')).toBe(input.closest('section'))
  expect(calls.filter(call => call.key.startsWith('PUT') || call.key.startsWith('POST'))).toEqual([])

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '儲存變更' })) })
  expect(await within(card()).findByText('1 種語言的譯文過期')).toBeInTheDocument()
  expect(screen.getByText(/AI 的新譯文會取代你手改過的 English 譯文/)).toBeInTheDocument()
  expect(screen.queryByText(/^儲存改過的原文後/)).not.toBeInTheDocument()
})
