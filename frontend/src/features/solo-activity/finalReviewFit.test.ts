import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// fb013：最終統整很長時，電腦版卡片曾凸出限高的對話欄、撐出整頁，左欄下面露出 :root 的深色底。
// jsdom 量不到版面，這裡守住 solo.css 的三條規則：卡片在電腦版限高自己捲、手機版跟整欄一起捲、根元素鋪紙色。
const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8')
const phoneStart = css.indexOf('@media (max-width: 767px)')
const rules = (selector: string) => [...css.matchAll(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{ ([^}]+) \\}`, 'g'))]

test('on desktop the final review scrolls inside the conversation column instead of overflowing it', () => {
  const [desktop] = rules('.solo-conversation > .solo-final')
  expect(desktop.index).toBeLessThan(phoneStart)
  expect(desktop[1]).toContain('min-height: 0')
  expect(desktop[1]).toContain('max-height: calc((100vh - 72px) * .7)')
  expect(desktop[1]).toContain('overflow-y: auto')
  // 卡片的上限跟對話欄的限高是同一個畫面高
  expect(css).toContain('.solo-conversation { display: flex; min-width: 0; max-height: calc(100vh - 72px);')
})

test('on a phone the final review scrolls with the whole conversation', () => {
  const [, phone] = rules('.solo-conversation > .solo-final')
  expect(phone.index).toBeGreaterThan(phoneStart)
  expect(phone[1]).toContain('flex: none')
  expect(phone[1]).toContain('max-height: none')
  expect(phone[1]).toContain('overflow: visible')
})

test('the root element is painted in the dialogue paper colour, not only the body', () => {
  expect(css).toContain('html:has(.solo-dialogue) { background: var(--ui-classroom-paper-bg); }')
  expect(css).toContain('body:has(.solo-dialogue) { background: var(--ui-classroom-paper-bg); }')
})
