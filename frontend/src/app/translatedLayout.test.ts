import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// 英文、西文的字比中文長、簡中的標點位置和繁中不同：這些版面曾在外語下壞掉。jsdom 量不到版面，這裡守住 CSS 規則。
const SRC = join(__dirname, '..')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8')
const phone = (css: string) => css.slice(css.indexOf('@media (max-width: 767px) {\n  .solo-dialogue'))
// 桌面版的規則分在幾個區塊裡
const desktop = (css: string) => [...css.matchAll(/@media not all and \(max-width: 767px\) \{\n([\s\S]*?)\n\}\n/g)].map(match => match[1]).join('\n')

describe('the font order follows the interface language', () => {
  const stack = (selector: string, name: string) => {
    const fonts = read('ui/fonts.css')
    const block = fonts.slice(fonts.indexOf(`${selector} {`)).split('}')[0]
    return new RegExp(`--font-text-${name}: '([^']+)'`).exec(block)?.[1]
  }

  test('Traditional Chinese keeps the TC fonts, Simplified Chinese puts the SC ones first', () => {
    expect([stack(':root', 'sans'), stack(':root', 'serif'), stack(':root', 'kai')]).toEqual(['Noto Sans TC', 'Noto Serif TC', 'LXGW WenKai TC'])
    expect([stack(':root:lang(zh-Hans)', 'sans'), stack(':root:lang(zh-Hans)', 'serif'), stack(':root:lang(zh-Hans)', 'kai')])
      .toEqual(['Noto Sans SC', 'Noto Serif SC', 'Kaiti SC'])
  })

  // TC／SC 的 Noto 把 ’ “ ” 畫成全形：英文、西文要先用拉丁字型
  test('English and Spanish draw apostrophes and quotes with a Latin font', () => {
    expect([stack(':root:lang(en), :root:lang(es)', 'sans'), stack(':root:lang(en), :root:lang(es)', 'serif')]).toEqual(['Noto Sans', 'Noto Serif'])
    expect(read('../index.html')).toContain('family=Noto+Serif:wght@600;900&')
  })

  test('no other stylesheet names a Chinese font of its own', () => {
    const named = (readdirSync(SRC, { recursive: true, encoding: 'utf8' }))
      .filter(path => path.endsWith('.css') && path !== join('ui', 'fonts.css'))
      .filter(path => /Noto (Sans|Serif) (TC|SC)\b|WenKai TC|PingFang TC|JhengHei/.test(read(path)))
    expect(named).toEqual([])
  })
})

test('the live table keeps the student and view columns on screen, and long labels wrap', () => {
  const css = read('styles/teacher-live.css')
  const sticky = '.live-table:is(:lang(en), :lang(es))'
  expect(css).toContain(`${sticky} :is(thead th:first-child, tbody th, .live-table__view) { position: sticky;`)
  expect(css).toContain(`${sticky} .live-table__view { right: 0; }`)
  // 固定欄的底色不能蓋掉需要留意那一列的警示色
  expect(css).toContain(`${sticky} tbody tr:not(.live-table__attention) {`)
  expect(css).toContain('.live-table:is(:lang(en), :lang(es)) :is(thead th, .live-cell, .tc-mark, .live-time) { white-space: normal; }')
})

test('the AI panel footer wraps instead of pushing the button out of the sidebar', () => {
  const css = read('features/course/bank/AiDraftPanel.module.css')
  expect(css).toMatch(/\n\.foot \{[^}]*flex-wrap: wrap;/)
  expect(css).toMatch(/\n\.grow \{[^}]*white-space: nowrap;/)
})

test('sidebar tabs and buttons stay on one line in longer languages', () => {
  const css = read('features/course/bank/QuestionSidebar.module.css')
  expect(css).toMatch(/\.tabs:is\(:lang\(en\), :lang\(es\)\) > \[role='tab'\] \{[^}]*white-space: nowrap;/)
  expect(css).toMatch(/\n\.cardFoot \{[^}]*flex-wrap: wrap;/)
  expect(css).toMatch(/\n\.use \{[^}]*white-space: nowrap;/)
  expect(read('styles/editor.css')).toContain('.segmented:is(:lang(en), :lang(es)) button { flex: 1 1 auto; }')
  // 短的那顆不能被長的那顆擠成兩行
  expect(read('styles/editor.css')).toContain('.segmented:is(:lang(en), :lang(es)) button:last-child { flex-shrink: 0; }')
  expect(read('styles/teach.css')).toContain('.activity-card__side:is(:lang(en), :lang(es)) { flex-basis: 300px; }')
  expect(read('features/solo-activity/materials/Materials.module.css')).toMatch(/\.searchInput \{[^}]*text-overflow: ellipsis;/)
})

test('summary cards give long labels a wider column and move whole buttons to the next line', () => {
  const rules = desktop(read('styles/solo.css'))
  expect(rules).toContain('.solo-viewpoint:is(:lang(en), :lang(es)) dl > div { grid-template-columns: 124px minmax(0, 1fr); }')
  expect(rules).toContain('.solo-final__actions:is(:lang(en), :lang(es)) { display: flex; flex-wrap: wrap; }')
  expect(rules).toContain('.solo-final__actions:is(:lang(en), :lang(es)) > * { white-space: nowrap; }')
})

// 手機上「Estudiante」比半個欄寬還長：兩個角色放不下時上下排。少了換行，溢出只會移到另一格
test('the sign-up role options stack instead of letting longer labels run out of their box', () => {
  const css = read('styles/auth.css')
  expect(css).toContain('.auth-role__options:is(:lang(en), :lang(es)) { flex-wrap: wrap; }')
  expect(css).toContain('.auth-role__option:is(:lang(en), :lang(es)) { min-width: max-content; }')
})

// 回饋圓鈕離右緣 28px、寬 56px；對話欄右內距 36 + 卡片外距 14 + 內距 24 只讓出 74px，差 10px
test('card buttons stay clear of the feedback button', () => {
  expect(desktop(read('styles/solo.css'))).toContain('.solo-conversation .solo-after__actions { padding-right: 14px; }')
})

test('on a phone the title takes two lines and a long scenario scrolls inside the board', () => {
  const rules = phone(read('styles/solo.css'))
  expect(rules).toContain('.solo-dialogue__course strong:is(:lang(en), :lang(es)) { display: -webkit-box;')
  expect(rules).toMatch(/\.solo-question__scenario \{ max-height: 36dvh; [^}]*overflow-y: auto;/)
  expect(rules.indexOf('.solo-question__scenario--folded { display: none; }')).toBeGreaterThan(rules.indexOf('.solo-question__scenario { max-height'))
})
