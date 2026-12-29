import { keepResource, peekResource, resourceGeneration } from '../../../contract/resourceCache'
import { backfillCourse } from './translationApi'

const view = (status: string) => ({
  enabled: true, connected: true,
  locales: [{ locale: 'en', fields: [{ field: 'name', status }], available_actions: status === 'missing' ? ['generate'] : [] }],
})

test('filling a course drops what shows its name and keeps the other pages', async () => {
  let written = false
  const original = global.fetch
  global.fetch = jest.fn(async (_url, init) => {
    if (init?.method === 'POST') written = true
    return { ok: true, status: 200, headers: { get: (name: string) => name === 'content-type' ? 'application/json' : null }, json: async () => view(written ? 'ready' : 'missing') }
  }) as never
  const unrelated = ['/teacher-bank/items', '/solo/practice/bank', '/ai-settings/connection', '/courses/c-2?role=teacher']
  const related = ['/courses', '/courses/c-1?role=teacher', '/courses/c-1/activities?role=teacher']
  for (const path of [...unrelated, ...related]) keepResource(path, {}, resourceGeneration())

  await backfillCourse('c-1')
  global.fetch = original

  expect(written).toBe(true)
  expect(unrelated.filter(path => peekResource(path))).toEqual(unrelated)
  expect(related.filter(path => peekResource(path))).toEqual([])
})
