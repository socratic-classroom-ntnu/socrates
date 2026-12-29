import { readdirSync, readFileSync } from 'node:fs'

// 連不上 Google 字型的網路（公司、學校、部分地區）曾讓整站空白幾十秒：字型樣式不能擋住畫面。
test('no stylesheet of the app waits for another site', () => {
  const css = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('.css'))
  expect(css.length).toBeGreaterThan(20)
  for (const path of css) expect({ path, external: /@import[^;]*\/\//.test(readFileSync(`src/${path}`, 'utf8')) }).toEqual({ path, external: false })
})

test('index.html loads the fonts without blocking the first paint', () => {
  const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html')
  expect(page.querySelectorAll('link[rel="stylesheet"][href*="//"], script[src*="//"]')).toHaveLength(0)
  const fonts = page.querySelector<HTMLLinkElement>('link[rel="preload"][as="style"]')
  expect(fonts?.getAttribute('onload')).toBe("this.onload=null;this.rel='stylesheet'")
  for (const family of ['Noto+Sans+TC', 'Noto+Sans+SC', 'LXGW+WenKai+TC', 'JetBrains+Mono', 'Arimo']) expect(fonts?.getAttribute('href')).toContain(`family=${family}`)
})
