import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { keepResource, resourceGeneration } from '../../contract/resourceCache'
import {
  ApiError, applyAIConnection, getAIConnection, getAIConnectionUsage, listAIConnectionModels, setAIConnectionMode, testAIConnection,
  type AIConnectionUsageView, type AIConnectionView,
} from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { AIConnectionPage } from './AIConnectionPage'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return {
    ApiError: actual.ApiError,
    getAIConnection: jest.fn(), testAIConnection: jest.fn(), applyAIConnection: jest.fn(), setAIConnectionMode: jest.fn(),
    listAIConnectionModels: jest.fn(), getAIConnectionUsage: jest.fn(),
  }
})

const get = getAIConnection as jest.Mock
const probe = testAIConnection as jest.Mock
const apply = applyAIConnection as jest.Mock
const setMode = setAIConnectionMode as jest.Mock
const models = listAIConnectionModels as jest.Mock
const usage = getAIConnectionUsage as jest.Mock

const OWN: NonNullable<AIConnectionView['own']> = {
  adapter: 'openrouter', model: 'google/gemini-2.5-flash', base_url: null, name: 'OpenRouter', key_last4: '7K2M', enabled: true, key_usable: true,
  effort: 'medium', effort_adjustable: true,
}
const SYSTEM_ON: AIConnectionView['system'] = { available: true, model: 'system-model', effort: 'medium', effort_adjustable: true }
const SYSTEM_OFF: AIConnectionView['system'] = { ...SYSTEM_ON, available: false }
const systemFresh: AIConnectionView = { mode: 'system', system: SYSTEM_ON, own: null }
const ownInUse: AIConnectionView = { mode: 'own', system: SYSTEM_ON, own: OWN }
const systemKept: AIConnectionView = { mode: 'system', system: SYSTEM_ON, own: { ...OWN, enabled: false } }
const NO_USAGE: AIConnectionUsageView = { status: 'none', adapter: null, used: null, limit: null, remaining: null, limit_reset: null }
const limited = (remaining: number, extra: Partial<AIConnectionUsageView> = {}): AIConnectionUsageView =>
  ({ status: 'ok', adapter: 'openrouter', used: 50 - remaining, limit: 50, remaining, limit_reset: null, ...extra })

beforeEach(async () => {
  await applyLocale('zh-Hant')
  for (const mock of [get, probe, apply, setMode, models, usage]) mock.mockReset()
  models.mockResolvedValue({ models: [
    { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', provider: 'google', free: false, effort_adjustable: true },
    { id: 'meta/llama:free', name: 'Llama', provider: 'meta', free: true, effort_adjustable: true },
  ] })
  usage.mockResolvedValue(NO_USAGE)
})

async function openPage(view: AIConnectionView) {
  get.mockResolvedValue(view)
  render(<AIConnectionPage />)
  await screen.findByRole('heading', { level: 1, name: 'AI 連線設定' })
}

const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}`) })
const form = () => screen.getByRole('form')
const keyField = () => screen.getByLabelText(/API 金鑰/)

async function chooseOwn() {
  fireEvent.click(radio('自己的金鑰'))
  const dialog = screen.queryByRole('dialog', { name: '改用自己的金鑰？' })
  if (dialog) await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認' })) })
}

function chooseService(label: string) {
  fireEvent.click(screen.getByLabelText('選擇服務'))
  fireEvent.click(screen.getByRole('option', { name: label }))
}

function chooseModel(id: string) {
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.change(screen.getByRole('combobox', { name: '搜尋模型名稱或供應商' }), { target: { value: id } })
  const typed = screen.queryByRole('option', { name: `使用「${id}」` })
  fireEvent.click(typed ?? document.querySelector(`[data-value="${CSS.escape(id)}"]`)!)
  // Picking leaves the menu open for the 思考強度; the field closes it.
  fireEvent.click(screen.getByLabelText('選擇模型'))
}

/** 選服務 → 貼金鑰 → 選模型 (the model list loads after the key). */
async function fillForm(key = 'sk-or-new-key') {
  chooseService('OpenRouter')
  fireEvent.change(keyField(), { target: { value: key } })
  await waitFor(() => expect(models).toHaveBeenCalled(), { timeout: 2000 })
  chooseModel('google/gemini-2.5-flash')
}

// ---- 系統提供 ----------------------------------------------------------------------------------

test('a teacher who never set a key uses the system AI, with no usage block (A01)', async () => {
  await openPage(systemFresh)
  expect(radio('系統提供')).toBeChecked()
  expect(screen.getByText('system-model')).toBeInTheDocument()
  expect(within(screen.getByRole('region', { name: '系統提供' })).getByText(/^●\s+已連線$/)).toBeInTheDocument()
  expect(screen.getByText('學生的對話已可使用 AI。你不需要設定，也不需要準備金鑰。')).toBeInTheDocument()
  expect(screen.queryByText('我的用量')).not.toBeInTheDocument()
  expect(usage).not.toHaveBeenCalled()
})

test('the explanation sits inside the system card, with no side card beside an empty column', async () => {
  await openPage(systemFresh)
  const card = screen.getByRole('region', { name: '系統提供' })
  expect(within(card).getByRole('heading', { level: 3, name: '一個設定，全部 AI 都能用' })).toBeInTheDocument()
  expect(card).toHaveTextContent('有自己的服務帳號？可切換為')
  expect(screen.queryByRole('complementary')).not.toBeInTheDocument()
})

test('with the switch off and no key, the system AI is greyed out and the form shows', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  expect(radio('系統提供')).toBeDisabled()
  expect(screen.getByText('目前沒開放，請用自己的金鑰')).toBeInTheDocument()
  expect(radio('自己的金鑰')).toBeChecked()
  expect(form()).toBeInTheDocument()
  // Nobody chose the system AI before: no warning banner.
  expect(screen.queryByText('需要注意')).not.toBeInTheDocument()
})

test('the switch turned off after choosing the system AI warns and keeps the key to switch back to', async () => {
  await openPage({ ...systemKept, system: SYSTEM_OFF })
  expect(screen.getByRole('status')).toHaveTextContent('系統提供目前沒有開放，學生的對話暫時不能使用 AI。請改用自己的金鑰。')
  expect(screen.getByText(/已保留的金鑰：OpenRouter\s+·\s+google\/gemini-2\.5-flash\s+·\s+末四碼 7K2M/)).toBeInTheDocument()
  expect(radio('系統提供')).toBeChecked()
  expect(radio('系統提供')).toBeDisabled()
  setMode.mockResolvedValue(ownInUse)
  await chooseOwn()
  expect(setMode).toHaveBeenCalledWith('own')
})

// ---- 切換 --------------------------------------------------------------------------------------

test('choosing the system AI asks first with the rewritten copy (改回系統提供)', async () => {
  await openPage(ownInUse)
  fireEvent.click(radio('系統提供'))
  const dialog = screen.getByRole('dialog', { name: '改回系統提供？' })
  expect(dialog).toHaveTextContent('你的金鑰會保留。')
  expect(dialog).toHaveTextContent('學生的對話會改用系統提供的 AI，之後可以隨時切回自己的金鑰。')
  expect(setMode).not.toHaveBeenCalled()
  setMode.mockResolvedValue(systemKept)
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認' })) })
  expect(setMode).toHaveBeenCalledWith('system')
  expect(screen.getByText(/已保留的金鑰：OpenRouter\s+·\s+google\/gemini-2\.5-flash\s+·\s+末四碼 7K2M/)).toBeInTheDocument()
  expect(screen.queryByText('我的用量')).not.toBeInTheDocument()
})

// 還沒套用就點回系統提供：後端一直是系統提供。表單是空的就直接收起；有填東西才問要不要放棄（Fizzy 12/16）。
test('going back to the system from an empty, unapplied own form just closes it', async () => {
  await openPage(systemFresh)
  await chooseOwn()
  expect(form()).toBeInTheDocument()
  fireEvent.click(radio('系統提供'))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('form')).not.toBeInTheDocument()
  expect(setMode).not.toHaveBeenCalled()
})

test('going back to the system after filling the unapplied own form asks before throwing it away', async () => {
  await openPage(systemFresh)
  await chooseOwn()
  chooseService('OpenRouter')
  fireEvent.change(keyField(), { target: { value: 'sk-or-new-key' } })

  fireEvent.click(radio('系統提供'))
  const dialog = screen.getByRole('dialog', { name: '放棄這次的設定？' })
  expect(dialog).toHaveTextContent('剛才填的內容不會儲存，仍使用系統提供。')
  fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
  expect(keyField()).toHaveValue('sk-or-new-key')

  fireEvent.click(radio('系統提供'))
  fireEvent.click(within(screen.getByRole('dialog', { name: '放棄這次的設定？' })).getByRole('button', { name: '放棄' }))
  expect(screen.queryByRole('form')).not.toBeInTheDocument()
  expect(setMode).not.toHaveBeenCalled()
})

test('while 測試 or 套用 is on its way the source cards wait, so a setup on its way cannot be thrown away', async () => {
  await openPage(systemFresh)
  await chooseOwn()
  await fillForm()
  let finish!: () => void
  apply.mockReturnValue(new Promise(resolve => { finish = () => resolve(ownInUse) }))
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  expect(radio('系統提供')).toBeDisabled()
  expect(radio('自己的金鑰')).toBeDisabled()
  fireEvent.click(radio('系統提供'))
  expect(screen.queryByRole('dialog', { name: '放棄這次的設定？' })).not.toBeInTheDocument()
  await act(async () => { finish() })
  expect(radio('系統提供')).toBeEnabled()
})

test('cancelling keeps the own key in use', async () => {
  await openPage(ownInUse)
  fireEvent.click(radio('系統提供'))
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '取消' }))
  expect(setMode).not.toHaveBeenCalled()
  expect(radio('自己的金鑰')).toBeChecked()
})

test('switching back to a kept key needs no form', async () => {
  await openPage(systemKept)
  setMode.mockResolvedValue(ownInUse)
  await chooseOwn()
  expect(setMode).toHaveBeenCalledWith('own')
  expect(screen.getByText(/已連線，套用到全部 AI/)).toBeInTheDocument()
  expect(screen.queryByRole('form')).not.toBeInTheDocument()
})

test('without a kept key, 自己的金鑰 only shows the form; still the system AI until applied', async () => {
  await openPage(systemFresh)
  await chooseOwn()
  expect(setMode).not.toHaveBeenCalled()
  expect(form()).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(radio('系統提供')).toBeChecked()
})

test('a refused switch says why', async () => {
  await openPage(systemKept)
  setMode.mockRejectedValue(new ApiError(409, 'AI_CONNECTION_NO_KEPT_KEY'))
  await chooseOwn()
  expect(screen.getByRole('alert')).toHaveTextContent('沒有可以使用的已保留金鑰，請重新設定連線。')
})

// ---- 已連線 ------------------------------------------------------------------------------------

test('the own key in use shows the connected card (A08)', async () => {
  await openPage(ownInUse)
  expect(radio('自己的金鑰')).toBeChecked()
  expect(screen.getByText('OpenRouter')).toBeInTheDocument()
  expect(screen.getByText('•••• •••• 7K2M')).toBeInTheDocument()
  expect(screen.getByText('已加密保存')).toBeInTheDocument()
  expect(screen.getByText(/已連線，套用到全部 AI/)).toBeInTheDocument()
  expect(usage).toHaveBeenCalledTimes(1)
})

test('a key that no longer works says so', async () => {
  await openPage({ ...ownInUse, own: { ...OWN, key_usable: false } })
  expect(screen.getByText(/金鑰已失效，請更換金鑰/)).toBeInTheDocument()
})

// ---- 設定表單 ----------------------------------------------------------------------------------

test('the form goes service → key → model, with no model picked for the teacher', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  expect(screen.getByLabelText('選擇模型')).toBeDisabled()
  expect(keyField()).toBeDisabled()
  expect(screen.getByText('API 金鑰要到服務網站申請，選擇服務後這裡會出現連結。')).toBeInTheDocument()
  chooseService('OpenRouter')
  expect(screen.queryByText('API 金鑰要到服務網站申請，選擇服務後這裡會出現連結。')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: '取得金鑰 ↗' })).toHaveAttribute('href', 'https://openrouter.ai/settings/keys')
  expect(screen.getByLabelText('選擇模型')).toBeDisabled()
  fireEvent.change(keyField(), { target: { value: 'sk-or-new-key' } })
  await waitFor(() => expect(screen.getByLabelText('選擇模型')).toBeEnabled(), { timeout: 2000 })
  expect(screen.getByLabelText('選擇模型')).toHaveTextContent('請選擇模型')
  expect(screen.getByRole('button', { name: '套用' })).toBeDisabled()
  chooseModel('google/gemini-2.5-flash')
  expect(screen.getByRole('button', { name: '套用' })).toBeEnabled()
})

test('a free model is marked as likely rate-limited', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  await fillForm()
  fireEvent.click(screen.getByLabelText('選擇模型'))
  expect(screen.getByText('免費・可能限流')).toBeInTheDocument()
})

test('testing turns the circle on the 測試 button itself, then 連線成功; 套用 stays where it is', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  await fillForm()
  let finish!: () => void
  probe.mockReturnValue(new Promise(resolve => { finish = () => resolve({ ok: true }) }))
  fireEvent.click(screen.getByRole('button', { name: '測試' }))
  const testing = screen.getByRole('button', { name: '測試中…' })
  expect(testing).toBeDisabled()
  expect(testing).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByRole('button', { name: '套用' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: '正在連線⋯' })).not.toBeInTheDocument()
  expect(screen.getByText('請稍候，這通常只需幾秒。')).toBeInTheDocument()
  expect(screen.getByText('測試中，尚未變更目前連線')).toBeInTheDocument()
  await act(async () => { finish() })
  expect(screen.getByRole('status')).toHaveTextContent('連線成功')
  expect(probe).toHaveBeenCalledWith({ adapter: 'openrouter', model: 'google/gemini-2.5-flash', effort: 'medium', api_key: 'sk-or-new-key' })
})

test('editing while a test is on its way ends 測試中 and drops the old result', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  await fillForm()
  let finish!: () => void
  probe.mockReturnValue(new Promise(resolve => { finish = () => resolve({ ok: true }) }))
  fireEvent.click(screen.getByRole('button', { name: '測試' }))
  expect(screen.getByRole('button', { name: '測試中…' })).toBeDisabled()
  fireEvent.change(keyField(), { target: { value: 'sk-or-other-key' } })
  expect(screen.queryByRole('button', { name: '測試中…' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '測試' })).toBeEnabled()
  await act(async () => { finish() })
  expect(screen.queryByText('連線成功')).not.toBeInTheDocument()
})

test('a pasted key the service turns away is said on the key field, without opening the model menu', async () => {
  models.mockRejectedValue(new ApiError(424, 'AI_CONNECTION_KEY_INVALID'))
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  chooseService('Anthropic')
  fireEvent.change(keyField(), { target: { value: 'sk-ant-wrong' } })
  expect(await screen.findByText('金鑰無效，請重新貼上後再試一次。', undefined, { timeout: 2000 })).toBeInTheDocument()
  expect(keyField()).toHaveAttribute('aria-invalid', 'true')
  expect(keyField()).toHaveAccessibleDescription('金鑰無效，請重新貼上後再試一次。')

  // Another key is given a fresh chance.
  models.mockResolvedValue({ models: [] })
  fireEvent.change(keyField(), { target: { value: 'sk-ant-right' } })
  expect(screen.queryByText('金鑰無效，請重新貼上後再試一次。')).toBeNull()
  await waitFor(() => expect(models).toHaveBeenCalledTimes(2), { timeout: 2000 })
  expect(keyField()).not.toHaveAttribute('aria-invalid')
})

test('a model list that fails for another reason does not blame the key', async () => {
  models.mockRejectedValue(new ApiError(504, 'AI_CONNECTION_TIMEOUT'))
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  chooseService('Anthropic')
  fireEvent.change(keyField(), { target: { value: 'sk-ant-some' } })
  await waitFor(() => expect(models).toHaveBeenCalled(), { timeout: 2000 })
  await act(async () => {})
  expect(keyField()).not.toHaveAttribute('aria-invalid')
})

test('an invalid key marks only the key field, no banner (A11)', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  await fillForm()
  probe.mockRejectedValue(new ApiError(424, 'AI_CONNECTION_KEY_INVALID'))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '測試' })) })
  expect(keyField()).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByText('金鑰無效，請重新貼上後再試一次。')).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: '確認金鑰來源' })).toBeInTheDocument()
})

test.each([
  ['AI_CONNECTION_QUOTA', 'OpenRouter 額度已用完。請先到服務後台補充額度，再重新測試。現階段未儲存，也未切換連線。', '補充額度後再試'],
  ['AI_CONNECTION_UNREACHABLE', '暫時連不上 OpenRouter。請稍後重試，或檢查網路連線。現階段未儲存，也未切換連線。', '可以先繼續教學'],
  ['AI_CONNECTION_TIMEOUT', 'OpenRouter 太久沒有回應。請稍後重試，或檢查網路連線。現階段未儲存，也未切換連線。', '可以先繼續教學'],
])('a failed apply (%s) leaves the system AI in use and says so (A10, A12)', async (code, message, card) => {
  await openPage(systemFresh)
  await chooseOwn()
  await fillForm()
  apply.mockRejectedValue(new ApiError(424, code))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '套用' })) })
  expect(screen.getByRole('alert')).toHaveTextContent(message)
  expect(screen.getByText('尚未切換服務，目前仍使用系統提供。')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: card })).toBeInTheDocument()
  expect(screen.getByRole('form', { name: '檢查連線設定' })).toBeInTheDocument()
  expect(screen.getByText('目前尚未儲存這把金鑰。')).toBeInTheDocument()
  // 改了欄位才能再套用（A10–A12 的套用是灰的）
  expect(screen.getByRole('button', { name: '套用' })).toBeDisabled()
})

test('the first setup applies without asking', async () => {
  await openPage(systemFresh)
  await chooseOwn()
  await fillForm()
  apply.mockResolvedValue(ownInUse)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '套用' })) })
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(apply).toHaveBeenCalledWith({ adapter: 'openrouter', model: 'google/gemini-2.5-flash', effort: 'medium', api_key: 'sk-or-new-key' })
  expect(screen.getByText(/已連線，套用到全部 AI/)).toBeInTheDocument()
})

test('while 套用 is on its way the fields take no edits', async () => {
  await openPage(systemFresh)
  await chooseOwn()
  await fillForm()
  let finish!: () => void
  apply.mockReturnValue(new Promise(resolve => { finish = () => resolve(ownInUse) }))
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  fireEvent.change(keyField(), { target: { value: 'sk-or-other-key' } })
  expect(keyField()).toHaveValue('sk-or-new-key')
  const applying = screen.getByRole('button', { name: '套用中…' })
  expect(applying).toBeDisabled()
  expect(applying).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByRole('button', { name: '測試' })).toBeDisabled()
  await act(async () => { finish() })
  expect(screen.getByText(/已連線，套用到全部 AI/)).toBeInTheDocument()
})

test('replacing the key in use asks first (B01)', async () => {
  await openPage(ownInUse)
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  expect(screen.getByText(/目前模型設定：OpenRouter\s+·\s+google\/gemini-2\.5-flash\s+·\s+金鑰末四碼 7K2M/)).toBeInTheDocument()
  await fillForm()
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  const dialog = screen.getByRole('dialog', { name: '確認更換金鑰或模型？' })
  expect(dialog).toHaveTextContent('新設定驗證成功後才會套用。')
  expect(dialog).toHaveTextContent('若更換失敗，系統會維持原有的模型設定，你仍可繼續使用目前的連線。')
  expect(apply).not.toHaveBeenCalled()
  apply.mockResolvedValue(ownInUse)
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '確認' })) })
  expect(apply).toHaveBeenCalled()
})

// 更換時帶入目前的服務、模型（比照後台系統 AI）；金鑰不回傳，欄位留空、提示文字顯示末四碼（Fizzy 12/06）。
const KEEP_HINT = '留空就沿用目前的金鑰。只換模型不用重貼。'

test('changing the key or model starts from what is saved, the key left blank', async () => {
  await openPage(ownInUse)
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  expect(screen.getByLabelText('選擇服務')).toHaveTextContent('OpenRouter')
  expect(screen.getByLabelText('選擇模型')).toHaveTextContent('google/gemini-2.5-flash')
  expect(keyField()).toHaveValue('')
  expect(keyField()).toHaveAttribute('placeholder', '•••• •••• 7K2M')
  expect(screen.getByText(KEEP_HINT)).toBeInTheDocument()
  await waitFor(() => expect(models).toHaveBeenCalledWith({ adapter: 'openrouter' }))
  expect(screen.getByLabelText('選擇模型')).toBeEnabled()
})

test('the key field is a masked text field where the browser can mask text, so Chrome does not offer a password', async () => {
  const realCSS = window.CSS
  window.CSS = { ...realCSS, supports: (property: string) => property === '-webkit-text-security' } as typeof CSS
  try {
    await openPage(ownInUse)
    fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
    expect(keyField()).toHaveAttribute('type', 'text')
    expect(keyField()).toHaveAttribute('autocomplete', 'off')
    expect(keyField()).toHaveAttribute('data-masked', 'true')
  } finally {
    window.CSS = realCSS
  }
})

test('changing only the model applies without sending a key', async () => {
  await openPage(ownInUse)
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  await waitFor(() => expect(screen.getByLabelText('選擇模型')).toBeEnabled())
  chooseModel('meta/llama:free')
  apply.mockResolvedValue(ownInUse)
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '確認' })) })
  expect(apply).toHaveBeenCalledWith({ adapter: 'openrouter', model: 'meta/llama:free', effort: 'medium' })
})

test('another service clears the model and asks for a key again', async () => {
  await openPage(ownInUse)
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  chooseService('OpenAI')
  expect(screen.getByLabelText('選擇模型')).not.toHaveTextContent('google/gemini-2.5-flash')
  expect(screen.getByLabelText('選擇模型')).toBeDisabled()
  expect(keyField()).toHaveAttribute('placeholder', '貼上 OpenAI 的 API 金鑰')
  expect(screen.queryByText(KEEP_HINT)).not.toBeInTheDocument()
})

test('a broken key brings back the service and model but must be pasted again', async () => {
  await openPage({ ...ownInUse, own: { ...OWN, key_usable: false } })
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  expect(screen.getByLabelText('選擇服務')).toHaveTextContent('OpenRouter')
  expect(screen.getByLabelText('選擇模型')).toHaveTextContent('google/gemini-2.5-flash')
  expect(keyField()).toHaveAttribute('placeholder', '貼上 OpenRouter 的 API 金鑰')
  expect(screen.queryByText(KEEP_HINT)).not.toBeInTheDocument()
})

test('a compatible service brings back its address too', async () => {
  await openPage({ ...ownInUse, own: { ...OWN, adapter: 'openai-compatible', name: '學校 LLM', base_url: 'https://llm.example.edu/v1' } })
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  expect(screen.getByLabelText('服務網址')).toHaveValue('https://llm.example.edu/v1')
  expect(keyField()).toHaveAttribute('placeholder', '•••• •••• 7K2M')
})

test('there are no advanced settings: no name field, no 進階設定 link or button', async () => {
  await openPage(ownInUse)
  expect(screen.queryByRole('button', { name: /進階設定/ })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  chooseService('OpenRouter')
  expect(screen.queryByRole('button', { name: /進階設定/ })).not.toBeInTheDocument()
  expect(screen.queryByLabelText('連線名稱')).not.toBeInTheDocument()
  expect(screen.queryByLabelText('服務網址')).not.toBeInTheDocument()
})

test('a compatible service shows its URL field right under the service', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  chooseService('自訂相容服務')
  expect(screen.getByLabelText('服務網址')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: /取得/ })).not.toBeInTheDocument()
})

test('another service or address drops a pasted key that was not saved', async () => {
  await openPage({ mode: 'system', system: SYSTEM_OFF, own: null })
  chooseService('OpenRouter')
  fireEvent.change(keyField(), { target: { value: 'sk-or-new-key' } })
  chooseService('OpenAI')
  expect(keyField()).toHaveValue('')
  chooseService('自訂相容服務')
  fireEvent.change(screen.getByLabelText('服務網址'), { target: { value: 'https://llm.example.edu/v1' } })
  fireEvent.change(keyField(), { target: { value: 'sk-school-key' } })
  fireEvent.change(screen.getByLabelText('服務網址'), { target: { value: 'https://other.example.com/v1' } })
  expect(keyField()).toHaveValue('')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 700)) })
  for (const [request] of models.mock.calls) expect(request).not.toHaveProperty('api_key')
})

// ---- 我的用量 ----------------------------------------------------------------------------------

async function openUsage(found: AIConnectionUsageView, own = OWN) {
  usage.mockResolvedValue(found)
  await openPage({ ...ownInUse, own })
  return screen.findByRole('region', { name: '我的用量' })
}

test('a key with a limit shows used, limit and remaining (A08)', async () => {
  const panel = await openUsage(limited(37.6, { used: 12.4, limit_reset: 'monthly' }))
  expect(panel).toHaveTextContent('OpenRouter 帳號 · 美元 USD · 不分課程或學生')
  expect(panel).toHaveTextContent('$12.40')
  expect(panel).toHaveTextContent('$50.00')
  expect(panel).toHaveTextContent('$37.60')
  expect(panel).toHaveTextContent('每月重置')
  expect(panel).toHaveTextContent('已使用 24.8% · 依 OpenRouter 金鑰上限計算')
  expect(screen.queryByText('需要注意')).not.toBeInTheDocument()
})

test('a key without a limit shows only what it used (C01)', async () => {
  const panel = await openUsage({ ...NO_USAGE, status: 'ok', adapter: 'openrouter', used: 3.5 })
  expect(panel).toHaveTextContent('$3.50')
  expect(panel).toHaveTextContent('這把金鑰未設定上限，僅顯示已用金額。')
  expect(within(panel).queryByRole('progressbar')).not.toBeInTheDocument()
})

test('less than 10% left warns at the top (C02)', async () => {
  await openUsage(limited(4))
  expect(screen.getByRole('status')).toHaveTextContent('剩餘額度不到 10%：剩下 $4.00（8.0%）。請前往 OpenRouter 補充額度，避免學生對話中斷。')
})

test('nothing left shows $0.00, a full bar and the top-up link', async () => {
  const panel = await openUsage(limited(-0.37))
  expect(panel).toHaveTextContent('$0.00')
  expect(within(panel).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100')
  const alert = screen.getByRole('alert')
  expect(alert).toHaveTextContent('這個服務帳號目前無可用額度。')
  expect(within(alert).getByRole('link', { name: '前往 OpenRouter 補充額度 ↗' })).toHaveAttribute('href', 'https://openrouter.ai/settings/credits')
})

test('another service cannot report a balance (C03)', async () => {
  const panel = await openUsage({ ...NO_USAGE, status: 'unsupported', adapter: 'openai' }, { ...OWN, adapter: 'openai', name: 'OpenAI' })
  expect(panel).toHaveTextContent('這個服務查不到餘額')
  expect(panel).toHaveTextContent('無法在此取得總花費與剩餘額度，請到服務後台查看。')
  expect(within(panel).getByRole('link', { name: '前往 OpenAI 後台查看 ↗' })).toHaveAttribute('href', 'https://platform.openai.com/usage')
})

test('a failed query offers to ask again (C04)', async () => {
  const panel = await openUsage({ ...NO_USAGE, status: 'failed', adapter: 'openrouter' })
  expect(panel).toHaveTextContent('暫時無法取得用量')
  expect(panel).toHaveTextContent('查詢逾時，不代表額度用完。你的 AI 連線設定沒有變更。')
  usage.mockResolvedValue(limited(40))
  await act(async () => { fireEvent.click(within(panel).getByRole('button', { name: '重新查詢' })) })
  expect(usage).toHaveBeenCalledTimes(2)
  expect(await screen.findByText('$40.00')).toBeInTheDocument()
})

test.each([
  ['with a limit', limited(37.6), OWN],
  ['without a limit', { ...NO_USAGE, status: 'ok', adapter: 'openrouter', used: 3.5 } as AIConnectionUsageView, OWN],
  ['unsupported', { ...NO_USAGE, status: 'unsupported', adapter: 'openai' } as AIConnectionUsageView, { ...OWN, adapter: 'openai', name: 'OpenAI' }],
  ['failed', { ...NO_USAGE, status: 'failed', adapter: 'openrouter' } as AIConnectionUsageView, OWN],
])('the console link sits on the title row, top right, %s', async (_, found, own) => {
  const panel = await openUsage(found, own)
  const titleRow = within(panel).getByRole('heading', { level: 2, name: '我的用量' }).parentElement!
  expect(within(titleRow).getByRole('link', { name: /後台查看 ↗$/ })).toBeInTheDocument()
  expect(within(panel).getAllByRole('link', { name: /後台查看 ↗$/ })).toHaveLength(1)
})

test('the page speaks the teacher\'s language', async () => {
  await applyLocale('en')
  await openPageEn()
  expect(screen.getByRole('radio', { name: /System-provided/ })).toBeChecked()
})

async function openPageEn() {
  get.mockResolvedValue(systemFresh)
  render(<AIConnectionPage />)
  await screen.findByRole('heading', { level: 1, name: 'AI connections' })
}

test('only the 思考強度 changes: it applies without a key, and the card shows the level', async () => {
  await openPage(ownInUse)
  expect(screen.getByText('思考強度：中')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '更換金鑰或模型' }))
  fireEvent.click(screen.getByLabelText('選擇模型'))
  fireEvent.click(screen.getByRole('radio', { name: '低' }))
  expect(screen.getByLabelText('選擇模型', { selector: 'button' })).toHaveTextContent('思考強度：低')
  apply.mockResolvedValue({ ...ownInUse, own: { ...OWN, effort: 'low' } })
  fireEvent.click(screen.getByRole('button', { name: '套用' }))
  await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '確認' })) })
  expect(apply).toHaveBeenCalledWith({ adapter: 'openrouter', model: 'google/gemini-2.5-flash', effort: 'low' })
  expect(screen.getByText('思考強度：低')).toBeInTheDocument()
})

test('系統提供 shows its 思考強度 read-only, and none for a model without one', async () => {
  await openPage({ ...systemFresh, system: { ...SYSTEM_ON, effort: 'high' } })
  expect(screen.getByText('思考強度：高')).toBeInTheDocument()
  expect(screen.queryByRole('radio', { name: '高' })).not.toBeInTheDocument()
})

test('kept content with a failed read says so, keeps the form shut, and can try again', async () => {
  keepResource('/ai-settings/connection', ownInUse, resourceGeneration())
  get.mockRejectedValueOnce(new ApiError(0, 'Network Error')).mockResolvedValue(ownInUse)
  render(<AIConnectionPage />)
  expect(await screen.findByRole('alert')).toHaveTextContent('讀不到最新內容')
  expect(screen.getByRole('button', { name: /更換/ })).toBeDisabled()
  expect(screen.queryByRole('form')).not.toBeInTheDocument()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重試' })) })
  expect(screen.queryByText(/讀不到最新內容/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /更換/ })).toBeEnabled()
})
