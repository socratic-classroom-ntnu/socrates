// fb011：一個分頁登入、登出或換帳號，其他分頁要重新讀登入狀態。只通知，不帶帳號資料。
type Listener = ((event: MessageEvent) => void) | null

function json(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body }
}

beforeEach(() => jest.resetModules()) // 每個測試拿一份新的模組，才會重新決定用 BroadcastChannel 還是 storage

afterEach(() => {
  delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel
  localStorage.clear()
  jest.restoreAllMocks()
})

function withFakeChannel() {
  const channels: Array<{ name: string; postMessage: jest.Mock; onmessage: Listener }> = []
  ;(globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = class {
    name: string
    postMessage = jest.fn()
    onmessage: Listener = null
    constructor(name: string) { this.name = name; channels.push(this) }
  }
  return channels
}

test('with BroadcastChannel a change is posted and a message from another tab reaches the listeners', async () => {
  const channels = withFakeChannel()
  const events = await import('./sessionEvents')
  const listener = jest.fn()
  const stop = events.onSessionChangedElsewhere(listener)
  events.announceSessionChange()
  expect(channels).toHaveLength(1)
  expect(channels[0].postMessage).toHaveBeenCalledWith('changed')
  expect(listener).not.toHaveBeenCalled() // 自己的分頁不收自己的通知
  channels[0].onmessage?.(new MessageEvent('message', { data: 'changed' }))
  expect(listener).toHaveBeenCalledTimes(1)
  stop()
  channels[0].onmessage?.(new MessageEvent('message', { data: 'changed' }))
  expect(listener).toHaveBeenCalledTimes(1)
})

test('without BroadcastChannel the storage event carries it', async () => {
  const events = await import('./sessionEvents')
  const listener = jest.fn()
  events.onSessionChangedElsewhere(listener)
  events.announceSessionChange()
  const first = localStorage.getItem('socrates-session-changed')
  expect(first).toBeTruthy()
  events.announceSessionChange()
  expect(localStorage.getItem('socrates-session-changed')).not.toBe(first) // 值每次不同，其他分頁才會收到事件
  window.dispatchEvent(new StorageEvent('storage', { key: 'socrates-session-changed', newValue: 'x' }))
  expect(listener).toHaveBeenCalledTimes(1)
})

test('signing in or out through the API client tells the other tabs; ordinary writes do not', async () => {
  const channels = withFakeChannel()
  const client = await import('./classroomClient')
  globalThis.fetch = jest.fn(async () => json(200, { id: 'u-1', csrf_token: 't' })) as unknown as typeof fetch
  await client.api('/feedback', 'POST', { message: 'x' })
  await client.api('/auth/me')
  expect(channels.flatMap(channel => channel.postMessage.mock.calls)).toHaveLength(0)
  await client.api('/auth/login', 'POST', { login: 'mei', password: 'p' })
  await client.api('/auth/logout', 'POST')
  await client.api('/course-join/guest', 'POST', { code: 'ABC' })
  await client.api('/account', 'DELETE', { username: 'mei' })
  expect(channels[0].postMessage).toHaveBeenCalledTimes(4)
})
