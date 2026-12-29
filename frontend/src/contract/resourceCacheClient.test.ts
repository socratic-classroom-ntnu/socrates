import { api, setCSRF } from './classroomClient'
import { keepResource, peekResource, resourceGeneration } from './resourceCache'

const respond = (status: number) => {
  globalThis.fetch = jest.fn().mockResolvedValue({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => ({}) })
}
const keep = () => keepResource('/courses', 'teacher one', resourceGeneration())

test.each(['/auth/login', '/auth/logout', '/auth/guest/upgrade'])('%s empties what was kept', async path => {
  respond(200)
  keep()
  await api(path, 'POST', {})
  expect(peekResource('/courses')).toBeUndefined()
})

test('saving another interface language empties what was kept in the old one', async () => {
  respond(200)
  keep()
  await api('/account/locale', 'PUT', { locale: 'en' })
  expect(peekResource('/courses')).toBeUndefined()
})

test('a read leaves it, a 401 empties it', async () => {
  respond(200)
  keep()
  await api('/notifications')
  expect(peekResource('/courses')).toBe('teacher one')
  respond(401)
  await expect(api('/notifications')).rejects.toBeTruthy()
  expect(peekResource('/courses')).toBeUndefined()
})

test('another account in this tab empties it', () => {
  setCSRF('token', 'one')
  keep()
  setCSRF('token', 'two')
  expect(peekResource('/courses')).toBeUndefined()
})
