import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// fb013：最終統整很長時，電腦版卡片曾凸出限高的對話欄、撐出整頁，左欄下面露出 :root 的深色底。
// #282 修改：卡片限高自己捲會在矮螢幕上把對話紀錄壓到一則都看不到，改成卡片接在對話後面、整欄一起捲。
// jsdom 量不到版面，這裡守住 solo.css 的規則。
const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8')
const phoneStart = css.indexOf('@media (max-width: 767px)')
const desktopStart = css.indexOf('@media (min-width: 768px) {')
const desktopEnd = css.indexOf('\n}\n', desktopStart)
const desktop = css.slice(desktopStart, desktopEnd)

test('on desktop the conversation column scrolls as one once the final review card is in it', () => {
  expect(desktopStart).toBeGreaterThan(-1)
  expect(desktopStart).toBeLessThan(phoneStart)
  expect(desktop).toContain('.solo-conversation:has(> .solo-final) { overflow-y: auto; }')
  // 對話紀錄不再自己捲，跟卡片一起由對話欄捲
  expect(desktop).toContain('.solo-conversation:has(> .solo-final) > .solo-timeline { flex: none; overflow: visible; }')
  // 對話欄仍限一個畫面高，整頁不會被撐長
  expect(css).toContain('.solo-conversation { display: flex; min-width: 0; max-height: calc(100vh - 72px);')
})

test('the final review card no longer has a height of its own or a scrollbar of its own', () => {
  expect(css).toContain('.solo-conversation > .solo-final { flex: none; }')
  expect(css).not.toMatch(/\.solo-final \{[^}]*max-height/)
  expect(css).not.toMatch(/\.solo-final \{[^}]*overflow/)
})

test('the bottom of the column leaves room for the feedback button when there is no answer box', () => {
  expect(css).toContain('.solo-conversation:not(:has(> .solo-composer)) { padding-bottom: calc(28px + 56px + 12px + env(safe-area-inset-bottom)); }')
})

test('the root element is painted in the dialogue paper colour, not only the body', () => {
  expect(css).toContain('html:has(.solo-dialogue) { background: var(--ui-classroom-paper-bg); }')
  expect(css).toContain('body:has(.solo-dialogue) { background: var(--ui-classroom-paper-bg); }')
})
