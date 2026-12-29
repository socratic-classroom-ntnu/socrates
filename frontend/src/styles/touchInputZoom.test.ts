import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// iOS Safari 對 16px 以下的輸入框會自動放大頁面，關掉後不會縮回（fb018）。電腦版維持原本字級。
// jsdom 套不上 @media，這裡守住 CSS 規則：觸控裝置的那條要在原本的後面才蓋得過。
test.each([
  ['查一查的搜尋與追問', 'features/solo-activity/materials/Materials.module.css', '.searchInput', '15px'],
  ['首頁的課程代碼', 'styles/home.css', '.join-code__input', '15px'],
  ['我的練習的日期', 'features/course/practice/MyDialogues.module.css', '.dateField input', '14px'],
])('on touch screens %s is 16px, and unchanged on a computer', (_, file, selector, desktop) => {
  const css = readFileSync(join(__dirname, '..', file), 'utf8')
  const base = css.indexOf(`${selector} {`)
  expect(css.slice(base, css.indexOf('}', base))).toContain(`font-size: ${desktop}`)
  const touch = css.indexOf(`@media (pointer: coarse) {\n  ${selector} { font-size: 16px; }\n}`)
  expect(touch).toBeGreaterThan(base)
})
