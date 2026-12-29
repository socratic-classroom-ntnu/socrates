import axios, { type GenericAbortSignal } from 'axios'
import type { components, paths } from './classroomTypes'
import { errorText } from './errorText'
import { announceSessionChange, isSessionSwitched, markSessionSwitched, reportSessionLost } from './sessionEvents'
import { clearForNewAccount, clearResourceCache } from './resourceCache'

// The adapter retains the established fetch(url, init) boundary used by resident tests.
function fetchAdapter(credentials: RequestCredentials) {
  return async config => {
    const headers: Record<string, string> = {}
    for (const [key, value] of Object.entries(
      axios.AxiosHeaders.from(config.headers).toJSON(),
    )) {
      if (value !== undefined && value !== null) {
        headers[key] = String(value)
      }
    }
    const init: RequestInit = {
      method: (config.method || 'get').toUpperCase(),
      headers,
      credentials,
    }
    if (config.data !== undefined && config.data !== null) init.body = config.data
    if (config.signal) init.signal = config.signal

    const response = await fetch(axios.getUri(config), init)
    const contentType = response.headers?.get?.('content-type') || ''
    // 成功而且沒有 body（DELETE 的 204）：回傳 null，不當成格式錯誤
    if (response.ok && (response.status === 204 || response.headers?.get?.('content-length') === '0')) {
      return { data: null, status: response.status, statusText: response.statusText || '', headers: { 'content-type': contentType }, config, request: null }
    }
    let data = null
    if (config.responseType === 'text' && typeof response.text === 'function') {
      data = await response.text()
    } else if (response.ok && config.responseType === 'arraybuffer' && typeof response.arrayBuffer === 'function') {
      data = await response.arrayBuffer()
    } else if (contentType.includes('application/json')) {
      data = await response.json()
    } else {
      const preview = typeof response.text === 'function' ? await response.text() : ''
      data = {
        detail:
          response.status >= 500
            ? `服務正在恢復（HTTP ${response.status}），請稍後重試。`
            : `服務回應格式需要更新（HTTP ${response.status}）。`,
        content_type: contentType,
        preview: preview.slice(0, 120),
      }
    }

    const result = {
      data,
      status: response.status,
      statusText: response.statusText || '',
      headers: { 'content-type': contentType },
      config,
      request: null,
    }
    if (!response.ok) {
      throw new axios.AxiosError(
        'Request failed with status code ' + response.status,
        response.status >= 500
          ? axios.AxiosError.ERR_BAD_RESPONSE
          : axios.AxiosError.ERR_BAD_REQUEST,
        config,
        null,
        result,
      )
    }
    if (
      config.responseType !== 'text' &&
      config.responseType !== 'arraybuffer' &&
      !contentType.includes('application/json')
    ) {
      throw new axios.AxiosError(
        'API route returned a non-JSON response',
        axios.AxiosError.ERR_BAD_RESPONSE,
        config,
        null,
        result,
      )
    }
    return result
  }
}

let csrf = ''
// 這個 token 屬於哪個帳號：CSRF 重抓後用來確認還是同一個人（空字串＝不知道／未登入）
let csrfAccount = ''

export function setCSRF(value: string | null | undefined, accountId?: string | null) {
  const before = csrfAccount
  csrf = value || ''
  csrfAccount = (value && accountId) || ''
  if (csrfAccount !== before) clearForNewAccount()
}

declare module 'axios' {
  interface AxiosRequestConfig {
    /** 送出時 token 所屬的帳號；CSRF 重抓後比對用。 */
    csrfAccount?: string
    /** 已經因為 CSRF 重抓重送過一次，不再重試。 */
    csrfRetried?: boolean
    /** 預抓：失敗不記錄、不登出（頁面打開時會自己再讀一次）。 */
    background?: boolean
    /** 這個寫入不清記憶體快取：呼叫端自己丟掉受影響的那幾頁（resourceCache.dropResources）。 */
    keepsCache?: boolean
  }
}

export class ApiError extends Error {
  status: number
  detail: unknown

  constructor(status: number, detail: unknown) {
    super(errorText(detail, status))
    this.name = 'ApiError'
    this.status = status
    this.detail = detail
  }
}

export type SessionChangeReason = 'switched' | 'signed_out' | 'refresh_failed'

/**
 * 寫入請求被拒（SESSION_CSRF_REQUIRED），重抓登入狀態後也沒辦法安全地重送：帳號換人了、已經登出，或重抓失敗。
 * detail 維持 SESSION_CSRF_REQUIRED，所以各頁既有的錯誤文案（登入狀態已過期，請重新整理頁面）直接適用。
 */
export class SessionChangedError extends ApiError {
  reason: SessionChangeReason

  constructor(reason: SessionChangeReason) {
    super(403, 'SESSION_CSRF_REQUIRED')
    this.name = 'SessionChangedError'
    this.reason = reason
  }
}

const WRITE_METHODS = new Set(['post', 'put', 'patch', 'delete'])

export const http = axios.create({
  baseURL: '/api/v2',
  adapter: fetchAdapter('same-origin'),
  headers: { 'Content-Type': 'application/json' },
})

http.interceptors.request.use(config => {
  const method = (config.method || 'get').toLowerCase()
  // 身分在別的分頁被換掉了：寫入一律不送出（瀏覽器的 cookie 已經是別人的）。讀取照常，畫面不會因此壞掉。
  if (isSessionSwitched() && WRITE_METHODS.has(method)) throw new SessionChangedError('switched')
  if (!['get', 'head', 'options'].includes(method) && csrf) {
    config.headers['X-CSRF-Token'] = csrf
  }
  config.csrfAccount = csrfAccount
  // Any write may change what was read before; cleared again when it is answered.
  if (WRITE_METHODS.has(method) && !config.keepsCache) clearResourceCache()
  return config
})

// 開發控制台用：最近的 API 錯誤，只存在這個分頁的記憶體裡（重新整理就清空，不送去任何地方）。
export type ApiErrorRecord = { at: number; method: string; path: string; status: number; code: string }
export const RECENT_API_ERROR_LIMIT = 20
let recentErrors: readonly ApiErrorRecord[] = []
const errorListeners = new Set<() => void>()

/** 最新的在前，最多 RECENT_API_ERROR_LIMIT 筆。 */
export function recentApiErrors(): readonly ApiErrorRecord[] {
  return recentErrors
}

export function subscribeApiErrors(listener: () => void): () => void {
  errorListeners.add(listener)
  return () => { errorListeners.delete(listener) }
}

/** detail 的代碼：字串原樣（截斷）、物件取 code、422 欄位錯誤列出各項 type。 */
function errorCode(detail: unknown): string {
  if (typeof detail === 'string') return detail.trim().slice(0, 160)
  if (Array.isArray(detail)) {
    const types = detail.map(item => (item && typeof item === 'object' && typeof item.type === 'string' ? item.type : '')).filter(Boolean)
    return types.length ? [...new Set(types)].join(', ') : `${detail.length} 項欄位錯誤`
  }
  if (detail && typeof detail === 'object' && typeof (detail as { code?: unknown }).code === 'string') return (detail as { code: string }).code
  return ''
}

export function recordApiError(error: ApiError, request: { method?: string; path?: string } = {}) {
  const entry = {
    at: Date.now(),
    method: (request.method || '').toUpperCase(),
    path: request.path || '',
    status: error.status,
    code: errorCode(error.detail),
  }
  recentErrors = [entry, ...recentErrors].slice(0, RECENT_API_ERROR_LIMIT)
  errorListeners.forEach(listener => listener())
}

function requestPath(config): string {
  if (!config) return ''
  try { return axios.getUri(config) } catch { return String(config.url || '') }
}

function isWrite(config): boolean {
  return WRITE_METHODS.has(String(config?.method || 'get').toLowerCase())
}

// 這些寫入成功代表這個分頁的登入身分變了，要通知其他分頁
const SESSION_CHANGING_WRITES = [
  /^post \/auth\/(login|register|logout|guest|guest\/upgrade)$/,
  /^post \/activities\/[^/]+\/guest-join$/,
  /^post \/course-join\/guest$/,
  /^delete \/account$/,
]
function changesSession(config): boolean {
  if (!isWrite(config)) return false
  const url = String(config.url || '').split('?')[0]
  const key = `${String(config.method).toLowerCase()} ${url}`
  return SESSION_CHANGING_WRITES.some(pattern => pattern.test(key))
}

type SessionRead = { id: string; csrf_token: string } | null

/** /auth/me 重讀最多等這麼久：卡住時寫入要能結束，回饋視窗才能取消或重送（fb011）。 */
export const SESSION_REREAD_TIMEOUT_MS = 10_000

// 同時有好幾個寫入被拒時共用同一次 /auth/me
let sessionReread: Promise<SessionRead> | null = null
function rereadSession(): Promise<SessionRead> {
  if (sessionReread) return sessionReread
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // 硬逾時：不靠 fetch 理會 signal，時間到就放棄這次重讀（也順便中止請求）
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(new ApiError(0, 'SESSION_REREAD_TIMEOUT'))
    }, SESSION_REREAD_TIMEOUT_MS)
  })
  const read = http
    .get('/auth/me', { signal: controller.signal })
    .then(response => response.data as { id: string; csrf_token: string })
    .catch((failure: unknown) => {
      if (failure instanceof ApiError && failure.status !== 0 && failure.status < 500) return null // 未登入、訪客過期
      throw failure
    })
  const shared = Promise.race([read, timedOut]).finally(() => {
    clearTimeout(timer)
    if (sessionReread === shared) sessionReread = null
  })
  sessionReread = shared
  return shared
}

/** 和瀏覽器中止 fetch 時一樣是 status 0 的 ApiError：呼叫端照「沒送成功」處理，內容留著可以重送。 */
function abortedError() {
  return new ApiError(0, 'REQUEST_ABORTED')
}

/**
 * 等共用的重讀，但這筆寫入自己的 signal 中止時（回饋的 30 秒計時、使用者取消）就不再等。
 * 重讀本身不跟著中止：其他一起等的寫入還要用它的結果。
 */
function untilAborted<T>(work: Promise<T>, signal: GenericAbortSignal | undefined): Promise<T> {
  if (!signal) return work
  if (signal.aborted) return Promise.reject(abortedError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortedError())
    signal.addEventListener?.('abort', onAbort)
    work.then(resolve, reject).finally(() => signal.removeEventListener?.('abort', onAbort))
  })
}

/**
 * 寫入被拒是因為 CSRF token 對不上（別的分頁登出又登入過）：重讀 /auth/me 拿新 token 重送一次，只一次。
 * 重讀回來換了帳號就不重送——不能用新帳號送出舊帳號寫的內容；後端也不會把它降級成匿名（spec P14）。
 */
async function retryWithFreshCSRF(config) {
  const expected = config.csrfAccount // 送出這筆請求時的帳號
  let session: SessionRead
  try {
    session = await untilAborted(rereadSession(), config.signal)
  } catch {
    if (config.signal?.aborted) throw abortedError()
    throw new SessionChangedError('refresh_failed')
  }
  // 等的期間這個分頁自己登出或換了帳號：這份回應是舊的，不套用、不重送，也不把分頁標成身分已切換
  if (csrfAccount !== expected) throw new SessionChangedError('switched')
  if (!session?.csrf_token) {
    markSessionSwitched()
    throw new SessionChangedError('signed_out')
  }
  if (!expected || session.id !== expected) {
    markSessionSwitched()
    throw new SessionChangedError('switched')
  }
  setCSRF(session.csrf_token, session.id)
  return http.request({ ...config, csrfRetried: true })
}

http.interceptors.response.use(
  response => {
    if (isWrite(response.config) && !response.config.keepsCache) clearResourceCache()
    if (changesSession(response.config)) announceSessionChange()
    return response
  },
  error => {
    // 送出前就擋下的寫入（身分已切換）：原樣交給呼叫端
    if (error instanceof SessionChangedError) return Promise.reject(error)
    const status = error.response?.status || 0
    const detail =
      error.response?.data?.detail ??
      error.response?.data ??
      error.message
    const failure = new ApiError(status, detail)
    if (status === 401 || (isWrite(error.config) && !error.config?.keepsCache)) clearResourceCache()
    if (error.config?.background) return Promise.reject(failure)
    const path = requestPath(error.config)
    recordApiError(failure, { method: error.config?.method, path })
    reportSessionLost(detail, path)
    if (status === 403 && detail === 'SESSION_CSRF_REQUIRED' && isWrite(error.config) && !error.config.csrfRetried) {
      return retryWithFreshCSRF(error.config)
    }
    return Promise.reject(failure)
  },
)

/** `signal`：給沒有 body 的請求（GET 不能帶 body）。 */
export async function api(path: string, method = 'GET', body?: { signal?: AbortSignal } & Record<string, unknown>, signal?: AbortSignal, options?: { background?: boolean; keepsCache?: boolean }) {
  const response = await http.request({
    url: path,
    method,
    data: body,
    signal: signal ?? body?.signal,
    ...options,
  })
  return response.data
}

type ClassroomRoute = keyof paths & string
type RouteOperation<P extends ClassroomRoute, M extends string> =
  Lowercase<M> extends keyof paths[P] ? paths[P][Lowercase<M>] : never
type RouteBody<P extends string, M extends string> =
  P extends ClassroomRoute ? RouteOperation<P, M> extends { body: infer B } ? B : never : never
type RouteResponse<P extends ClassroomRoute, M extends string> =
  RouteOperation<P, M> extends { response: infer R } ? R : never
type RequiredKeys<T> = { [K in keyof T]-?: Record<never, never> extends Pick<T, K> ? never : K }[keyof T]
type RouteOptions<P extends ClassroomRoute, M extends string> =
  (RouteOperation<P, M> extends { path: infer Path }
    ? [Path] extends [never] ? object : { path: Path } : never) &
  (RouteOperation<P, M> extends { query: infer Query }
    ? [Query] extends [never] ? object
      : [RequiredKeys<Query>] extends [never] ? { query?: Query } : { query: Query }
    : never) &
  ([RouteBody<P, M>] extends [never] ? { body?: never }
    : RouteOperation<P, M> extends { bodyRequired: true }
      ? { body: RouteBody<P, M> } : { body?: RouteBody<P, M> }) &
  { signal?: AbortSignal }
type JsonMethod<P extends ClassroomRoute> = {
  [M in keyof paths[P] & string]: paths[P][M] extends {
    requestMedia: 'application/json' | 'none'; responseMedia: 'application/json' | 'none'
  } ? Uppercase<M> : never
}[keyof paths[P] & string]

/** Strict JSON client; YAML import/export retain their dedicated helpers. */
export function typedApi<const P extends ClassroomRoute, const M extends JsonMethod<P>>(
  path: P,
  method: M,
  ...args: [RequiredKeys<RouteOptions<P, M>>] extends [never]
    ? [options?: RouteOptions<P, M>]
    : [options: RouteOptions<P, M>]
): Promise<RouteResponse<P, M>>
export async function typedApi(path: string, method: string, options: unknown = {}): Promise<unknown> {
  const input = options as {
    path?: Record<string, unknown>
    query?: Record<string, unknown>
    body?: unknown
    signal?: AbortSignal
  }
  const url = path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(String(input.path?.[name] ?? '')))
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(input.query ?? {})) {
    if (value !== undefined && value !== null) query.set(name, String(value))
  }
  const response = await http.request({
    url: query.toString() ? `${url}?${query}` : url,
    method,
    data: input.body,
    signal: input.signal,
  })
  return response.data
}

type DraftRoute = paths['/courses/{course_id}/activity-drafts/generate']['post']
export type ActivityDraftGenerated = DraftRoute['response']
export type ActivityDraftInput = { texts: string[]; urls: string[]; files: File[] }

/**
 * AI 出題最久等多久：後端整個請求 270 秒內結束（activity_draft.py REQUEST_SECONDS），代理對這條路徑等 300 秒
 * （deploy/stage/nginx.conf.template），頁面再多等一點才放棄；三個數字由後端 test_activity_draft_limits.py 對照。
 */
export const ACTIVITY_DRAFT_TIMEOUT_MS = 310_000

/**
 * AI 出題：老師加入的文字、連結、檔案以 multipart 送出，回活動名稱與情境描述的草稿。
 * courseId 有值是新增活動頁右側欄（那門課的老師）；null 是個人題庫的建立題目（不綁課程）。兩條回一樣的內容。
 * Content-Type 交給瀏覽器帶 boundary（false 讓 axios 不把 FormData 轉成 JSON）。
 */
export async function generateActivityDraft(courseId: string | null, input: ActivityDraftInput, signal?: AbortSignal): Promise<ActivityDraftGenerated> {
  const body = new FormData()
  for (const text of input.texts) body.append('texts', text)
  for (const url of input.urls) body.append('urls', url)
  for (const file of input.files) body.append('files', file, file.name)
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, ACTIVITY_DRAFT_TIMEOUT_MS)
  const stop = () => controller.abort()
  signal?.addEventListener('abort', stop, { once: true })
  try {
    const path = courseId === null ? '/teacher-bank/drafts/generate' : `/courses/${encodeURIComponent(courseId)}/activity-drafts/generate`
    const response = await http.post(path, body, {
      headers: { 'Content-Type': false },
      signal: controller.signal,
    })
    return response.data as ActivityDraftGenerated
  } catch (failure) {
    // 等太久是頁面自己放棄的：跟後端、代理的逾時用同一個代碼，畫面顯示同一句
    if (timedOut && !signal?.aborted) throw new ApiError(504, 'AI_DRAFT_TIMEOUT')
    throw failure
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}

// ---- 給學生看的資料 ----

export type ActivityMaterial = components['schemas']['ActivityMaterialView']
export type ActivityMaterialReader = components['schemas']['ActivityMaterialReader']
export type ActivityMaterialChoice = components['schemas']['ActivityMaterialChoice']

/** 新增／編輯活動的「上傳 PDF」：先存成這門課還沒掛到活動上的資料，儲存活動時才用 PUT /activities/{id}/materials 掛上。 */
export async function uploadActivityMaterial(courseId: string, file: File): Promise<ActivityMaterial> {
  const body = new FormData()
  body.append('file', file, file.name)
  const response = await http.post(`/courses/${encodeURIComponent(courseId)}/activity-materials/upload`, body, {
    headers: { 'Content-Type': false },
  })
  return response.data as ActivityMaterial
}

/** 「加連結」：伺服器當下讀這個網址，決定學生看到的是 YouTube、PDF、嵌入網頁還是閱讀模式。 */
export function addActivityMaterialLink(courseId: string, url: string): Promise<ActivityMaterial> {
  return typedApi('/courses/{course_id}/activity-materials/link', 'POST', { path: { course_id: courseId }, body: { url } })
}

/** 上傳的 PDF 本身（給站內的 PDF 檢視器）。 */
export async function activityMaterialFile(activityId: string, materialId: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const response = await http.get(
    `/activities/${encodeURIComponent(activityId)}/materials/${encodeURIComponent(materialId)}/file`,
    { responseType: 'arraybuffer', signal },
  )
  return response.data as ArrayBuffer
}

export function command(
  room,
  kind,
  data = {},
  actionId = crypto.randomUUID(),
) {
  return api(`/classrooms/${room}/commands`, 'POST', {
    kind,
    data,
    action_id: actionId,
  })
}

/** AI 協助設計：老師的需求＋目前草稿 → 一題建議（後端以 ai_script_authoring 角色的模型產生）。 */
export function scriptAssist(body: {
  request: string
  document: unknown
  question_index?: number | null
  script_id?: string | null
}) {
  return api('/scripts/assist', 'POST', body)
}

export async function importYAML(text) {
  const response = await http.post('/scripts/import', text, {
    headers: { 'Content-Type': 'application/yaml' },
  })
  return response.data
}

export async function exportYAML(id) {
  const response = await http.get(`/scripts/${id}/yaml`, {
    responseType: 'text',
  })
  return response.data
}

export type GroupAnalysis = components['schemas']['GroupAnalysisView']

/** 教師端的分組分析投影（假名化的原話、關係與立場分布）。 */
export function getGroupAnalysis(classroomId: string): Promise<GroupAnalysis> {
  return typedApi('/groups/classrooms/{rid}/analysis', 'GET', { path: { rid: classroomId } })
}

/** 前端可公開的設定（例如 debug_mode）。 */
export function getPublicConfig() {
  return api('/public-config')
}

export type FeedbackCreate = components['schemas']['FeedbackCreate']
export type FeedbackPage = components['schemas']['FeedbackPage']
export type FeedbackItem = components['schemas']['FeedbackItem']

/** 意見回饋：誰都能送；30 秒沒回應就放棄（spec P17），呼叫端保留使用者寫的內容。 */
export async function sendFeedback(body: FeedbackCreate, timeoutMs = 30_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await typedApi('/feedback', 'POST', { body, signal: controller.signal })
  } finally {
    clearTimeout(timer)
  }
}

/** 回饋列表（只有名單上的帳號看得到，其他人一律 404）。 */
export function listFeedback(page: number) {
  return typedApi('/feedback', 'GET', { query: { page } })
}

/** 一則回饋的截圖，轉成 blob 給新分頁看（端點回 JSON，spec P16）。 */
export async function feedbackScreenshot(id: string): Promise<Blob> {
  const shot = await typedApi('/feedback/{feedback_id}/screenshot', 'GET', { path: { feedback_id: id } })
  const bytes = Uint8Array.from(atob(shot.data_base64), char => char.charCodeAt(0))
  return new Blob([bytes], { type: shot.mime })
}

export type ToggleView = components['schemas']['ToggleView']
export type AdminView = components['schemas']['AdminView']

/** 後台（後台 spec 〈介面〉）：非管理員一律 404 ADMIN_NOT_FOUND。 */
export function listToggles() {
  return typedApi('/admin/toggles', 'GET')
}

export function updateToggle(key: string, enabled: boolean) {
  return typedApi('/admin/toggles/{key}', 'PUT', { path: { key }, body: { enabled } })
}

export function listAdmins() {
  return typedApi('/admin/admins', 'GET')
}

export function addAdmin(username: string) {
  return typedApi('/admin/admins', 'POST', { body: { username } })
}

export function removeAdmin(accountId: string) {
  return typedApi('/admin/admins/{account_id}', 'DELETE', { path: { account_id: accountId } })
}

export type SystemAIView = components['schemas']['SystemAIView']
export type SystemAIInput = components['schemas']['SystemAIInput']

/** 系統 AI（後台 spec P31–P37）：讀取只給末四碼；測試與儲存都會真的送一句，儲存時後端再測一次。 */
export function getSystemAI() {
  return typedApi('/admin/system-ai', 'GET')
}

export function testSystemAI(body: SystemAIInput) {
  return typedApi('/admin/system-ai/test', 'POST', { body })
}

export function saveSystemAI(body: SystemAIInput) {
  return typedApi('/admin/system-ai', 'PUT', { body })
}

export function deleteSystemAI(expectedUpdatedAt: number) {
  return typedApi('/admin/system-ai', 'DELETE', { query: { expected_updated_at: expectedUpdatedAt } })
}

export type ModelOption = components['schemas']['ModelOption']
export type SystemAIModelsInput = components['schemas']['SystemAIModelsInput']

/** 這個服務有哪些可用的模型（後台 spec P40）；金鑰留空＝同服務同網址時用已存的。 */
export function listSystemAIModels(body: SystemAIModelsInput) {
  return typedApi('/admin/system-ai/models', 'POST', { body })
}

export type VoiceAIView = components['schemas']['VoiceAIView']
export type VoiceAIInput = components['schemas']['VoiceAIInput']
export type VoiceAIModelsInput = components['schemas']['VoiceAIModelsInput']

/** 語音連線（後台 spec P42–P49）：同系統 AI，讀取只給末四碼；儲存時後端再測一次。 */
export function getVoiceAI() {
  return typedApi('/admin/voice-ai', 'GET')
}

export function testVoiceAI(body: VoiceAIInput) {
  return typedApi('/admin/voice-ai/test', 'POST', { body })
}

export function saveVoiceAI(body: VoiceAIInput) {
  return typedApi('/admin/voice-ai', 'PUT', { body })
}

export function deleteVoiceAI(expectedUpdatedAt: number) {
  return typedApi('/admin/voice-ai', 'DELETE', { query: { expected_updated_at: expectedUpdatedAt } })
}

/** 這個語音服務有哪些即時語音模型；金鑰留空＝同服務時用已存的。 */
export function listVoiceAIModels(body: VoiceAIModelsInput) {
  return typedApi('/admin/voice-ai/models', 'POST', { body })
}

export type AIConnectionView = components['schemas']['AIConnectionView']
export type AIConnectionInput = components['schemas']['AIConnectionInput']
export type AIConnectionModelsInput = components['schemas']['AIConnectionModelsInput']
export type AIConnectionUsageView = components['schemas']['AIConnectionUsageView']
export type TeacherVoiceConnectionView = components['schemas']['VoiceConnectionView']
export type TeacherVoiceConnectionInput = components['schemas']['VoiceConnectionInput']
export type TeacherVoiceConnectionModelsInput = components['schemas']['VoiceConnectionModelsInput']

/** 老師的 AI 連線設定（一組連線、全部 AI 共用）：讀取只給末四碼；套用時後端先測、成功才存。 */
export function getAIConnection() {
  return typedApi('/ai-settings/connection', 'GET')
}

export function testAIConnection(body: AIConnectionInput) {
  return typedApi('/ai-settings/connection/test', 'POST', { body })
}

export function applyAIConnection(body: AIConnectionInput) {
  return typedApi('/ai-settings/connection', 'PUT', { body })
}

export function deleteAIConnection(expectedUpdatedAt: number) {
  return typedApi('/ai-settings/connection', 'DELETE', { query: { expected_updated_at: expectedUpdatedAt } })
}

/** 系統提供＝停用自己的連線、金鑰保留；own＝切回保留的金鑰，不重新測試。 */
export function setAIConnectionMode(mode: 'system' | 'own') {
  return typedApi('/ai-settings/connection/mode', 'PUT', { body: { mode } })
}

/** 金鑰留空＝同服務同網址時用已存的。OpenRouter 只列支援 reasoning 的模型。 */
export function listAIConnectionModels(body: AIConnectionModelsInput) {
  return typedApi('/ai-settings/connection/models', 'POST', { body })
}

export function getAIConnectionUsage() {
  return typedApi('/ai-settings/connection/usage', 'GET')
}

export function getTeacherVoiceConnection() {
  return typedApi('/ai-settings/connection/voice', 'GET')
}

export function testTeacherVoiceConnection(body: TeacherVoiceConnectionInput) {
  return typedApi('/ai-settings/connection/voice/test', 'POST', { body })
}

export function saveTeacherVoiceConnection(body: TeacherVoiceConnectionInput) {
  return typedApi('/ai-settings/connection/voice', 'PUT', { body })
}

export function deleteTeacherVoiceConnection(expectedUpdatedAt: number) {
  return typedApi('/ai-settings/connection/voice', 'DELETE', { query: { expected_updated_at: expectedUpdatedAt } })
}

export function setTeacherVoiceMode(mode: 'system' | 'own') {
  return typedApi('/ai-settings/connection/voice/mode', 'PUT', { body: { mode } })
}

export function listTeacherVoiceModels(body: TeacherVoiceConnectionModelsInput) {
  return typedApi('/ai-settings/connection/voice/models', 'POST', { body })
}

export type EvalReportView = components['schemas']['EvalReportView']
export type EvalCaseView = components['schemas']['EvalCaseView']
export type VoiceReportView = components['schemas']['VoiceReportView']

/** 後台「報表」：QA 照題單在網站上作答後的評測，從紀錄算，不呼叫模型；days＝往回看幾天。 */
export function getEvalReport(days: number) {
  return typedApi('/admin/reports/eval', 'GET', { query: { days } })
}

/** 後台「報表」：每一場語音對話的 token 與估計費用（單價是部署設定）。 */
export function getVoiceReport(days: number) {
  return typedApi('/admin/reports/voice', 'GET', { query: { days } })
}

export type InteractionLogView = components['schemas']['InteractionLogView']

/** 後台「分析紀錄」的摘要：每一種操作與模型程式各幾筆。 */
export function getInteractionLog(days: number) {
  return typedApi('/admin/interaction-log', 'GET', { query: { days } })
}

/** 這段時間的完整紀錄，整理成 JSON Lines（一筆一行）的檔案內容，給頁面存檔用。 */
export async function interactionLogFile(days: number): Promise<Blob> {
  const { records } = await typedApi('/admin/interaction-log/export', 'GET', { query: { days } })
  const lines = records.map(record => JSON.stringify(record) + '\n')
  return new Blob(lines, { type: 'application/x-ndjson' })
}

/** 部署版本（GET /api/release，不在 /api/v2 底下）。 */
export async function getRelease() {
  const response = await http.get('/release', { baseURL: '/api' })
  return response.data
}

/** The live classroom event stream; one of the two places the app opens a WebSocket. */
export function openClassroomSocket(roomId: string, mode: string, lastSeq: number): WebSocket {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  return new WebSocket(`${scheme}://${location.host}/api/v2/classrooms/${roomId}/ws?mode=${mode}&last_seq=${lastSeq}`);
}

/** Solo voice mode: microphone audio out, Socrates' audio, captions and the attempt view in.
 * The browser never talks to the voice model itself; the backend relays and checks everything. */
export function openSoloVoiceSocket(attemptId: string): WebSocket {
  const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
  const socket = new WebSocket(`${scheme}://${location.host}/api/v2/solo/attempts/${encodeURIComponent(attemptId)}/voice`);
  socket.binaryType = 'arraybuffer';
  return socket;
}

export type DeleteAccountResponse = components['schemas']['DeleteAccountView']

export function checkAccountDeletion(signal?: AbortSignal) {
  return typedApi('/account/deletion-check', 'GET', { signal })
}

/** 刪除目前登入帳號；成功後由呼叫端清除前端登入狀態。 */
export async function deleteAccount(
  username: string,
): Promise<DeleteAccountResponse> {
  return typedApi('/account', 'DELETE', { body: { username } })
}
