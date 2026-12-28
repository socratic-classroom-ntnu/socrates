import { fireEvent, render, screen } from '@testing-library/react'
import { applyLocale } from '../../i18n'
import { SoloComposer } from './SoloComposer'
import type { SoloAttemptView } from './soloView'

const view = { id: 'attempt', scenario_index: 0, state: 'answering', available_actions: ['send_message'] } as SoloAttemptView
const entry = { startable: true, startFull: jest.fn() }
const props = { view, pending: false, onSend: jest.fn(), voiceEntry: entry }
const start = () => screen.getByRole('button', { name: '開始語音模式' })

beforeEach(async () => {
  await applyLocale('zh-Hant')
  localStorage.clear()
  jest.clearAllMocks()
})

test('輸入框的靜止球直接開啟全螢幕，不會送出草稿', () => {
  render(<SoloComposer {...props} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '我還在想' } })
  expect(start().querySelector('canvas')).toHaveClass('solo-voice__sphere--off')
  fireEvent.click(start())
  expect(entry.startFull).toHaveBeenCalledTimes(1)
  expect(props.onSend).not.toHaveBeenCalled()
  expect(screen.getByRole('textbox')).toHaveValue('我還在想')
})

test('語音停用不影響文字送出', () => {
  render(<SoloComposer {...props} voiceEntry={{ ...entry, startable: false }} />)
  expect(start()).toBeDisabled()
  fireEvent.click(start())
  expect(entry.startFull).not.toHaveBeenCalled()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '理由' } })
  expect(screen.getByRole('button', { name: '送出回答' })).toBeEnabled()
})

test('送出中與等待回覆都保留停用的球，回覆後恢復', () => {
  const { rerender } = render(<SoloComposer {...props} pending />)
  expect(start()).toBeDisabled()
  rerender(<SoloComposer {...props} view={{ ...view, state: 'awaiting_tutor', available_actions: [] }} />)
  expect(start()).toBeDisabled()
  // #305: while Socrates replies the student may draft the next message; only voice waits.
  expect(screen.getByRole('textbox')).toBeEnabled()
  rerender(<SoloComposer {...props} />)
  expect(start()).toBeEnabled()
})

test('沒有入口或沒有輸入框就沒有球', () => {
  const { rerender } = render(<SoloComposer {...props} voiceEntry={undefined} />)
  expect(screen.queryByRole('button', { name: '開始語音模式' })).toBeNull()
  expect(screen.getByRole('textbox')).toBeEnabled()
  rerender(<SoloComposer {...props} view={{ ...view, available_actions: ['confirm_viewpoint'] }} />)
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('button', { name: '開始語音模式' })).toBeNull()
})

test('只有拿到語音入口的輸入框才標記，手機據此藏起沒在錄音的聽寫麥克風', () => {
  const { container, rerender } = render(<SoloComposer {...props} />)
  expect(container.querySelector('.solo-composer')).toHaveClass('solo-composer--voice-entry')
  rerender(<SoloComposer {...props} voiceEntry={undefined} />)
  expect(container.querySelector('.solo-composer')).not.toHaveClass('solo-composer--voice-entry')
})

test('貼上超過上限的字會全部保留，說明超過多少，刪到上限內才能送出', () => {
  render(<SoloComposer {...props} />)
  const box = screen.getByRole('textbox')
  const long = '甲'.repeat(4500) + '結尾重要'
  fireEvent.change(box, { target: { value: long } })
  expect(box).not.toHaveAttribute('maxlength')
  expect(box).toHaveValue(long)
  expect(screen.getByText('超過 504 字。一則最多 4000 字，刪短後才能送出。')).toHaveAttribute('role', 'status')
  expect(screen.getByRole('button', { name: '送出回答' })).toBeDisabled()
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(props.onSend).not.toHaveBeenCalled()

  // 前後空白不會送出，也不算；表情符號跟後端一樣算一個字
  fireEvent.change(box, { target: { value: ` ${'😀'.repeat(4000)} ` } })
  expect(screen.queryByText(/一則最多/)).toBeNull()
  expect(screen.getByRole('button', { name: '送出回答' })).toBeEnabled()
})
