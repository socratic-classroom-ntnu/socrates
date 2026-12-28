import { fireEvent, render, screen } from '@testing-library/react'
import { ScenarioText } from './ScenarioText'
import type { SoloScenario } from './soloView'

const scenario = (extra: Partial<SoloScenario>) => ({ id: 's', index: 0, text: 'Un tranvía', ...extra }) as SoloScenario

test('a translated scenario is labelled and can show the original and back', () => {
  render(<ScenarioText scenario={scenario({ original_text: '一輛電車', translation_origin: 'ai', text_lang: 'es', original_lang: 'zh-Hant' })} />)
  expect(screen.getByText('機器翻譯')).toBeInTheDocument()
  expect(screen.getByText('Un tranvía')).toHaveAttribute('lang', 'es')
  fireEvent.click(screen.getByRole('button', { name: '看原文' }))
  expect(screen.getByText('一輛電車')).toHaveAttribute('lang', 'zh-Hant')
  expect(screen.queryByText('Un tranvía')).toBeNull()
  // The teacher's own words are never called a machine's.
  expect(screen.queryByText('機器翻譯')).toBeNull()
  expect(screen.getByText('原文')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '看譯文' })).not.toHaveAttribute('aria-pressed')
  fireEvent.click(screen.getByRole('button', { name: '看譯文' }))
  expect(screen.getByText('Un tranvía')).toBeInTheDocument()
})

test('a person’s translation is not called a machine’s, and an original has no switch', () => {
  const { rerender } = render(<ScenarioText scenario={scenario({ original_text: '一輛電車', translation_origin: 'teacher' })} />)
  expect(screen.getByText('翻譯')).toBeInTheDocument()
  rerender(<ScenarioText scenario={scenario({ original_text: '一輛電車', translation_origin: 'bank' })} />)
  expect(screen.getByText('翻譯')).toBeInTheDocument()
  expect(screen.queryByText('機器翻譯')).toBeNull()
  rerender(<ScenarioText scenario={scenario({ original_text: null })} />)
  expect(screen.queryByRole('button')).toBeNull()
})
