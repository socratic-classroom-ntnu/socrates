import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { applyLocale } from '../../i18n'
import {
  ApiError,
  getTeacherVoiceConnection,
  saveTeacherVoiceConnection,
  setTeacherVoiceMode,
  testTeacherVoiceConnection,
} from '../../contract/classroomClient'
import { TeacherVoiceConnection } from './TeacherVoiceConnection'

jest.mock('../../contract/classroomClient', () => ({
  ApiError: class ApiError extends Error {
    status: number
    detail: unknown
    constructor(status: number, detail: unknown) {
      super(String(detail))
      this.status = status
      this.detail = detail
    }
  },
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
  expect(await screen.findByText('目前學生無法使用語音。')).toBeInTheDocument()
  expect(screen.queryByText('目前使用系統提供的語音。')).not.toBeInTheDocument()
  const ownChoice = await screen.findByLabelText(/自己的金鑰/)
  const systemChoice = screen.getByLabelText(/系統提供/)
  expect(systemChoice).toBeDisabled()
  fireEvent.click(ownChoice)
  fireEvent.click(within(await screen.findByRole('dialog', { name: '確認切換語音來源？' })).getByRole('button', { name: '確認' }))
  expect(await screen.findByLabelText('貼上新的 API 金鑰')).toBeInTheDocument()
})

it('自己的金鑰失效時說明學生無法使用語音並提供重新設定方式', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: false, key_last4: '7K2M' })
  render(<TeacherVoiceConnection />)
  expect(await screen.findByText('目前學生無法使用語音。')).toBeInTheDocument()
  expect(screen.getByText('金鑰已失效，末四碼 7K2M。請重新設定。')).toBeInTheDocument()
  expect(screen.queryByText('目前使用系統提供的語音。')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  expect(await screen.findByLabelText('貼上新的 API 金鑰')).toBeInTheDocument()
})

it('測試模型或聲音錯誤時顯示中文說明，未知錯誤退回通用訊息', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
  jest.mocked(testTeacherVoiceConnection)
    .mockRejectedValueOnce(new ApiError(400, 'AI_CONNECTION_VOICE_MODEL_NOT_FOUND'))
    .mockRejectedValueOnce(new ApiError(400, 'AI_CONNECTION_VOICE_VOICE_NOT_FOUND'))
    .mockRejectedValueOnce(new ApiError(400, 'UNRECOGNIZED_VOICE_FAILURE'))
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  fireEvent.change(await screen.findByLabelText('貼上新的 API 金鑰'), { target: { value: 'AIza-teacher-secret-7K2M' } })
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.change(screen.getByRole('combobox', { name: '搜尋模型名稱或供應商' }), { target: { value: 'gemini-3.8-live' } })
  fireEvent.click(await screen.findByRole('option', { name: /Gemini Live/ }))

  for (const message of [
    '找不到這個模型，或它不支援即時語音，請換一個模型。',
    '找不到這個聲音，請選擇服務支援的聲音。',
    '語音連線測試失敗，請稍後再試。',
  ]) {
    fireEvent.click(screen.getByRole('button', { name: '測試' }))
    expect(await screen.findByText(message)).toBeInTheDocument()
  }
  expect(screen.queryByText('aiSettings.voice.errors.UNRECOGNIZED_VOICE_FAILURE')).not.toBeInTheDocument()
})

it('測試成功後才儲存，並把金鑰送到語音設定 API', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
  jest.mocked(testTeacherVoiceConnection).mockResolvedValue({ ok: true })
  jest.mocked(saveTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck', key_last4: '7K2M' })
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  const keyField = await screen.findByLabelText('貼上新的 API 金鑰')
  expect(keyField).toHaveAttribute('data-1p-ignore')
  expect(keyField).toHaveAttribute('data-lpignore', 'true')
  expect(keyField).toHaveAttribute('data-bwignore')
  expect(keyField).toHaveAttribute('spellcheck', 'false')
  fireEvent.change(keyField, { target: { value: 'AIza-teacher-secret-7K2M' } })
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
