import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 確認想法卡、下一個情境等按鈕排在對話欄最底下，右下角的意見回饋按鈕曾蓋住「不太對，我想再說清楚」。
// solo.css 在沒有輸入區時替回饋按鈕留出高度；jsdom 量不到版面，這裡守住留白跟按鈕的實際大小、位置一致。
const css = readFileSync(join(__dirname, '../../styles/solo.css'), 'utf8')
const layer = readFileSync(join(__dirname, '../feedback/FeedbackLayer.tsx'), 'utf8')

test('the feedback button is still the size and offset solo.css leaves room for', () => {
  expect(layer).toMatch(/const size = phone \? 44 : 56/)
  expect(layer).toMatch(/useFloatingBottom\(phone \? 16 : 28,/)
})

test('without a composer the conversation keeps the feedback button clear on desktop and phone', () => {
  const rule = /\.solo-conversation:not\(:has\(> \.solo-composer\)\) \{ ([^}]+) \}/g
  const [desktop, phone] = [...css.matchAll(rule)].map(match => match[1])
  expect(desktop).toContain('padding-bottom: calc(28px + 56px + 12px + env(safe-area-inset-bottom))')
  expect(phone).toContain('margin-bottom: calc(16px + 44px + 12px + env(safe-area-inset-bottom))')
  expect(css.indexOf(phone)).toBeGreaterThan(css.indexOf('@media (max-width: 767px)'))
})
