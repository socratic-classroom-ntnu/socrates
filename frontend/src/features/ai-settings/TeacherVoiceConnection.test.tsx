import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { applyLocale } from '../../i18n'
import {
  ApiError,
  deleteTeacherVoiceConnection,
  getTeacherVoiceConnection,
  listTeacherVoiceModels,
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
  deleteTeacherVoiceConnection: jest.fn(),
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
  const dialog = screen.queryByRole('dialog', { name: '改用自己的金鑰？' })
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
  fireEvent.click(within(await screen.findByRole('dialog', { name: '改用自己的金鑰？' })).getByRole('button', { name: '確認' }))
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

it('使用系統語音時只能用上方的選項切換，說明裡沒有另外的切換按鈕', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false, configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  jest.mocked(setTeacherVoiceMode).mockResolvedValue({ ...initial, system_available: false, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  render(<TeacherVoiceConnection />)
  expect(await screen.findByText('目前學生無法使用語音。')).toBeInTheDocument()
  expect(screen.getByText('已保留自己的金鑰，末四碼 7K2M。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '自己的金鑰' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '切回自己的金鑰' })).not.toBeInTheDocument()

  await confirmOwnSelection()
  await waitFor(() => expect(setTeacherVoiceMode).toHaveBeenCalledWith('own'))
  expect(await screen.findByText('•••• •••• 7K2M')).toBeInTheDocument()
})

it('使用系統語音而保留的金鑰已失效時，選自己的金鑰並確認後打開設定表單', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, configured: true, key_usable: false, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  render(<TeacherVoiceConnection />)
  expect(await screen.findByText('金鑰已失效，末四碼 7K2M。請重新設定。')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '更換金鑰或模型' })).not.toBeInTheDocument()

  await confirmOwnSelection()
  expect(await screen.findByLabelText('貼上新的 API 金鑰')).toBeInTheDocument()
  expect(setTeacherVoiceMode).not.toHaveBeenCalled()
})

it('刪除時設定剛被別處更新，提示重新整理而不是通用失敗', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck', updated_at: 1765800000 })
  jest.mocked(deleteTeacherVoiceConnection).mockRejectedValue(new ApiError(409, 'AI_CONNECTION_VOICE_CHANGED'))
  render(<TeacherVoiceConnection />)
  fireEvent.click(await screen.findByRole('button', { name: '更換金鑰或模型' }))
  fireEvent.click(await screen.findByRole('button', { name: '語音連線操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '刪除金鑰' }))
  fireEvent.click(within(await screen.findByRole('dialog', { name: '刪除語音金鑰' })).getByRole('button', { name: '刪除金鑰' }))
  expect(await screen.findByText('設定剛被更新，請重新整理後再試。')).toBeInTheDocument()
  expect(screen.queryByText('刪除語音金鑰失敗，請稍後再試。')).not.toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('button', { name: '測試連線' }))
    expect(await screen.findByText(message)).toBeInTheDocument()
  }
  expect(screen.queryByText('aiSettings.voice.errors.UNRECOGNIZED_VOICE_FAILURE')).not.toBeInTheDocument()
})

it('瀏覽器能遮罩文字時，金鑰欄位改用遮罩文字欄，避免被當成登入密碼', async () => {
  const realCSS = window.CSS
  window.CSS = { ...realCSS, supports: (property: string) => property === '-webkit-text-security' } as typeof CSS
  try {
    jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
    render(<TeacherVoiceConnection />)
    await confirmOwnSelection()
    const keyField = await screen.findByLabelText('貼上新的 API 金鑰')
    expect(keyField).toHaveAttribute('type', 'text')
    expect(keyField).toHaveAttribute('autocomplete', 'off')
    expect(keyField).toHaveAttribute('data-masked', 'true')
  } finally {
    window.CSS = realCSS
  }
})

it('更換金鑰或模型時沿用已存的金鑰自動載入模型清單，不需要另外按載入模型', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck', updated_at: 1765800000 })
  render(<TeacherVoiceConnection />)
  fireEvent.click(await screen.findByRole('button', { name: '更換金鑰或模型' }))
  await waitFor(() => expect(listTeacherVoiceModels).toHaveBeenCalledWith({ adapter: 'gemini' }))
  expect(screen.queryByRole('button', { name: '載入模型' })).not.toBeInTheDocument()
})

it('沿用已存的金鑰載入清單時，不在清單裡的已存模型不會被清掉', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-custom-typed', voice_name: 'Puck', updated_at: 1765800000 })
  render(<TeacherVoiceConnection />)
  fireEvent.click(await screen.findByRole('button', { name: '更換金鑰或模型' }))
  await waitFor(() => expect(listTeacherVoiceModels).toHaveBeenCalled())
  await waitFor(() => expect(screen.getByRole('button', { name: '測試連線' })).toBeEnabled())
  expect(screen.getByLabelText('選擇模型')).toHaveTextContent('gemini-custom-typed')
})

it('測試連線只有一個按鈕，放在金鑰欄旁邊；底部只剩取消和套用', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  const keyField = await screen.findByLabelText('貼上新的 API 金鑰')
  const tests = screen.getAllByRole('button', { name: '測試連線' })
  expect(tests).toHaveLength(1)
  expect(keyField.closest('div')?.parentElement?.parentElement).toContainElement(tests[0])
  expect(screen.queryByRole('button', { name: '測試' })).not.toBeInTheDocument()
})

it('模型選單比照後台：用共用選單原本的樣式', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, system_available: false })
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  fireEvent.change(await screen.findByLabelText('貼上新的 API 金鑰'), { target: { value: 'AIza-teacher-secret-7K2M' } })
  const trigger = screen.getByLabelText('選擇模型')
  // 一般 AI 分頁的頁面樣式（AIConnection.module.css 的 .select）不套在語音的模型選單上。
  expect(trigger.parentElement?.className.split(' ')).toEqual(['select'])
})

it('切換來源的確認框依方向寫清楚費用、金鑰保留和對話可能中斷', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  render(<TeacherVoiceConnection />)
  fireEvent.click(await screen.findByLabelText(/系統提供/))
  const toSystem = await screen.findByRole('dialog', { name: '改回系統提供？' })
  expect(toSystem).toHaveTextContent('你的金鑰會保留。正在使用語音的學生，對話可能會中斷。')
  fireEvent.click(within(toSystem).getByRole('button', { name: '取消' }))
})

it('改用自己的金鑰的確認框只說費用和對話可能中斷', async () => {
  render(<TeacherVoiceConnection />)
  fireEvent.click(await screen.findByLabelText(/自己的金鑰/))
  const toOwn = await screen.findByRole('dialog', { name: '改用自己的金鑰？' })
  expect(toOwn).toHaveTextContent('語音服務費用由你負擔。正在使用語音的學生，對話可能會中斷。')
  expect(toOwn).not.toHaveTextContent('套用')
})

it('系統提供和自己的金鑰兩種狀態，來源卡片都固定在白框上方，跟一般 AI 分頁同一套版面', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({ ...initial, configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  jest.mocked(setTeacherVoiceMode).mockResolvedValue({ ...initial, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  const { container } = render(<TeacherVoiceConnection />)
  expect(await screen.findByText('目前使用系統提供的語音。')).toBeInTheDocument()
  const panels = () => container.querySelectorAll('section.card')
  expect(panels()).toHaveLength(1)
  expect(panels()[0]).not.toContainElement(screen.getByLabelText(/系統提供/))

  await confirmOwnSelection()
  expect(await screen.findByText('•••• •••• 7K2M')).toBeInTheDocument()
  expect(panels()).toHaveLength(1)
  expect(panels()[0]).not.toContainElement(screen.getByLabelText(/系統提供/))
  expect(panels()[0].className).toBe('card voiceForm')
})

it('還沒套用就點回系統提供：表單是空的直接收起，不跳確認框', async () => {
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  expect(await screen.findByLabelText('貼上新的 API 金鑰')).toBeInTheDocument()
  fireEvent.click(screen.getByLabelText(/系統提供/))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('貼上新的 API 金鑰')).not.toBeInTheDocument()
  expect(setTeacherVoiceMode).not.toHaveBeenCalled()
})

it('還沒套用就點回系統提供：已經填了金鑰，先問要不要放棄', async () => {
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  fireEvent.change(await screen.findByLabelText('貼上新的 API 金鑰'), { target: { value: 'AIza-teacher-secret-7K2M' } })

  fireEvent.click(screen.getByLabelText(/系統提供/))
  const dialog = await screen.findByRole('dialog', { name: '放棄這次的設定？' })
  expect(dialog).toHaveTextContent('剛才填的內容不會儲存，仍使用系統提供。')
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(screen.getByLabelText('貼上新的 API 金鑰')).toHaveValue('AIza-teacher-secret-7K2M')

  fireEvent.click(screen.getByLabelText(/系統提供/))
  fireEvent.click(within(await screen.findByRole('dialog', { name: '放棄這次的設定？' })).getByRole('button', { name: '放棄' }))
  expect(screen.queryByLabelText('貼上新的 API 金鑰')).not.toBeInTheDocument()
  expect(setTeacherVoiceMode).not.toHaveBeenCalled()
})

it('測試和套用進行中，轉圈顯示在按下的那顆按鈕上', async () => {
  render(<TeacherVoiceConnection />)
  await confirmOwnSelection()
  fireEvent.change(await screen.findByLabelText('貼上新的 API 金鑰'), { target: { value: 'AIza-teacher-secret-7K2M' } })
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.change(screen.getByRole('combobox', { name: '搜尋模型名稱或供應商' }), { target: { value: 'gemini-3.8-live' } })
  fireEvent.click(await screen.findByRole('option', { name: /Gemini Live/ }))
  let passTest!: () => void
  jest.mocked(testTeacherVoiceConnection).mockReturnValue(new Promise(resolve => { passTest = () => resolve({ ok: true }) }))
  fireEvent.click(screen.getByRole('button', { name: '測試連線' }))
  const testing = screen.getByRole('button', { name: '測試中…' })
  expect(testing).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByRole('button', { name: '套用' })).toBeDisabled()
  await act(async () => { passTest() })

  jest.mocked(saveTeacherVoiceConnection).mockReturnValue(new Promise(() => {}))
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  const applying = screen.getByRole('button', { name: '套用中…' })
  expect(applying).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByRole('button', { name: '測試連線' })).toBeDisabled()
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
  fireEvent.click(screen.getByRole('button', { name: '測試連線' }))
  await waitFor(() => expect(testTeacherVoiceConnection).toHaveBeenCalledWith({ adapter: 'gemini', api_key: 'AIza-teacher-secret-7K2M', model: 'gemini-3.8-live', voice_name: 'Puck' }))
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await waitFor(() => expect(saveTeacherVoiceConnection).toHaveBeenCalled())
  expect(screen.getByText('•••• •••• 7K2M')).toBeInTheDocument()
  expect(setTeacherVoiceMode).not.toHaveBeenCalled()
})

it('選 gpt-live 會換成它的聲音並說明搶話與計費；切回舊模型時不適用的聲音改回預設', async () => {
  jest.mocked(getTeacherVoiceConnection).mockResolvedValue({
    ...initial, mode: 'own', configured: true, key_usable: true, key_last4: '7K2M', adapter: 'openai', model: 'gpt-live-1.2', voice_name: 'bailin',
    voices: { ...initial.voices, openai_live: ['marin', 'bailin'] }, default_voices: { ...initial.default_voices, openai_live: 'marin' }, updated_at: 1765800000,
  })
  jest.mocked(listTeacherVoiceModels).mockResolvedValueOnce({ models: ['gpt-live-1.2', 'gpt-realtime-2.1-mini'].map(id => ({ id, name: id, provider: 'OpenAI', free: false, effort_adjustable: false })) })
  render(<TeacherVoiceConnection />)
  const note = '這個模型反應自然，但學生停頓時可能會搶話；費用按連線時間計。'
  expect(await screen.findByText(note)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  await waitFor(() => expect(listTeacherVoiceModels).toHaveBeenCalled())
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.click(await screen.findByRole('option', { name: /gpt-realtime-2\.1-mini/ }))
  expect(screen.queryByText(note)).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '測試連線' }))
  await waitFor(() => expect(testTeacherVoiceConnection).toHaveBeenCalledWith({ adapter: 'openai', model: 'gpt-realtime-2.1-mini', voice_name: 'marin' }))
})
