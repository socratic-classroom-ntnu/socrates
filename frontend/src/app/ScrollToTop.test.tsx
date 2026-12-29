import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ScrollToTop } from './ScrollToTop'

// iPhone Safari：登入頁被鍵盤往上推，登入後首頁沿用那個捲動位置，一開始就停在很下面。
let resize: Set<() => void>
const scrollTo = jest.fn()

beforeEach(() => {
  jest.useFakeTimers()
  resize = new Set()
  scrollTo.mockClear()
  Object.defineProperty(window, 'scrollTo', { configurable: true, value: scrollTo })
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: {
    addEventListener: (_: string, listener: () => void) => { resize.add(listener) },
    removeEventListener: (_: string, listener: () => void) => { resize.delete(listener) },
  } })
})
afterEach(() => {
  jest.useRealTimers()
  Reflect.deleteProperty(window, 'visualViewport')
})

function Page() {
  const navigate = useNavigate()
  return <>
    <button onClick={() => navigate('/', { replace: true })}>signed in</button>
    <button onClick={() => navigate('/login?mode=register')}>same page</button>
    <button onClick={() => navigate(-1)}>back</button>
    <input aria-label="field" />
  </>
}
const show = () => render(<MemoryRouter initialEntries={['/courses', '/login']}><ScrollToTop /><Page /></MemoryRouter>)
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const keyboardMoves = () => act(() => { [...resize].forEach(listener => listener()) })

test('the app has it', () => {
  expect(readFileSync(join(__dirname, '../App.tsx'), 'utf8')).toContain('<ScrollToTop />')
})

test('the page after signing in starts at the top, also once the keyboard has slid away', () => {
  show()
  expect(scrollTo).not.toHaveBeenCalled()
  click('signed in')
  expect(scrollTo).toHaveBeenCalledTimes(1)
  expect(scrollTo).toHaveBeenLastCalledWith(0, 0)
  keyboardMoves()
  expect(scrollTo).toHaveBeenCalledTimes(2)
  act(() => { jest.advanceTimersByTime(1000) })
  keyboardMoves()
  expect(scrollTo).toHaveBeenCalledTimes(2)
})

test('it lets go as soon as the page is touched, and while something is being typed into', () => {
  show()
  click('signed in')
  screen.getByLabelText('field').focus()
  keyboardMoves()
  expect(scrollTo).toHaveBeenCalledTimes(1)
  screen.getByLabelText('field').blur()
  fireEvent.touchStart(window)
  keyboardMoves()
  expect(scrollTo).toHaveBeenCalledTimes(1)
})

test('back keeps the scroll the browser restores, and so does a change within the page', () => {
  show()
  click('same page')
  click('back')
  click('back')
  expect(scrollTo).not.toHaveBeenCalled()
})

// 我的練習：上一頁時清單要重新讀，頁面先變短，瀏覽器還原不了捲動位置就停在頂端
describe('going back to a page that is still loading', () => {
  let grew: () => void
  const observer = globalThis.ResizeObserver
  let height = 0
  beforeEach(() => {
    globalThis.ResizeObserver = class { constructor(callback: () => void) { grew = callback } observe() {} unobserve() {} disconnect() { grew = () => {} } } as unknown as typeof ResizeObserver
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, get: () => height })
  })
  afterEach(() => {
    globalThis.ResizeObserver = observer
    Reflect.deleteProperty(document.documentElement, 'scrollHeight')
    Object.defineProperty(window, 'scrollY', { configurable: true, value: 0 })
  })
  const scrolled = (top: number) => {
    Object.defineProperty(window, 'scrollY', { configurable: true, value: top })
    fireEvent.scroll(window)
  }
  function leaveAndReturn() {
    height = 5000
    render(<MemoryRouter initialEntries={['/my-dialogues']}><ScrollToTop /><Open /></MemoryRouter>)
    scrolled(2254)
    click('open')
    height = window.innerHeight
    scrolled(0)
    scrollTo.mockClear()
    click('back')
    scrolled(0)
  }
  function Open() {
    const navigate = useNavigate()
    return <><button onClick={() => navigate('/dialogue')}>open</button><button onClick={() => navigate(-1)}>back</button></>
  }

  test('it returns to where it was once the list is there again', () => {
    leaveAndReturn()
    grew()
    expect(scrollTo).not.toHaveBeenCalled()
    height = 5000
    grew()
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith(0, 2254)
    grew()
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  test('unless the student has already started to use the page', () => {
    leaveAndReturn()
    fireEvent.touchStart(window)
    height = 5000
    grew()
    expect(scrollTo).not.toHaveBeenCalled()
  })
})
