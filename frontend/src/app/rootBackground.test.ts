import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 頁面上的東西凸出外框時（例如後台的下拉選單往下開、把頁面撐長），露出來的是 html 的底色。
// 以前 :root 是深色 #111017，淺色頁面下面就會出現黑塊；現在 html 跟淺色頁面同色。
// jsdom 量不到版面，這裡守住 styles.css 的規則。
const css = readFileSync(join(__dirname, '../styles.css'), 'utf8')
const root = css.match(/:root \{[^}]*\}/)?.[0] ?? ''

test('the root element is painted in the light page colour, so anything poking out of a page shows no dark block', () => {
  expect(root).toContain('background:var(--ui-color-bg);')
  expect(root).not.toContain('#111017')
})

// 示範頁（DemoSurface）沒有自己的底色，靠舊版 body 的深色漸層。body 只有內容那麼高：出題表單只有一條示範橫幅
// 在文件流裡，其餘是半透明遮罩，後面會透出 html。html 改成淺色後，外框至少要一個畫面高，body 的深色才蓋得滿。
test('the demo pages fill the screen, so the dark backdrop reaches the bottom', () => {
  expect(css).toMatch(/\.sc-demo-surface \{[^}]*min-height:\s*100dvh/)
})
