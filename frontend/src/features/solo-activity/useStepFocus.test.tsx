import { render, screen } from '@testing-library/react'
import type { SoloAttemptView } from './soloView'
import { CARD_ID, useStepFocus } from './useStepFocus'

const matchMedia = window.matchMedia
afterEach(() => { Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia }) })
function pointer(kind: 'fine' | 'coarse') {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({ matches: query === `(pointer: ${kind})` }) })
}

const talking = { state: 'in_dialogue', scenario_index: 0, candidate_summary: null, final_summary: null, available_actions: ['send_message'] } as unknown as SoloAttemptView
const waiting = { ...talking, state: 'awaiting_tutor', available_actions: [] } as unknown as SoloAttemptView
const confirming = { ...talking, state: 'confirming', candidate_summary: { stance: '拉' }, summary_digest: 'd-1', available_actions: ['confirm_viewpoint'] } as unknown as SoloAttemptView
const next = { ...talking, state: 'answering', scenario_index: 1 } as unknown as SoloAttemptView

function Page({ view }: { view: SoloAttemptView }) {
  useStepFocus(view)
  return <>
    <input aria-label="查一查" />
    {view.candidate_summary ? <section id={CARD_ID} tabIndex={-1} aria-label="卡片"><button>對</button></section> : <textarea id="solo-answer" aria-label="回答" />}
  </>
}

test('the card, then the next scenario\'s box, take the focus that went with the last step', () => {
  pointer('fine')
  const { rerender } = render(<Page view={talking} />)
  expect(document.body).toHaveFocus()
  screen.getByLabelText('回答').focus()
  rerender(<Page view={waiting} />)
  rerender(<Page view={confirming} />)
  expect(screen.getByLabelText('卡片')).toHaveFocus()
  screen.getByRole('button').focus()
  rerender(<Page view={next} />)
  expect(screen.getByLabelText('回答')).toHaveFocus()
})

test('on a touch screen the box is not focused, so no keyboard comes up', () => {
  pointer('coarse')
  const { rerender } = render(<Page view={confirming} />)
  rerender(<Page view={next} />)
  expect(document.body).toHaveFocus()
})

test('a student typing somewhere else keeps the focus', () => {
  pointer('fine')
  const { rerender } = render(<Page view={talking} />)
  screen.getByLabelText('查一查').focus()
  rerender(<Page view={confirming} />)
  expect(screen.getByLabelText('查一查')).toHaveFocus()
})

test('a reply in the same scenario moves nothing', () => {
  pointer('fine')
  const { rerender } = render(<Page view={talking} />)
  rerender(<Page view={waiting} />)
  rerender(<Page view={{ ...talking }} />)
  expect(document.body).toHaveFocus()
})
