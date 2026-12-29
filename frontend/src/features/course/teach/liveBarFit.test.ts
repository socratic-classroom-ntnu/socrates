import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 比例條的提示沒顯示時也佔位置：最後一段很窄時，置中的長提示曾把整頁撐寬、左右捲動。
// 整頁不該左右捲，只有學生名單表格可以。jsdom 量不到版面，這裡守住 CSS 規則。
const css = readFileSync(join(__dirname, '../../../styles/teacher-live.css'), 'utf8')

test('the bar tips stay inside the page', () => {
  expect(css).toMatch(/\.live-bar__hit::after \{[^}]*max-width: 220px;/)
  expect(css).not.toMatch(/\.live-bar__hit::after \{[^}]*white-space: nowrap/)
  expect(css).toContain('.live-bar__seg:first-child .live-bar__hit::after { left: 0; transform: none; }')
  expect(css).toContain('.live-bar__seg:last-child .live-bar__hit::after { right: 0; left: auto; transform: none; }')
})

test('the student table scrolls on its own', () => {
  expect(css).toContain('.live-table-wrap { overflow-x: auto;')
})
