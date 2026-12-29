import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 電腦版查一查有結果後一捲動，整頁跟著捲：頁首被捲走、左欄從畫面中間才開始、下方一大片空白。
// 查一查的隱藏 label 是 position: absolute，左欄自己捲動卻不是定位基準，label 以
// .solo-dialogue__columns 為基準、跳出左欄的裁切，停在捲動內容的原位，把整頁撐高。
// jsdom 量不到版面，這裡守住 solo.css 的規則：兩個會自己捲動的欄都是定位基準。
const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8')

test('both scrolling columns contain their absolutely positioned descendants', () => {
  expect(css).toContain('.solo-question, .solo-conversation { position: relative; }')
})

test('the columns keep their own scroll range of one screen', () => {
  expect(css).toMatch(/\.solo-question \{[^}]*max-height: calc\(100vh - 60px\);[^}]*overflow-y: auto;/)
  expect(css).toMatch(/\.solo-conversation \{[^}]*max-height: calc\(100vh - 60px\);/)
})
