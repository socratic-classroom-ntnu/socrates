import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, renderHook, waitFor } from '@testing-library/react'
import { bottomOffset, FAB_DESKTOP, FAB_PHONE, GAP, useFloatingBottom } from './placement'

// 意見回饋圓鈕固定在右下角，會壓住頁面最底下那排按鈕（題庫預覽的「使用這題」、學生名單的「下一頁」）。
// 外框用 --app-floating-clearance 在內容區底部留出圓鈕的位置；這個值要跟圓鈕實際佔的高度一致，
// 圓鈕變大、往上移卻沒改外框，按鈕又會被壓住。
test('the shell leaves room for the desktop feedback button at the bottom of the content', () => {
  const css = readFileSync(join(__dirname, '../../styles/app-shell.css'), 'utf8')
  const shell = css.match(/\.app-shell \{[^}]*--app-floating-clearance:\s*(\d+)px/)
  expect(shell).not.toBeNull()
  expect(Number(shell?.[1])).toBe(FAB_DESKTOP.base + FAB_DESKTOP.size + GAP)
  expect(css).toMatch(/\.app-shell__content \{[^}]*padding-bottom: var\(--app-floating-clearance\)/)
})

// 手機原本沒留：捲到底時圓鈕仍壓著最後一張卡片（個人設定的「刪除帳號」、課程頁最後一個活動）
test('on a phone the shell leaves room for the smaller button, above the bottom nav when there is one', () => {
  const css = readFileSync(join(__dirname, '../../styles/app-shell.css'), 'utf8')
  expect(css).toContain(`.app-shell--phone { display: block; --app-floating-clearance: ${FAB_PHONE.base + FAB_PHONE.size + GAP}px; }`)
  expect(css).toContain(`.app-shell--bottom-nav .app-shell__content { padding-bottom: calc(64px + ${GAP + FAB_PHONE.size + GAP}px + env(safe-area-inset-bottom)); }`)
})

// 整頁固定一個視窗高的頁面要扣掉這段，不然多了外框的底部留白會整頁多捲一段
test.each([
  ['features/course/bank/BankPage.module.css'],
  ['styles/teacher-transcript.css'],
])('%s subtracts the clearance from its full-window height', file => {
  const css = readFileSync(join(__dirname, '../..', file), 'utf8')
  expect(css).toContain('calc(100dvh - var(--app-floating-clearance, 0px))')
  expect(css).not.toMatch(/height: 100dvh;/)
})

describe('the round button floats above what is at the bottom', () => {
  function put(top: number, bottom: number, left = 0, right = window.innerWidth) {
    const element = document.createElement('div')
    element.setAttribute('data-feedback-avoid', '')
    element.getBoundingClientRect = () => ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) })
    document.body.append(element)
  }
  const { base, size, right } = FAB_DESKTOP
  const H = window.innerHeight
  afterEach(() => { document.body.replaceChildren() })

  test('an answer box', () => {
    put(H - 170, H)
    expect(bottomOffset(base, size, right)).toBe(170 + GAP)
  })

  // 試答「資料已清掉」：提示就在輸入框上面，讓開輸入框之後的圓鈕正好壓在提示上
  test('and the note right above the answer box, which the raised button would cover', () => {
    put(H - 240, H - 180)
    put(H - 170, H)
    expect(bottomOffset(base, size, right)).toBe(240 + GAP)
  })

  test('but not what is well above it, nor what does not reach under it', () => {
    put(H - 600, H - 400)
    put(H - 240, H - 180, 0, 300)
    put(H - 170, H)
    expect(bottomOffset(base, size, right)).toBe(170 + GAP)
  })
})

// iPhone Safari：鍵盤收起時可能只有 visualViewport 通知；沒重算的話，圓鈕會一直疊在底部導覽的「我」上
test('the button is placed again when only the visual viewport changes', async () => {
  const viewport = new EventTarget()
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
  const nav = document.createElement('div')
  nav.setAttribute('data-feedback-avoid', '')
  const H = window.innerHeight
  let top = H + 200 // 鍵盤還開著：導覽在量到的範圍外
  nav.getBoundingClientRect = () => ({ top, bottom: top + 64, left: 0, right: window.innerWidth, width: window.innerWidth, height: 64, x: 0, y: top, toJSON: () => ({}) })
  document.body.append(nav)
  try {
    const { base, size, right } = FAB_PHONE
    const { result, unmount } = renderHook(() => useFloatingBottom(base, size, right, true))
    await act(() => new Promise(resolve => setTimeout(resolve, 50)))
    expect(result.current).toBe(base)
    top = H - 64
    act(() => { viewport.dispatchEvent(new Event('resize')) })
    await waitFor(() => expect(result.current).toBe(64 + GAP))
    unmount()
  } finally {
    nav.remove()
    Reflect.deleteProperty(window, 'visualViewport')
  }
})

// 換頁時底部導覽一出現，圓鈕要在畫面畫出來之前就讓開；等下一個影格再量，會先畫出疊在「我」上的那一格
test('the button makes room for a bottom nav before the browser paints it', async () => {
  const frames = jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1) // 沒有任何影格
  const nav = document.createElement('div')
  nav.setAttribute('data-feedback-avoid', '')
  const H = window.innerHeight
  nav.getBoundingClientRect = () => ({ top: H - 64, bottom: H, left: 0, right: window.innerWidth, width: window.innerWidth, height: 64, x: 0, y: H - 64, toJSON: () => ({}) })
  try {
    const { base, size, right } = FAB_PHONE
    const { result, unmount } = renderHook(() => useFloatingBottom(base, size, right, true))
    expect(result.current).toBe(base)
    await act(async () => { document.body.append(nav) })
    expect(result.current).toBe(64 + GAP)
    unmount()
  } finally {
    nav.remove()
    frames.mockRestore()
  }
})

// 手機登入頁的表單佔滿右下角，沒有哪個高度不壓到欄位或按鈕：按鈕改放頁首右邊，跟著頁面捲
test('on the phone sign-in page the button sits in the header instead of over the form', () => {
  const { size, right } = FAB_PHONE
  expect(readFileSync(join(__dirname, '../../styles/auth.css'), 'utf8')).toContain(`.auth-scene--login .auth-header { padding-right: ${right + size + 16}px; }`)
  const css = readFileSync(join(__dirname, 'Feedback.module.css'), 'utf8')
  expect(css).toMatch(/\.phone:is\(:global\(\.auth-scene--login\) ~ \*\) \{ position: absolute; top: 14px; bottom: auto !important; \}/)
  expect(readFileSync(join(__dirname, '../auth/LoginPage.tsx'), 'utf8')).toContain('<AuthLayout className="auth-scene--login">')
})
