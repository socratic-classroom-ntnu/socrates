import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// fb013：最終統整很長時，電腦版卡片曾凸出限高的對話欄、撐出整頁，左欄下面露出 :root 的深色底。
// #282 修改：卡片限高自己捲會在矮螢幕上把對話紀錄壓到一則都看不到，改成卡片接在對話後面、整欄一起捲。
// jsdom 量不到版面，這裡守住 solo.css 的規則。
const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8')
const phoneStart = css.indexOf('@media (max-width: 767px)')
const desktopStart = css.indexOf('@media not all and (max-width: 767px) {')
const desktopEnd = css.indexOf('\n}\n', desktopStart)
const desktop = css.slice(desktopStart, desktopEnd)

test('on desktop the conversation column scrolls as one once the final review card is in it', () => {
  expect(desktopStart).toBeGreaterThan(-1)
  expect(desktopStart).toBeLessThan(phoneStart)
  // 統整卡片也是 .solo-viewpoint：12/08 起情境確認卡共用同一條規則（viewpointCardFit.test.ts）
  expect(desktop).toContain('.solo-conversation:has(> .solo-viewpoint) { overflow-y: auto; }')
  // 對話紀錄不再自己捲，跟卡片一起由對話欄捲
  expect(desktop).toContain('.solo-conversation:has(> .solo-viewpoint) > .solo-timeline { flex: none; overflow: visible; }')
  // 對話欄仍限一個畫面高，整頁不會被撐長
  expect(css).toContain('.solo-conversation { display: flex; min-width: 0; max-height: calc(100vh - 60px);')
})

// 767～768px 之間（縮放、小數 DPR）min-width: 768px 和 max-width: 767px 都不成立，整頁又被撐長。
// 電腦版的條件要剛好是手機條件的反面，跟 SoloTimeline 的 onPhone() 用同一個字串。
test('the desktop rules start exactly where the phone rules stop', () => {
  const timeline = readFileSync(join(__dirname, 'SoloTimeline.tsx'), 'utf8')
  expect(timeline).toContain("const PHONE_QUERY = '(max-width: 767px)'")
  expect(css).not.toContain('@media (min-width: 768px)')
  expect(desktopStart).toBeGreaterThan(-1)
})

// 卡片停在標題時，跟對話欄一開頭一樣留出上內距，不要緊貼頂邊。
test('the card stops below the column top padding, not flush against it', () => {
  expect(css).toContain('padding: 28px 36px 24px; }')
  expect(css).toMatch(/\.solo-final \{[^}]*scroll-margin-top: 28px/)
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

// 手機的按鈕原本貼在畫面底部，統整比一個畫面長，內容被蓋到只剩半行標題。
test('on a phone the final card buttons follow its content instead of covering it', () => {
  expect(css.slice(phoneStart)).toContain('.solo-final .solo-viewpoint__actions { position: static; }')
})

// 同一句說明會出現在淺色卡片和深綠的整理列；整理列上用深字會跟底色一樣，完全看不見。
test('the note that no next scenario could be written is light on the dark bar', () => {
  const colours = [...css.matchAll(/([^{}]*)\{([^}]*)\}/g)]
    .filter(([, selector]) => selector.split(',').some(one => one.trim() === '.solo-review .solo-final__note'))
    .flatMap(([, , body]) => body.match(/(?<![-\w])color: [^;]+/g) ?? [])
  expect(colours.at(-1)).toBe('color: var(--ui-color-on-dark-soft)')
})
