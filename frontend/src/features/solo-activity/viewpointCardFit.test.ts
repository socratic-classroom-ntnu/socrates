import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Fizzy 12/08：電腦版情境確認卡比照 #282，接在對話後面、整欄一起捲，只有一條捲軸。
// 語音模式的「回答蘇格拉底」狀態列在卡片下方、貼住對話欄底部，不再夾在對話和卡片中間。
// jsdom 量不到版面，這裡守住 solo.css 的規則。
const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8')
const desktopStart = css.indexOf('@media not all and (max-width: 767px) {')
const desktop = css.slice(desktopStart, css.indexOf('\n}\n', desktopStart))

test('on desktop the column scrolls as one once a viewpoint card (a scenario or the final one) is in it', () => {
  expect(desktop).toContain('.solo-conversation:has(> .solo-viewpoint) { overflow-y: auto; }')
  expect(desktop).toContain('.solo-conversation:has(> .solo-viewpoint) > .solo-timeline { flex: none; overflow: visible; }')
})

test('in voice mode the status bar stays at the bottom of the column, below the card', () => {
  expect(desktop).toMatch(/\.solo-conversation:has\(> \.solo-viewpoint\) > \.solo-composer--voice \{[^}]*position: sticky; bottom: 0;/)
  // 貼底時對話欄的下內距會留一條縫，卡片從狀態列下面露出來：內距改由狀態列自己留（18 + 24）
  expect(desktop).toContain('.solo-conversation:has(> .solo-viewpoint):has(> .solo-composer--voice) { padding-bottom: 0; }')
  expect(desktop).toMatch(/\.solo-conversation:has\(> \.solo-viewpoint\) > \.solo-composer--voice \{[^}]*padding-bottom: 42px;/)
})

test('the question above the card stops below the column top padding, like the final card', () => {
  expect(css).toMatch(/\.solo-viewpoint__ask \{[^}]*scroll-margin-top: 28px/)
})
