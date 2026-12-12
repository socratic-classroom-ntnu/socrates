import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// iOS Safari 對 16px 以下的輸入框（下拉選單也算）會在點下去時放大頁面，選完不會縮回（跟 fb018 回饋視窗同一個原因）。
// 登入頁、加入頁的語言下拉原本是 14px。觸控裝置上改成 16px；電腦版維持設計稿的 14px。
// jsdom 量不到版面，也套不上 @media，這裡守住 CSS 規則。
const coarseBlock = (css: string) => {
  const start = css.indexOf('@media (pointer: coarse) {')
  if (start < 0) return ''
  return css.slice(start, css.indexOf('\n}\n', start))
}

test('on touch screens the sign-in language select is 16px, so iOS does not zoom in when it is tapped', () => {
  const css = readFileSync(join(__dirname, '../../styles/auth.css'), 'utf8')
  expect(coarseBlock(css)).toMatch(/\.language-switcher select \{[^}]*font-size: 16px/)
})

// 加入頁的語言下拉另外寫死 14px，選擇器更具體，要在同一個檔裡一起蓋過。
test('on touch screens the join page language select is 16px too', () => {
  const css = readFileSync(join(__dirname, '../../styles/join.css'), 'utf8')
  expect(coarseBlock(css)).toMatch(/\.join-page__header \.language-switcher--bare select \{[^}]*font-size: 16px/)
})
