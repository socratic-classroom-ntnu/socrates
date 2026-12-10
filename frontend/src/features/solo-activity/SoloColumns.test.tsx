import { fireEvent, render, screen } from '@testing-library/react'
import { applyLocale } from '../../i18n'
import { BOARD_WIDTH_KEY, SoloColumns } from './SoloColumns'

function renderColumns(width = 1000) {
  const view = render(<SoloColumns board={<aside>board</aside>}><section>chat</section></SoloColumns>)
  const columns = view.container.firstElementChild as HTMLElement
  columns.getBoundingClientRect = () => ({ left: 100, width, top: 0, right: 100 + width, bottom: 800, height: 800, x: 100, y: 0, toJSON: () => ({}) })
  return { columns, divider: screen.getByRole('separator', { name: '調整情境欄寬度' }) }
}

// jsdom has no PointerEvent; without one fireEvent drops clientX and button.
class TestPointerEvent extends MouseEvent {
  pointerId: number
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 0
  }
}
beforeAll(() => { if (!('PointerEvent' in window)) Object.assign(window, { PointerEvent: TestPointerEvent }) })

beforeEach(async () => {
  await applyLocale('zh-Hant')
  window.localStorage.clear()
})

test('the divider sits between the board and the conversation and starts at 42%', () => {
  const { columns, divider } = renderColumns()
  expect([...columns.children].map((child) => child.textContent || child.getAttribute('role'))).toEqual(['board', 'separator', 'chat'])
  expect(divider).toHaveAttribute('aria-orientation', 'vertical')
  expect(divider).toHaveAttribute('aria-valuenow', '42')
  expect(divider).toHaveAttribute('title', '拖曳調整左右寬度，按兩下還原')
  expect(divider).toHaveAttribute('tabindex', '0')
  expect(columns.style.getPropertyValue('--solo-board-width')).toBe('')
})

test('dragging moves the line with the pointer and saves the width when let go', () => {
  const { columns, divider } = renderColumns()
  fireEvent.pointerDown(divider, { clientX: 520, pointerId: 1, button: 0 })
  fireEvent.pointerMove(divider, { clientX: 600, pointerId: 1 })
  expect(columns.style.getPropertyValue('--solo-board-width')).toBe('50%')
  expect(divider).toHaveAttribute('aria-valuenow', '50')
  expect(window.localStorage.getItem(BOARD_WIDTH_KEY)).toBeNull()
  fireEvent.pointerUp(divider, { clientX: 600, pointerId: 1 })
  expect(window.localStorage.getItem(BOARD_WIDTH_KEY)).toBe('50')
  fireEvent.pointerMove(divider, { clientX: 700, pointerId: 1 })
  expect(divider).toHaveAttribute('aria-valuenow', '50')
})

test('the board never gets narrower than 300px or wider than 55%', () => {
  const { divider } = renderColumns(1000)
  fireEvent.pointerDown(divider, { clientX: 520, pointerId: 1, button: 0 })
  fireEvent.pointerMove(divider, { clientX: 150, pointerId: 1 })
  expect(divider).toHaveAttribute('aria-valuenow', '30')
  fireEvent.pointerMove(divider, { clientX: 1000, pointerId: 1 })
  expect(divider).toHaveAttribute('aria-valuenow', '55')
  fireEvent.pointerUp(divider, { clientX: 1000, pointerId: 1 })
})

test('the arrow keys move the line two points at a time, within the limits, and save it', () => {
  const { columns, divider } = renderColumns(1000)
  fireEvent.keyDown(divider, { key: 'ArrowRight' })
  expect(divider).toHaveAttribute('aria-valuenow', '44')
  expect(columns.style.getPropertyValue('--solo-board-width')).toBe('44%')
  expect(window.localStorage.getItem(BOARD_WIDTH_KEY)).toBe('44')
  for (let i = 0; i < 10; i += 1) fireEvent.keyDown(divider, { key: 'ArrowRight' })
  expect(divider).toHaveAttribute('aria-valuenow', '55')
  for (let i = 0; i < 20; i += 1) fireEvent.keyDown(divider, { key: 'ArrowLeft' })
  expect(divider).toHaveAttribute('aria-valuenow', '30')
})

test('a double click puts the line back at 42% and forgets the saved width', () => {
  window.localStorage.setItem(BOARD_WIDTH_KEY, '50')
  const { columns, divider } = renderColumns()
  expect(divider).toHaveAttribute('aria-valuenow', '50')
  expect(columns.style.getPropertyValue('--solo-board-width')).toBe('50%')
  fireEvent.doubleClick(divider)
  expect(divider).toHaveAttribute('aria-valuenow', '42')
  expect(columns.style.getPropertyValue('--solo-board-width')).toBe('')
  expect(window.localStorage.getItem(BOARD_WIDTH_KEY)).toBeNull()
})

test.each(['abc', '', '90', '-5'])('a saved width of %p is ignored or kept inside the limits', (saved) => {
  window.localStorage.setItem(BOARD_WIDTH_KEY, saved)
  const { divider } = renderColumns()
  const now = Number(divider.getAttribute('aria-valuenow'))
  expect(now === 42 || now === 55 || now === 30).toBe(true)
  if (saved === '90') expect(now).toBe(55)
  if (saved === 'abc' || saved === '') expect(now).toBe(42)
})

test('a width saved on a wider screen is shown where the column really is, and the arrows move on from there', () => {
  // Saved as the 300px minimum of a 1000px screen; on a 768px screen 300px is 39%.
  window.localStorage.setItem(BOARD_WIDTH_KEY, '30')
  const { divider } = renderColumns(768)
  fireEvent(window, new Event('resize'))
  expect(divider).toHaveAttribute('aria-valuenow', '39')
  fireEvent.keyDown(divider, { key: 'ArrowRight' })
  expect(divider).toHaveAttribute('aria-valuenow', '41')
})
