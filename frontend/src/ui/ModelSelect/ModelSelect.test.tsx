import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { useState } from 'react'
import type { ModelOption } from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { effortAdjustable, ModelSelect, type Effort } from './ModelSelect'
import { recommendedIn } from './recommendedModels'

const model = (id: string, adjustable = true): ModelOption => ({ id, name: id, provider: null, free: false, effort_adjustable: adjustable })
const MODELS = [model('claude-haiku-4-5', false), model('claude-opus-5-6'), model('claude-sonnet-5-6')]

function Picker({ withEffort = true }: { withEffort?: boolean }) {
  const [value, setValue] = useState('claude-sonnet-5-6')
  const [effort, setEffort] = useState<Effort>('medium')
  return <><ModelSelect
    id="model" value={value} models={MODELS} provider="Anthropic" freeBadge={null} allLabel="全部模型"
    listLabel="模型" placeholder="選擇模型" disabled={false} invalid={false}
    search={{ label: '搜尋', placeholder: '搜尋' }} typedLabel={text => `使用「${text}」`} note={() => '說明'}
    effort={withEffort ? { value: effort, adjustable: effortAdjustable('anthropic', value, MODELS, null), onChange: setEffort } : undefined}
    onChange={setValue}
  /><button type="button">外面</button></>
}

const field = () => document.getElementById('model')!
const list = () => screen.queryByRole('listbox')

beforeEach(async () => { await applyLocale('zh-Hant') })

test('推薦 comes first, picking keeps the menu open, and the level can follow', () => {
  render(<Picker />)
  expect(field()).toHaveTextContent('claude-sonnet-5-6思考強度：中')
  fireEvent.click(field())
  const options = within(list()!).getAllByRole('option').map(option => option.getAttribute('data-value'))
  expect(options).toEqual(['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-4-5', 'claude-opus-5-6', 'claude-sonnet-5-6'])
  expect(screen.getByText('推薦模型')).toBeInTheDocument()
  expect(within(list()!).getAllByRole('option', { selected: true })).toHaveLength(1)
  expect(screen.getByRole('radio', { name: '中' })).toBeChecked()
  expect(screen.getByText('速度和品質平衡（預設）')).toBeInTheDocument()

  fireEvent.click(within(list()!).getAllByRole('option')[1])
  expect(list()).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: '高' }))
  expect(screen.getByText('想得較久、較貴')).toBeInTheDocument()
  expect(field()).toHaveTextContent('claude-opus-5-6思考強度：高')
})

test('a click outside, Esc (from the levels too) or the field closes it', () => {
  render(<Picker />)
  fireEvent.click(field())
  fireEvent.mouseDown(screen.getByRole('button', { name: '外面' }))
  expect(list()).not.toBeInTheDocument()
  fireEvent.click(field())
  fireEvent.keyDown(screen.getByRole('radio', { name: '中' }), { key: 'Escape' })
  expect(list()).not.toBeInTheDocument()
  expect(field()).toHaveFocus()
  fireEvent.click(field())
  fireEvent.click(field())
  expect(list()).not.toBeInTheDocument()
})

test('Tab leaves the search box for the levels without closing', () => {
  render(<Picker />)
  fireEvent.click(field())
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Tab' })
  act(() => { screen.getByRole('radio', { name: '中' }).focus() })
  expect(list()).toBeInTheDocument()
  act(() => { screen.getByRole('button', { name: '外面' }).focus() })
  expect(list()).not.toBeInTheDocument()
})

test('a model without levels turns the control off and drops the level from the field', () => {
  render(<Picker />)
  fireEvent.click(field())
  fireEvent.click(within(list()!).getAllByRole('option')[2])
  for (const level of screen.getAllByRole('radio')) expect(level).toBeDisabled()
  expect(screen.getByText('這個模型不能調思考強度')).toBeInTheDocument()
  expect(field()).toHaveTextContent(/^claude-haiku-4-5$/)
})

test('searching hides the recommended group', () => {
  render(<Picker />)
  fireEvent.click(field())
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'opus' } })
  expect(screen.queryByText('推薦模型')).not.toBeInTheDocument()
  expect(document.querySelectorAll('[data-value]')).toHaveLength(1)
})

test('without effort (voice models) it is the plain list, closing on a pick', () => {
  render(<Picker withEffort={false} />)
  fireEvent.click(field())
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  expect(screen.queryByText('推薦模型')).not.toBeInTheDocument()
  fireEvent.click(within(list()!).getAllByRole('option')[0])
  expect(list()).not.toBeInTheDocument()
})

test('推薦 lists only what the service has, by OpenRouter or direct id', () => {
  const ids = (...found: string[]) => recommendedIn(found.map(id => ({ id }))).map(item => item.model.id)
  expect(ids('openai/gpt-6', 'google/gemini-4-hydrogen', 'anthropic/claude-sonnet-5.6', 'anthropic/claude-haiku-5.5')).toEqual(['anthropic/claude-sonnet-5.6', 'anthropic/claude-haiku-5.5', 'google/gemini-4-hydrogen'])
  expect(ids('claude-haiku-5-5-20261001', 'claude-opus-5')).toEqual(['claude-haiku-5-5-20261001'])
  expect(ids('gpt-6')).toEqual([])
})

test('adjustable: the list first, then the saved connection; unknown is not called fixed', () => {
  const saved = { adapter: 'anthropic', model: 'typed', effort_adjustable: false }
  expect(effortAdjustable('anthropic', 'claude-haiku-4-5', MODELS, null)).toBe(false)
  expect(effortAdjustable('anthropic', 'typed', MODELS, saved)).toBe(false)
  expect(effortAdjustable('openai', 'typed', MODELS, saved)).toBe(true)
  expect(effortAdjustable('openai-compatible', 'any', [], null)).toBe(false)
})
