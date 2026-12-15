import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { applyLocale } from '../../i18n'
import {
  getTeacherVoiceConnection,
  saveTeacherVoiceConnection,
  setTeacherVoiceMode,
  testTeacherVoiceConnection,
} from '../../contract/classroomClient'
import { TeacherVoiceConnection } from './TeacherVoiceConnection'

jest.mock('../../contract/classroomClient', () => ({
  ApiError: class ApiError extends Error { detail: unknown; constructor(detail: unknown) { super(String(detail)); this.detail = detail } },
  getTeacherVoiceConnection: jest.fn(),
  listTeacherVoiceModels: jest.fn(async () => ({ models: [{ id: 'gemini-3.8-live', name: 'Gemini Live' }] })),
  saveTeacherVoiceConnection: jest.fn(),
  setTeacherVoiceMode: jest.fn(),
  testTeacherVoiceConnection: jest.fn(),
}))

const initial = {
  mode: 'system' as const, configured: false, adapter: null, model: null, voice_name: null,
  key_last4: null, key_usable: false, platform_enabled: true, system_available: true,
  voices: { gemini: ['Puck'], openai: ['marin'] }, default_voices: { gemini: 'Puck', openai: 'marin' },
}

async function confirmOwnSelection() {
  fireEvent.click(await screen.findByLabelText(/自己的金鑰/))
  const dialog = screen.queryByRole('dialog', { name: '確認切換語音來源？' })
  if (dialog) fireEvent.click(within(dialog).getByRole('button', { name: '確認' }))
}

beforeEach(async () => {
  jest.clearAllMocks()
  await applyLocale('zh-Hant')
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue(initial)
})

it('平台關閉語音時只顯示說明，不顯示設定表單', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, platform_enabled: false })
  render(<TeacherVoiceConnection />)
  expect(await screen.findByText('平台目前沒有開放語音模式。')).toBeInTheDocument()
  expect(screen.queryByLabelText('貼上新的 API 金鑰')).toBeNull()
})

it('系統語音不可用時停用系統選項並可填自己的連線', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
  render(<TeacherVoiceConnection />)
  const ownChoice = await screen.findByLabelText(/自己的金鑰/)
  const systemChoice = screen.getByLabelText(/系統提供/)
  expect(systemChoice).toBeDisabled()
  fireEvent.click(ownChoice)
  fireEvent.click(within(await screen.findByRole('dialog', { name: '確認切換語音來源？' })).getByRole('button', { name: '確認' }))
  expect(await screen.findByLabelText('貼上新的 API 金鑰')).toBeInTheDocument()
})

it('測試成功後才儲存，並把金鑰送到語音設定 API', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
  jest.mocked(testTeacherVoiceConnection).mockResolvedValue({ ok: true })
  jest.mocked(saveTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck', key_last4: '7K2M' })
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  fireEvent.change(await screen.findByLabelText('貼上新的 API 金鑰'), { target: { value: 'AIza-teacher-secret-7K2M' } })
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.change(screen.getByRole('combobox', { name: '搜尋模型名稱或供應商' }), { target: { value: 'gemini-3.8-live' } })
  fireEvent.click(await screen.findByRole('option', { name: /Gemini Live/ }))
  fireEvent.click(screen.getByRole('button', { name: '測試' }))
  await waitFor(() => expect(testTeacherVoiceConnection).toHaveBeenCalledWith({ adapter: 'gemini', api_key: 'AIza-teacher-secret-7K2M', model: 'gemini-3.8-live', voice_name: 'Puck' }))
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await waitFor(() => expect(saveTeacherVoiceConnection).toHaveBeenCalled())
  expect(screen.getByText('•••• •••• 7K2M')).toBeInTheDocument()
  expect(setTeacherVoiceMode).not.toHaveBeenCalled()
})
