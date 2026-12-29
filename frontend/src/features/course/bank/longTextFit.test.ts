import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 題目、情境很長時：固定一個比原本大約兩倍的高度，放不下就在框裡用滾輪捲（jsdom 量不到版面，這裡守住 CSS 規則）
const read = (path: string) => readFileSync(join(__dirname, path), 'utf8')
const rule = (css: string, selector: string) => {
  const start = css.indexOf(`${selector} {`)
  expect(start).toBeGreaterThan(-1)
  return css.slice(start, css.indexOf('}', start))
}

test('AI 出題覆蓋確認的預覽：固定高度、捲得到後面，不截斷', () => {
  const body = rule(read('AiDraftPanel.module.css'), '.previewBody')
  expect(body).toContain('height: 128px;')
  expect(body).toContain('overflow-y: auto;')
  expect(body).not.toContain('line-clamp')
})

test('新增活動頁的情境描述：固定高度，放不下在欄位裡捲', () => {
  expect(read('../../../styles/editor.css')).toContain('.editor-page .editor-scenario__input { height: 232px; overflow-y: auto; }')
  expect(read('../teach/editor/ActivityEditorPage.tsx')).toMatch(/<textarea id="scenario" className=\{highlight \? 'editor-scenario__input editor-ai-filled' : 'editor-scenario__input'\}/)
})

test('個人題庫建立題目的情境描述：固定高度，放不下在欄位裡捲；編輯題目維持原本的 rows', () => {
  expect(read('BankItemDialog.module.css')).toContain('.field .scenarioCreate { height: 472px; overflow-y: auto; }')
  expect(read('BankItemDialog.tsx')).toContain('className={item ? filledClass : `${styles.scenarioCreate}')
})

test('題庫推薦卡片維持兩行（Figma 4-2）', () => {
  expect(rule(read('QuestionSidebar.module.css'), '.cardBody')).toContain('-webkit-line-clamp: 2;')
})

test('題庫列表與預覽的題目名稱：很長的單字在框裡斷行', () => {
  const css = read('BankListPreview.module.css')
  expect(rule(css, '\n.title')).toContain('overflow-wrap: anywhere;')
  expect(rule(css, '\n.rowTitle')).toContain('overflow-wrap: anywhere;')
})
