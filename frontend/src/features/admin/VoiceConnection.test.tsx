import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import {
  ApiError, getSystemAI, getVoiceAI, listSystemAIModels, listToggles, listVoiceAIModels, saveVoiceAI, testVoiceAI,
  type SystemAIView, type VoiceAIView,
} from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { useAuth } from '../auth/AuthContext'
import { AdminGate } from './AdminGate'
import { AdminPage } from './AdminPage'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return {
    ApiError: actual.ApiError,
    getSystemAI: jest.fn(), testSystemAI: jest.fn(), saveSystemAI: jest.fn(), listSystemAIModels: jest.fn(),
    getVoiceAI: jest.fn(), testVoiceAI: jest.fn(), saveVoiceAI: jest.fn(), listVoiceAIModels: jest.fn(),
    listToggles: jest.fn(), updateToggle: jest.fn(), listAdmins: jest.fn(), addAdmin: jest.fn(), removeAdmin: jest.fn(),
    listFeedback: jest.fn(), feedbackScreenshot: jest.fn(),
  }
})
jest.mock('../auth/AuthContext', () => ({ useAuth: jest.fn() }))

const getVoice = getVoiceAI as jest.Mock
const probe = testVoiceAI as jest.Mock
const save = saveVoiceAI as jest.Mock
const models = listVoiceAIModels as jest.Mock
const me = { id: 'a-1', username: 'wang', kind: 'registered', verified: true, is_admin: true, account_role: 'teacher' }

const system: SystemAIView = {
  configured: true, adapter: 'openrouter', model: 'anthropic/claude-haiku-5.5', base_url: null, effort: 'medium', effort_adjustable: true, key_last4: '7K2M',
  updated_at: 1_763_533_920, updated_by: { kind: 'admin', name: 'Fizzy' }, fallback_enabled: false,
}
const lists = {
  voices: { gemini: ['Zephyr', 'Puck', 'Kore'], openai: ['alloy', 'marin', 'cedar'] },
  default_voices: { gemini: 'Puck', openai: 'marin' },
}
const savedVoice: VoiceAIView = {
  configured: true, adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck', key_last4: 'Q9ZZ',
  updated_at: 1_763_533_920, updated_by: { kind: 'admin', name: 'Fizzy' }, voice_mode_enabled: false, ...lists,
}
const noVoice: VoiceAIView = {
  configured: false, adapter: null, model: null, voice_name: null, key_last4: null, updated_at: null, updated_by: null,
  voice_mode_enabled: false, ...lists,
}

function renderPage() {
  return render(<MemoryRouter initialEntries={['/admin/system-ai']}>
    <Routes>
      <Route element={<AdminGate />}>
        <Route path="/admin" element={<AdminPage tab="toggles" />} />
        <Route path="/admin/system-ai" element={<AdminPage tab="systemAI" />} />
      </Route>
    </Routes>
  </MemoryRouter>)
}

beforeEach(async () => {
  await applyLocale('zh-Hant')
  for (const mock of [getVoice, probe, save, models, getSystemAI as jest.Mock, listSystemAIModels as jest.Mock]) mock.mockReset()
  ;(useAuth as jest.Mock).mockReturnValue({ status: 'ready', account: me, refresh: jest.fn() })
  ;(listToggles as jest.Mock).mockResolvedValue([])
  ;(getSystemAI as jest.Mock).mockResolvedValue(system)
  ;(listSystemAIModels as jest.Mock).mockResolvedValue({ models: [] })
  getVoice.mockResolvedValue(savedVoice)
  models.mockResolvedValue({ models: [{ id: 'gemini-3.8-live', name: 'Gemini 3.8 Live', provider: null, free: false }] })
})

async function voiceCard() {
  renderPage()
  return screen.findByRole('region', { name: '語音連線' })
}

async function openVoiceForm() {
  const card = await voiceCard()
  fireEvent.click(within(card).getByRole('button', { name: '更換語音連線' }))
  return screen.getByRole('form', { name: '更換語音連線' })
}

test('shows the saved voice connection with service, model, voice and last four', async () => {
  const card = await voiceCard()
  expect(within(card).getByText('學生用說的對話時用這把。只能有一組，換掉就直接取代。')).toBeInTheDocument()
  expect(within(card).getByText('Google Gemini Live')).toBeInTheDocument()
  expect(within(card).getByText('gemini-3.8-live')).toBeInTheDocument()
  expect(within(card).getByText('Puck')).toBeInTheDocument()
  expect(within(card).getByText('•••• •••• Q9ZZ')).toBeInTheDocument()
  expect(within(card).getByText(/^最後由 Fizzy 在 .+ 更新$/)).toBeInTheDocument()
})

test('not set up shows the warning and a 設定 button that opens an empty form', async () => {
  getVoice.mockResolvedValue(noVoice)
  const card = await voiceCard()
  expect(within(card).getByText('還沒設定語音連線。學生看不到語音入口；功能開關「語音模式」也打不開。')).toBeInTheDocument()
  expect(screen.queryByRole('form', { name: '設定語音連線' })).not.toBeInTheDocument()
  fireEvent.click(within(card).getByRole('button', { name: '設定' }))
  const form = screen.getByRole('form', { name: '設定語音連線' })
  expect(within(form).getByLabelText('API 金鑰')).toHaveValue('')
  expect(within(form).getByRole('button', { name: '取消' })).toBeInTheDocument()
})

test('switching service clears model and voice and hides the keep-key hint', async () => {
  const form = await openVoiceForm()
  expect(within(form).getByText('留空就沿用目前的金鑰（•••• Q9ZZ）。只換模型不用重貼。')).toBeInTheDocument()
  fireEvent.click(within(form).getByLabelText('服務'))
  fireEvent.click(screen.getByRole('option', { name: 'OpenAI' }))
  expect(within(form).queryByText(/留空就沿用目前的金鑰/)).not.toBeInTheDocument()
  expect(within(form).getByLabelText('聲音')).toHaveTextContent('marin')
  expect(within(form).getByLabelText('模型')).not.toHaveTextContent('gemini-3.8-live')
})

test('saving is only possible after a successful test, and editing a field asks for a new test', async () => {
  probe.mockResolvedValue({ ok: true })
  save.mockResolvedValue({ ...savedVoice, voice_name: 'Kore' })
  const form = await openVoiceForm()
  const saveButton = within(form).getByRole('button', { name: '儲存' })
  expect(saveButton).toBeDisabled()
  fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
  await waitFor(() => expect(saveButton).toBeEnabled())
  expect(probe).toHaveBeenCalledWith({ adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Puck' })
  fireEvent.click(within(form).getByLabelText('聲音'))
  fireEvent.click(screen.getByRole('option', { name: /^Kore/ }))
  expect(saveButton).toBeDisabled()
  fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
  await waitFor(() => expect(saveButton).toBeEnabled())
  fireEvent.click(saveButton)
  await waitFor(() => expect(save).toHaveBeenCalledWith({ adapter: 'gemini', model: 'gemini-3.8-live', voice_name: 'Kore' }))
  const card = await screen.findByRole('region', { name: '語音連線' })
  expect(within(card).getByText('Kore')).toBeInTheDocument()
})

test.each([
  ['VOICE_AI_KEY_INVALID', 'API 金鑰', '金鑰無效：Google Gemini Live 不接受這把金鑰，請確認有沒有貼完整。'],
  ['VOICE_AI_MODEL_NOT_FOUND', '模型', 'Google Gemini Live 找不到這個模型，或它不支援即時語音，請換一個模型。'],
  ['VOICE_AI_VOICE_NOT_FOUND', '聲音', '這個模型不支援這個聲音，請換一個聲音。'],
])('%s lands on the %s field', async (code, field, text) => {
  probe.mockRejectedValue(new ApiError(424, code))
  const form = await openVoiceForm()
  fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
  expect(await within(form).findByText(text)).toBeInTheDocument()
  const control = within(form).getByLabelText(field)
  expect(control).toHaveAttribute('aria-invalid', 'true')
})

test('a timeout is said above the buttons', async () => {
  probe.mockRejectedValue(new ApiError(424, 'VOICE_AI_TIMEOUT'))
  const form = await openVoiceForm()
  fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
  expect(await within(form).findByRole('alert')).toHaveTextContent('Google Gemini Live 太久沒有回應，請再試一次。')
})

test('voice options follow the chosen service and show the translated trait', async () => {
  const form = await openVoiceForm()
  fireEvent.click(within(form).getByLabelText('聲音'))
  expect(screen.getByRole('option', { name: 'Puck · 輕快' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: /marin/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('option', { name: 'Puck · 輕快' }))
  fireEvent.click(within(form).getByLabelText('服務'))
  fireEvent.click(screen.getByRole('option', { name: 'OpenAI' }))
  fireEvent.click(within(form).getByLabelText('聲音'))
  expect(screen.getByRole('option', { name: 'marin' })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: /Puck/ })).not.toBeInTheDocument()
})

test('a key typed for one service is cleared when the service changes, so it never reaches the other', async () => {
  jest.useFakeTimers()
  try {
    const form = await openVoiceForm()
    fireEvent.change(within(form).getByLabelText('API 金鑰'), { target: { value: 'AIza-typed-gemini-key' } })
    fireEvent.click(within(form).getByLabelText('服務'))
    fireEvent.click(screen.getByRole('option', { name: 'OpenAI' }))
    expect(within(form).getByLabelText('API 金鑰')).toHaveValue('')
    jest.advanceTimersByTime(2000)
    for (const [body] of models.mock.calls as [{ adapter: string; api_key?: string }][]) {
      expect(body.adapter === 'openai' && body.api_key === 'AIza-typed-gemini-key').toBe(false)
    }
    fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
    expect(probe).not.toHaveBeenCalledWith(expect.objectContaining({ adapter: 'openai', api_key: 'AIza-typed-gemini-key' }))
  } finally {
    jest.useRealTimers()
  }
})

test('while the test runs, the circle turns on the 測試連線 button itself', async () => {
  probe.mockReturnValue(new Promise(() => {}))
  const form = await openVoiceForm()
  fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
  const testing = within(form).getByRole('button', { name: '測試中…' })
  expect(testing).toBeDisabled()
  expect(testing).toHaveAttribute('aria-busy', 'true')
})

test('gpt-live has its own voices and a note, and switching back resets a voice the old model lacks', async () => {
  const live = {
    ...savedVoice, adapter: 'openai', model: 'gpt-live-1.2', voice_name: 'bailin',
    voices: { ...lists.voices, openai_live: ['marin', 'bailin'] },
  }
  getVoice.mockResolvedValue(live)
  models.mockResolvedValue({ models: ['gpt-live-1.2', 'gpt-realtime-2.1-mini'].map(id => ({ id, name: id, provider: null, free: false })) })
  probe.mockResolvedValue({ ok: true })
  const form = await openVoiceForm()
  const note = '這個模型反應自然，但學生停頓時可能會搶話；費用按連線時間計。'
  expect(within(form).getByText(note)).toBeInTheDocument()
  expect(within(form).getByLabelText('聲音')).toHaveTextContent('bailin')
  fireEvent.click(within(form).getByLabelText('模型'))
  fireEvent.click(await screen.findByRole('option', { name: /gpt-realtime-2\.1-mini/ }))
  expect(within(form).getByLabelText('聲音')).toHaveTextContent('marin')
  expect(within(form).queryByText(note)).not.toBeInTheDocument()
  fireEvent.click(within(form).getByRole('button', { name: '測試連線' }))
  await waitFor(() => expect(probe).toHaveBeenCalledWith({ adapter: 'openai', model: 'gpt-realtime-2.1-mini', voice_name: 'marin' }))
})
