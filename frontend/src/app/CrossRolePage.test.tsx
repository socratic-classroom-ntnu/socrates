import { act, screen } from '@testing-library/react'
import { applyLocale } from '../i18n'
import { LanguageSwitcher, languageServer, switchLanguage } from '../testing/languageSwitch'
import { mockApi, renderAt, signedInTeacher } from '../testing/pageHarness'
import { CrossRolePage } from './CrossRolePage'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})

afterEach(async () => { await act(async () => { await applyLocale('zh-Hant') }) })

// Which addresses lead here, and what the page says, is in routes.test.tsx.
test.each([
  ['course', '/join?code=AB12', '/join', 'GET /course-join/preview?code=AB12', 'name'],
  ['activity', '/activities/a-1/join', '/activities/:activityId/join', 'GET /activities/a-1/join-preview', 'course_name'],
])('a teacher at a %s join link who switches language sees the course name change', async (_, url, path, preview, field) => {
  const server = languageServer(signedInTeacher)
  mockApi({ ...server.routes, [preview]: () => ({ [field]: server.say('哲學導論', 'Introduction to Philosophy') }) })
  renderAt(url, path, <><LanguageSwitcher /><CrossRolePage side="student" /></>)
  expect(await screen.findByText('哲學導論')).toBeInTheDocument()
  await switchLanguage('en')
  expect(await screen.findByText('Introduction to Philosophy')).toBeInTheDocument()
  expect(screen.queryByText('哲學導論')).toBeNull()
})
