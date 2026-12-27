import { fireEvent, render, screen } from '@testing-library/react'
import { ScenarioText } from './ScenarioText'
import type { SoloScenario } from './soloView'

const scenario = (extra: Partial<SoloScenario>) => ({ id: 's', index: 0, text: 'Un tranvía', ...extra }) as SoloScenario

test('a translated scenario is labelled and can show the original and back', () => {
  render(<ScenarioText scenario={scenario({ original_text: '一輛電車', translation_origin: 'ai' })} />)
  expect(screen.getByText('機器翻譯')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '看原文' }))
  expect(screen.getByText('一輛電車')).toBeInTheDocument()
  expect(screen.queryByText('Un tranvía')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '看譯文' }))
  expect(screen.getByText('Un tranvía')).toBeInTheDocument()
})

test('a person’s translation is not called a machine’s, and an original has no switch', () => {
  const { rerender } = render(<ScenarioText scenario={scenario({ original_text: '一輛電車', translation_origin: 'teacher' })} />)
  expect(screen.getByText('翻譯')).toBeInTheDocument()
  rerender(<ScenarioText scenario={scenario({ original_text: null })} />)
  expect(screen.queryByRole('button')).toBeNull()
})
