import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ApiError, SessionChangedError, sendFeedback } from '../../contract/classroomClient'
import { applyLocale } from '../../i18n'
import { useAuth } from '../auth/AuthContext'
import { FeedbackLayer } from './FeedbackLayer'
import { hiddenOn } from './hiddenOn'
import { prepareScreenshot } from './screenshot'

jest.mock('../../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../../contract/classroomClient')>('../../contract/classroomClient')
  return { ApiError: actual.ApiError, SessionChangedError: actual.SessionChangedError, sendFeedback: jest.fn() }
})
jest.mock('../auth/AuthContext', () => ({ useAuth: jest.fn() }))
jest.mock('./screenshot', () => {
  const actual = jest.requireActual<typeof import('./screenshot')>('./screenshot')
  return { ...actual, prepareScreenshot: jest.fn() }
})

const send = sendFeedback as jest.Mock
const auth = useAuth as jest.Mock
const prepare = prepareScreenshot as jest.Mock

function signedIn(kind: 'registered' | 'guest' = 'registered') {
  auth.mockReturnValue({ status: 'ready', account: { id: 'a-1', kind, username: 'mei' } })
}

function phone(on: boolean) {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: (query: string) => ({
    matches: on, media: query, addEventListener: jest.fn(), removeEventListener: jest.fn(),
  }) })
}

function renderAt(path = '/learn/courses/c-1?code=ABC#x') {
  return render(<MemoryRouter initialEntries={[path]}><FeedbackLayer /></MemoryRouter>)
}

async function open() {
  fireEvent.click(screen.getByRole('button', { name: '意見回饋' }))
  return screen.findByRole('dialog')
}

function image(name = 'shot.png', type = 'image/png') {
  return new File([new Uint8Array([1, 2, 3])], name, { type })
}

beforeEach(async () => {
  await applyLocale('zh-Hant')
  send.mockReset()
  prepare.mockReset()
  prepare.mockImplementation(async (file: File) => ({ mime: 'image/jpeg', dataBase64: 'AAAA', name: file.name, size: 420_000 }))
  signedIn()
  phone(false)
})

afterEach(() => {
  jest.useRealTimers()
})

test('the button is hidden only on the scan page and the projector pages', () => {
  expect(hiddenOn('/scan')).toBe(true)
  expect(hiddenOn('/scan/')).toBe(true)
  expect(hiddenOn('/teach/courses/c-1/projector')).toBe(true)
  expect(hiddenOn('/teach/activities/a-1/projector')).toBe(true)
  for (const path of ['/', '/login', '/verify', '/join/guest', '/learn/activities/a-1/dialogue', '/teach/activities/a-1', '/feedback']) {
    expect({ path, hidden: hiddenOn(path) }).toEqual({ path, hidden: false })
  }
})

test('the floating button is on ordinary pages and not on the scan page', () => {
  const { unmount } = renderAt('/')
  expect(screen.getByRole('button', { name: '意見回饋' })).toBeInTheDocument()
  unmount()
  renderAt('/scan')
  expect(screen.queryByRole('button', { name: '意見回饋' })).toBeNull()
})

test('send stays disabled until there is something to say', async () => {
  renderAt()
  const dialog = await open()
  const sendButton = within(dialog).getByRole('button', { name: '送出' })
  expect(sendButton).toBeDisabled()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '   ' } })
  expect(sendButton).toBeDisabled()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  expect(sendButton).toBeEnabled()
})

test('a registered account sees no contact field; signed-out people and guests do', async () => {
  const { unmount } = renderAt()
  expect(within(await open()).queryByRole('textbox', { name: '聯絡方式（選填）' })).toBeNull()
  unmount()
  signedIn('guest')
  const second = renderAt()
  expect(within(await open()).getByRole('textbox', { name: '聯絡方式（選填）' })).toBeInTheDocument()
  second.unmount()
  auth.mockReturnValue({ status: 'anonymous', account: null })
  renderAt('/login')
  expect(within(await open()).getByRole('textbox', { name: '聯絡方式（選填）' })).toBeInTheDocument()
})

test('the type can be picked and picked again to clear; the body carries only the pathname', async () => {
  send.mockResolvedValue({ id: 'f-1' })
  auth.mockReturnValue({ status: 'anonymous', account: null })
  renderAt()
  const dialog = await open()
  const problem = within(dialog).getByRole('button', { name: '問題' })
  fireEvent.click(problem)
  expect(problem).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(within(dialog).getByRole('button', { name: '建議' }))
  expect(problem).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(within(dialog).getByRole('button', { name: '建議' }))
  fireEvent.click(problem)
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: ' 一直轉圈 ' } })
  fireEvent.change(within(dialog).getByRole('textbox', { name: '聯絡方式（選填）' }), { target: { value: 'mei@example.edu' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0][0]).toEqual({
    kind: 'problem',
    message: '一直轉圈',
    contact: 'mei@example.edu',
    page: '/learn/courses/c-1',
    viewport: { w: window.innerWidth, h: window.innerHeight },
    locale: 'zh-Hant',
    screenshot: null,
  })
})

test('while sending everything is locked and Esc does not close it', async () => {
  let finish: (value: unknown) => void = () => undefined
  send.mockReturnValue(new Promise(resolve => { finish = resolve }))
  renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  const busy = await within(dialog).findByRole('button', { name: '送出中…' })
  expect(busy).toBeDisabled()
  expect(within(dialog).getByRole('textbox', { name: '回饋內容' })).toBeDisabled()
  expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  await act(async () => { finish({ id: 'f-1' }) })
})

test('after sending the dialog closes and the thanks note goes away after about three seconds', async () => {
  jest.useFakeTimers()
  send.mockResolvedValue({ id: 'f-1' })
  renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '送出' })) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('status')).toHaveTextContent('謝謝，我們收到了')
  act(() => { jest.advanceTimersByTime(3100) })
  expect(screen.queryByText('謝謝，我們收到了')).toBeNull()
})

test('a failure keeps the text and the screenshot and says so; too many sends say that instead', async () => {
  send.mockRejectedValueOnce(new ApiError(500, 'boom'))
  renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  fireEvent.paste(within(dialog).getByRole('textbox', { name: '回饋內容' }), { clipboardData: { files: [image()] } })
  expect(await within(dialog).findByText('shot.png')).toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  expect(await within(dialog).findByText('沒有送出去，請稍後再送一次。你寫的內容還在。')).toBeInTheDocument()
  expect(within(dialog).getByRole('textbox', { name: '回饋內容' })).toHaveValue('轉圈')
  expect(within(dialog).getByText('shot.png')).toBeInTheDocument()
  expect(send.mock.calls[0][0].screenshot).toEqual({ mime: 'image/jpeg', data_base64: 'AAAA' })

  send.mockRejectedValueOnce(new ApiError(429, 'RATE_LIMITED'))
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  expect(await within(dialog).findByText('送出太頻繁了，請過幾分鐘再送。你寫的內容還在。')).toBeInTheDocument()
})

// fb011：別的分頁登出又登入另一個帳號後，這個分頁的 token 對不上；自動重抓救不回時要說出原因，不是只說「失敗」
test('a stale sign-in says to reload the page and keeps the text', async () => {
  renderAt()
  const dialog = await open()
  const box = within(dialog).getByRole('textbox', { name: '回饋內容' })
  fireEvent.change(box, { target: { value: '轉圈' } })
  const reload = '登入狀態已過期，請重新整理頁面。'
  for (const failure of [new SessionChangedError('switched'), new SessionChangedError('signed_out'), new ApiError(403, 'SESSION_CSRF_REQUIRED'), new ApiError(401, 'LOGIN_REQUIRED')]) {
    send.mockRejectedValueOnce(failure)
    fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
    expect(await within(dialog).findByText(reload)).toBeInTheDocument()
    expect(within(dialog).queryByText('沒有送出去，請稍後再送一次。你寫的內容還在。')).toBeNull()
    expect(box).toHaveValue('轉圈')
  }
  expect(send).toHaveBeenCalledTimes(4)
})

// fb011：視窗開著時別的分頁改登入另一個帳號，這個分頁會在背景跟著換；草稿是原本那個人寫的，不能用新帳號的名義送出
test('if the account changed while the dialog was open, nothing is sent and the draft and screenshot stay', async () => {
  auth.mockReturnValue({ status: 'ready', account: { id: 'a-1', kind: 'registered', username: 'mei' } })
  const view = renderAt()
  const dialog = await open()
  const box = within(dialog).getByRole('textbox', { name: '回饋內容' })
  fireEvent.change(box, { target: { value: 'A 寫的' } })
  fireEvent.paste(box, { clipboardData: { files: [image()] } })
  expect(await within(dialog).findByText('shot.png')).toBeInTheDocument()

  auth.mockReturnValue({ status: 'ready', account: { id: 'b-2', kind: 'registered', username: 'lin' } })
  view.rerender(<MemoryRouter initialEntries={['/learn/courses/c-1?code=ABC#x']}><FeedbackLayer /></MemoryRouter>)
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  expect(await within(dialog).findByText('登入狀態已過期，請重新整理頁面。')).toBeInTheDocument()
  expect(send).not.toHaveBeenCalled()
  expect(box).toHaveValue('A 寫的')
  expect(within(dialog).getByText('shot.png')).toBeInTheDocument()
  // 再按一次也一樣不送
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  await act(async () => undefined)
  expect(send).not.toHaveBeenCalled()
})

test('signing in or out while the dialog is open also stops the send', async () => {
  for (const [before, after] of [
    [{ status: 'anonymous', account: null }, { status: 'ready', account: { id: 'b-2', kind: 'registered', username: 'lin' } }],
    [{ status: 'ready', account: { id: 'a-1', kind: 'registered', username: 'mei' } }, { status: 'anonymous', account: null }],
  ]) {
    auth.mockReturnValue(before)
    const view = renderAt()
    const dialog = await open()
    fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '草稿' } })
    auth.mockReturnValue(after)
    view.rerender(<MemoryRouter initialEntries={['/learn/courses/c-1?code=ABC#x']}><FeedbackLayer /></MemoryRouter>)
    fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
    expect(await within(dialog).findByText('登入狀態已過期，請重新整理頁面。')).toBeInTheDocument()
    expect(within(dialog).getByRole('textbox', { name: '回饋內容' })).toHaveValue('草稿')
    view.unmount()
  }
  expect(send).not.toHaveBeenCalled()
})

test('the same account re-read in the background still sends', async () => {
  send.mockResolvedValue({ id: 'f-1' })
  const view = renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  // 同一個帳號重新讀回來（例如拿到新的 CSRF token）：物件換了、id 沒變
  auth.mockReturnValue({ status: 'ready', account: { id: 'a-1', kind: 'registered', username: 'mei', csrf_token: 'new' } })
  view.rerender(<MemoryRouter initialEntries={['/learn/courses/c-1?code=ABC#x']}><FeedbackLayer /></MemoryRouter>)
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0][0].message).toBe('轉圈')
})

test('a send that never answers gives up and unlocks with the failure message', async () => {
  send.mockRejectedValue(new DOMException('aborted', 'AbortError'))
  renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  expect(await within(dialog).findByText('沒有送出去，請稍後再送一次。你寫的內容還在。')).toBeInTheDocument()
  expect(within(dialog).getByRole('textbox', { name: '回饋內容' })).toBeEnabled()
})

// 複審：/auth/me 重讀卡住或失敗時，不是換了人，只是這次沒送成：顯示「稍後再送」、解鎖，可以再送一次
test('a sign-in re-read that fails or times out unlocks with the try-again message and can be sent again', async () => {
  send.mockRejectedValueOnce(new SessionChangedError('refresh_failed')).mockResolvedValueOnce({ id: 'f-1' })
  renderAt()
  const dialog = await open()
  const box = within(dialog).getByRole('textbox', { name: '回饋內容' })
  fireEvent.change(box, { target: { value: '轉圈' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  expect(await within(dialog).findByText('沒有送出去，請稍後再送一次。你寫的內容還在。')).toBeInTheDocument()
  expect(within(dialog).queryByText('登入狀態已過期，請重新整理頁面。')).toBeNull()
  expect(box).toBeEnabled()
  expect(box).toHaveValue('轉圈')
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
  expect(send.mock.calls[1][0].message).toBe('轉圈')
})

test('on a computer a pasted or dropped image attaches, and a new one replaces the old', async () => {
  renderAt()
  const dialog = await open()
  expect(within(dialog).getByText('選填，1 張圖片，也可以直接貼上')).toBeInTheDocument()
  fireEvent.paste(within(dialog).getByRole('textbox', { name: '回饋內容' }), { clipboardData: { files: [image('first.png')] } })
  expect(await within(dialog).findByText('first.png')).toBeInTheDocument()
  fireEvent.drop(within(dialog).getByRole('textbox', { name: '回饋內容' }), { dataTransfer: { types: ['Files'], files: [image('second.png')] } })
  expect(await within(dialog).findByText('second.png')).toBeInTheDocument()
  expect(within(dialog).queryByText('first.png')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '移除截圖' }))
  expect(within(dialog).queryByText('second.png')).toBeNull()
  expect(within(dialog).getByRole('button', { name: '附加截圖' })).toBeInTheDocument()
})

test('a file that is not an image is refused', async () => {
  renderAt()
  const dialog = await open()
  fireEvent.paste(within(dialog).getByRole('textbox', { name: '回饋內容' }), { clipboardData: { files: [image('notes.pdf', 'application/pdf')] } })
  expect(await within(dialog).findByText('只能附加圖片')).toBeInTheDocument()
  expect(prepare).not.toHaveBeenCalled()
})

test('on a phone the hint does not mention pasting and pasting does nothing', async () => {
  phone(true)
  renderAt()
  const dialog = await open()
  expect(within(dialog).getByText('選填，1 張圖片')).toBeInTheDocument()
  fireEvent.paste(within(dialog).getByRole('textbox', { name: '回饋內容' }), { clipboardData: { files: [image()] } })
  fireEvent.drop(within(dialog).getByRole('textbox', { name: '回饋內容' }), { dataTransfer: { types: ['Files'], files: [image()] } })
  await act(async () => undefined)
  expect(prepare).not.toHaveBeenCalled()
  expect(within(dialog).getByRole('button', { name: '附加截圖' })).toBeInTheDocument()
})

test('the attach button opens the picker for images only', async () => {
  renderAt()
  const dialog = await open()
  const input = dialog.querySelector('input[type="file"]') as HTMLInputElement
  expect(input).toHaveAttribute('accept', 'image/png,image/jpeg,image/webp')
  fireEvent.change(input, { target: { files: [image('picked.png')] } })
  expect(await within(dialog).findByText('picked.png')).toBeInTheDocument()
})

test('send waits for a screenshot that is still being shrunk, and only the newest pick counts', async () => {
  const pending: Array<(value: unknown) => void> = []
  prepare.mockImplementation((file: File) => new Promise(resolve => {
    pending.push(() => resolve({ mime: 'image/jpeg', dataBase64: file.name, name: file.name, size: 1000 }))
  }))
  send.mockResolvedValue({ id: 'f-1' })
  renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  fireEvent.paste(within(dialog).getByRole('textbox', { name: '回饋內容' }), { clipboardData: { files: [image('old.png')] } })
  fireEvent.paste(within(dialog).getByRole('textbox', { name: '回饋內容' }), { clipboardData: { files: [image('new.png')] } })
  await waitFor(() => expect(pending).toHaveLength(2))
  expect(within(dialog).getByRole('button', { name: '送出' })).toBeDisabled()
  await act(async () => { pending[1](undefined) })
  await act(async () => { pending[0](undefined) })
  expect(within(dialog).getByText('new.png')).toBeInTheDocument()
  expect(within(dialog).queryByText('old.png')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0][0].screenshot).toEqual({ mime: 'image/jpeg', data_base64: 'new.png' })
})

test('send waits until we know who is signed in', async () => {
  auth.mockReturnValue({ status: 'loading', account: null })
  renderAt()
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  expect(within(dialog).getByRole('button', { name: '送出' })).toBeDisabled()
})

test('an image dropped anywhere on the dialog attaches, not only on the text box', async () => {
  renderAt()
  const dialog = await open()
  fireEvent.drop(within(dialog).getByRole('button', { name: '取消' }), { dataTransfer: { types: ['Files'], files: [image('footer.png')] } })
  expect(await within(dialog).findByText('footer.png')).toBeInTheDocument()
})

test('dragging text inside the dialog is left alone; only dropped files are taken', async () => {
  renderAt()
  const dialog = await open()
  const box = within(dialog).getByRole('textbox', { name: '回饋內容' })
  const textDrop = createEvent.drop(box, { dataTransfer: { types: ['text/plain'], files: [] } })
  fireEvent(box, textDrop)
  expect(textDrop.defaultPrevented).toBe(false)
  const fileDrop = createEvent.drop(box, { dataTransfer: { types: ['Files'], files: [image('drop.png')] } })
  fireEvent(box, fileDrop)
  expect(fileDrop.defaultPrevented).toBe(true)
  expect(await within(dialog).findByText('drop.png')).toBeInTheDocument()
})

test('a page address that starts with several slashes is sent as one site path', async () => {
  send.mockResolvedValue({ id: 'f-1' })
  renderAt('//learn//x')
  const dialog = await open()
  fireEvent.change(within(dialog).getByRole('textbox', { name: '回饋內容' }), { target: { value: '轉圈' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '送出' }))
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  expect(send.mock.calls[0][0].page).toBe('/learn//x')
})

// iPhone Safari：鍵盤打開時版面不縮，只有 visualViewport 變矮、還可能往下捲。視窗要跟著看得見的區域，
// 標題才不會被推出畫面上方。
test('on a phone the sheet follows the part of the screen the keyboard leaves visible', async () => {
  const listeners = new Set<() => void>()
  const viewport = {
    height: 640, offsetTop: 0,
    addEventListener: (_: string, listener: () => void) => { listeners.add(listener) },
    removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener) },
  }
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
  try {
    phone(true)
    renderAt()
    const dialog = await open()
    const overlay = dialog.parentElement as HTMLElement
    act(() => { within(dialog).getByRole('textbox', { name: '回饋內容' }).focus() })
    expect(overlay.style.gridTemplateRows).toBe('0px 640px')

    viewport.height = 330
    viewport.offsetTop = 180
    act(() => { listeners.forEach(listener => listener()) })
    expect(overlay.style.gridTemplateRows).toBe('180px 330px')
    // 遮罩本身不跟著縮，仍蓋滿整個畫面
    expect(overlay.style.top).toBe('')
    expect(overlay.style.height).toBe('')
  } finally {
    Reflect.deleteProperty(window, 'visualViewport')
  }
})

// 打字中直接按「送出」：按下去時輸入框先失去焦點，click 還沒到。面板這時移走，這一下就落空
describe('pressing a button while the keyboard is open', () => {
  const listeners = new Set<() => void>()
  const viewport = {
    height: 330, offsetTop: 180,
    addEventListener: (_: string, listener: () => void) => { listeners.add(listener) },
    removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener) },
  }
  const resized = () => act(() => { listeners.forEach(listener => listener()) })
  const later = (ms: number) => act(() => { jest.advanceTimersByTime(ms) })

  async function typing() {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    phone(true)
    renderAt()
    const dialog = await open()
    const box = within(dialog).getByRole('textbox', { name: '回饋內容' })
    fireEvent.change(box, { target: { value: '按鈕第一下沒反應' } })
    act(() => { box.focus() })
    jest.useFakeTimers()
    const overlay = dialog.parentElement as HTMLElement
    expect(overlay.style.gridTemplateRows).toBe('180px 330px')
    return { dialog, overlay, box }
  }
  afterEach(() => {
    jest.useRealTimers()
    Reflect.deleteProperty(window, 'visualViewport')
  })

  test('with a mouse the sheet stays put until the click, however long the press', async () => {
    send.mockResolvedValue(undefined)
    const { dialog, overlay, box } = await typing()
    const button = within(dialog).getByRole('button', { name: '送出' })
    fireEvent.pointerDown(button)
    act(() => { button.focus() })
    expect(box).not.toHaveFocus()
    resized()
    later(2000)
    expect(overlay.style.gridTemplateRows).toBe('180px 330px')
    fireEvent.pointerUp(button)
    fireEvent.click(button)
    expect(send).toHaveBeenCalledTimes(1)
    // 鍵盤收起：不等 Safari 回報，面板回到底部
    later(0)
    expect(overlay).not.toHaveClass('dialog--above-keyboard')
    await act(async () => undefined)
  })

  test('with a finger the focus leaves only after it is lifted, right before the click', async () => {
    const { dialog, overlay, box } = await typing()
    const chip = within(dialog).getByRole('button', { name: '建議' })
    fireEvent.pointerDown(chip)
    fireEvent.pointerUp(chip)
    act(() => { box.blur() })
    resized()
    expect(overlay.style.gridTemplateRows).toBe('180px 330px')
    fireEvent.click(chip)
    expect(chip).toHaveAttribute('aria-pressed', 'true')
    later(0)
    expect(overlay).not.toHaveClass('dialog--above-keyboard')
  })

  test('closing the keyboard without a press lets the sheet down, even when Safari never reports it', async () => {
    const { overlay, box } = await typing()
    act(() => { box.blur() })
    later(300)
    expect(overlay).not.toHaveClass('dialog--above-keyboard')
  })

  test('going on to another text box keeps the sheet above the keyboard', async () => {
    const { overlay, box } = await typing()
    act(() => { box.blur(); box.focus() })
    later(1000)
    expect(overlay.style.gridTemplateRows).toBe('180px 330px')
  })
})
