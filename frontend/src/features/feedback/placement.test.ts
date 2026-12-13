import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FAB_DESKTOP, GAP } from './placement'

// 意見回饋圓鈕固定在右下角，會壓住頁面最底下那排按鈕（題庫預覽的「收進我的題目」、學生名單的「下一頁」）。
// 外框用 --app-floating-clearance 在內容區底部留出圓鈕的位置；這個值要跟圓鈕實際佔的高度一致，
// 圓鈕變大、往上移卻沒改外框，按鈕又會被壓住。
test('the shell leaves room for the desktop feedback button at the bottom of the content', () => {
  const css = readFileSync(join(__dirname, '../../styles/app-shell.css'), 'utf8')
  const shell = css.match(/\.app-shell \{[^}]*--app-floating-clearance:\s*(\d+)px/)
  expect(shell).not.toBeNull()
  expect(Number(shell?.[1])).toBe(FAB_DESKTOP.base + FAB_DESKTOP.size + GAP)
  expect(css).toMatch(/\.app-shell__content \{[^}]*padding-bottom: var\(--app-floating-clearance\)/)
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
