import { fireEvent, render, screen } from '@testing-library/react'
import { ScenarioBoard } from './ScenarioBoard'
import type { SoloScenario } from './soloView'

const firstScenario: SoloScenario = {
  id: 's1', index: 0, text: '第一個情境', answer: null, change: null,
  status: 'in_progress', confirmed_summary: null,
}

test.each([
  { number: 2, index: 1 },
  { number: 3, index: 2 },
])('unanswered scenario $number starts collapsed and can be toggled manually', ({ index }) => {
  render(<ScenarioBoard scenario={{ ...firstScenario, id: `s${index + 1}`, index }} />)

  const toggle = screen.getByRole('button', { name: '展開情境' })
  const text = screen.getByText(firstScenario.text)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(text).toHaveClass('solo-question__scenario--folded')
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(text).not.toHaveClass('solo-question__scenario--folded')
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(text).toHaveClass('solo-question__scenario--folded')
})

test('the first scenario starts open and automatically folds when answered', () => {
  const { rerender } = render(<ScenarioBoard scenario={firstScenario} />)
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'true')

  rerender(<ScenarioBoard scenario={{ ...firstScenario, answer: '我的直覺' }} />)
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false')
})

test('switching scenarios resets a manually opened board even when both defaults are collapsed', () => {
  const { rerender } = render(<ScenarioBoard scenario={{ ...firstScenario, answer: '我的直覺' }} />)
  fireEvent.click(screen.getByRole('button'))
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'true')

  const second = { ...firstScenario, id: 's2', index: 1 }
  rerender(<ScenarioBoard scenario={second} />)
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false')
  fireEvent.click(screen.getByRole('button'))

  rerender(<ScenarioBoard scenario={{ ...second, id: 's3', index: 2 }} />)
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'false')
})

test.each([false, true])('dialogue updates preserve the manually selected open state: %s', open => {
  const scenario = { ...firstScenario, id: 's2', index: 1, answer: '我的直覺' }
  const { rerender } = render(<ScenarioBoard scenario={scenario} />)
  fireEvent.click(screen.getByRole('button'))
  if (!open) fireEvent.click(screen.getByRole('button'))

  rerender(<ScenarioBoard scenario={{ ...scenario }} progress={<span>對話已更新</span>} />)
  expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', String(open))
})
