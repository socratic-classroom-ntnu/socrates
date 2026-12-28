import { forgetSoloSent, soloArrived, soloDraftKey, soloSendId, unsentSoloDraft, writeSoloDraft } from './soloDraft'
import type { SoloAttemptView } from './soloView'

const said = (...texts: string[]) => ({ id: 'attempt', scenario_index: 0,
  messages: texts.map((text, index) => ({ id: `m-${index}`, role: 'student', scenario_index: 0, text })) }) as unknown as SoloAttemptView

beforeEach(() => {
  localStorage.clear()
  let next = 0
  jest.spyOn(crypto, 'randomUUID').mockImplementation(() => `id-${++next}` as ReturnType<typeof crypto.randomUUID>)
})
afterEach(() => { jest.restoreAllMocks() })

test('the same message keeps its id until it is seen stored, however it was edited in between', () => {
  expect(soloSendId(said(), '會')).toBe('id-1')
  writeSoloDraft(soloDraftKey('attempt', 0), '會，因為')
  writeSoloDraft(soloDraftKey('attempt', 0), '會')
  expect(soloSendId(said(), '會')).toBe('id-1')
})

test('the same words said again on purpose are another message', () => {
  expect(soloSendId(said('對'), '對')).toBe('id-1')
  expect(soloArrived(said('對'))).toBeNull()
  expect(soloArrived(said('對', '對'))).toBe('對')
  expect(soloSendId(said('對', '對'), '對')).toBe('id-2')
})

test('only the message that arrived is no longer unsent', () => {
  soloSendId(said(), '會')
  writeSoloDraft(soloDraftKey('attempt', 0), '會')
  expect(unsentSoloDraft(said())).toBe('會')
  expect(unsentSoloDraft(said('會'))).toBe('')
  forgetSoloSent(said('會'))
  expect(unsentSoloDraft(said('會'))).toBe('會')
})
