import { readdirSync, readFileSync } from 'node:fs'
import i18n from '../i18n'
import { FONT_DEADLINE_MS, FONT_FAMILIES, FONT_QUIET_MS, startFonts } from './fonts'

// 連不上 Google 字型的網路（公司、學校、部分地區）曾讓整站空白幾十秒：字型樣式不能擋住畫面。
test('no stylesheet of the app waits for another site', () => {
  const css = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(path => path.endsWith('.css'))
  expect(css.length).toBeGreaterThan(20)
  for (const path of css) expect({ path, external: /@import[^;]*\/\//.test(readFileSync(`src/${path}`, 'utf8')) }).toEqual({ path, external: false })
})

// 連「不擋畫面的 preload」也不行：字型樣式表很大，跟主程式搶頻寬。
test('index.html asks for no font before the app is on screen', () => {
  const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html')
  expect(page.querySelectorAll('link[rel="stylesheet"][href*="//"], link[rel="preload"], script[src*="//"]')).toHaveLength(0)
  expect(readFileSync('src/main.tsx', 'utf8')).toContain('startFonts()')
})

describe('startFonts', () => {
  const links = () => [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
  let stop = () => {}
  beforeEach(async () => {
    await i18n.changeLanguage('zh-Hant')
    document.head.innerHTML = ''
    jest.useFakeTimers()
  })
  afterEach(async () => {
    stop()
    jest.useRealTimers()
    Reflect.deleteProperty(navigator, 'connection')
    await i18n.changeLanguage('zh-Hant')
  })

  test('waits for the quiet time and applies the sheet only once it has arrived', () => {
    stop = startFonts()
    jest.advanceTimersByTime(FONT_QUIET_MS - 1)
    expect(links()).toHaveLength(0)
    jest.advanceTimersByTime(1)
    const [link] = links()
    expect(link.media).toBe('print')
    link.dispatchEvent(new Event('load'))
    expect(link.media).toBe('all')
    for (const family of ['Noto+Sans+TC', 'Noto+Serif+TC', 'LXGW+WenKai+TC', 'JetBrains+Mono', 'Arimo']) expect(link.href).toContain(`family=${family}`)
    expect(link.href).not.toMatch(/\+SC|family=Noto\+Sans:/)
    jest.advanceTimersByTime(FONT_DEADLINE_MS)
    expect(links()).toHaveLength(1)
  })

  test('switching language adds only the families not loaded yet', async () => {
    stop = startFonts()
    jest.advanceTimersByTime(FONT_QUIET_MS)
    await i18n.changeLanguage('en')
    expect(links()).toHaveLength(2)
    expect(links()[1].href).toContain('family=Noto+Sans:')
    expect(links()[1].href).not.toMatch(/Arimo|WenKai|\+TC/)
    await i18n.changeLanguage('es')
    expect(links()).toHaveLength(2)
  })

  test('each language asks for its own families', () => {
    expect(FONT_FAMILIES['zh-Hans'].join()).toMatch(/Noto\+Sans\+SC.*Noto\+Serif\+SC/)
    expect(FONT_FAMILIES['zh-Hans'].join()).not.toMatch(/\+TC/)
    expect(FONT_FAMILIES.en.join()).toContain('Noto+Serif:wght@600;900')
  })

  test.each([{ saveData: true }, { effectiveType: '2g' }])('loads no font with %o', connection => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection })
    stop = startFonts()
    jest.advanceTimersByTime(FONT_DEADLINE_MS)
    expect(links()).toHaveLength(0)
  })
})
