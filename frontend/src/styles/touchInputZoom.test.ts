import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// iOS Safari 對 16px 以下的輸入框會自動放大頁面，關掉後不會縮回（fb018）。電腦版維持原本字級。
// jsdom 套不上 @media，這裡守住 CSS 規則：觸控裝置的那條要在原本的後面才蓋得過。
const squash = (css: string) => css.replace(/\s+/g, ' ').replace(/ ?([{,]) ?/g, '$1')

test.each([
  ['查一查的搜尋與追問', 'features/solo-activity/materials/Materials.module.css', '.searchInput', '15px'],
  ['首頁的課程代碼', 'styles/home.css', '.join-code__input', '15px'],
  ['我的練習的日期', 'features/course/practice/MyDialogues.module.css', '.dateField input', '14px'],
  ['個人設定的使用者名稱', 'features/account/AccountSettingsPage.module.css', '.nameInput', '14px'],
  ['活動資料的網址', 'features/course/teach/editor/MaterialsCard.module.css', '.url', '15px'],
  ['多語版本', 'features/course/translations/TranslationsCard.module.css', '.field input, .field textarea', '15px'],
  ['AI 連線的金鑰', 'features/ai-settings/AIConnection.module.css', '.input', '15px'],
  ['AI 連線的模型搜尋', 'features/ai-settings/AIConnection.module.css', '.select > div > input', '14px'],
  ['下拉選單的搜尋', 'ui/Select/Select.module.css', '.search', '14px'],
  ['題庫 AI 草稿', 'features/course/bank/AiDraftPanel.module.css', '.composerText, .composerUrl', '13px'],
  ['題庫的搜尋', 'features/course/bank/BankPage.module.css', '.search', '14px'],
  ['學生名單的搜尋', 'features/course/teach/CourseStudentsPanel.module.css', '.search', '14px'],
  ['後台的欄位', 'features/admin/Admin.module.css', '.input', '15px'],
  ['後台的模型名稱', 'features/admin/Admin.module.css', '.panel input.mono', '15px'],
  ['活動編輯的立場選項', 'styles/editor.css', '.editor-option input', '15px'],
  ['活動編輯的追問', 'styles/editor.css', '.editor-followup textarea', '15px'],
  ['建立課程', 'styles/teacher-dashboard.css', '.course-create input', '15px'],
])('on touch screens %s is 16px, and unchanged on a computer', (_, file, selector, desktop) => {
  const css = squash(readFileSync(join(__dirname, '..', file), 'utf8'))
  const base = css.indexOf(` ${squash(selector)}{`)
  expect(base).toBeGreaterThan(-1)
  expect(css.slice(base, css.indexOf('}', base))).toMatch(new RegExp(`font-size: ?${desktop}`))
  expect(css.indexOf(`@media (pointer: coarse){${squash(selector)}{font-size: 16px; }`)).toBeGreaterThan(base)
})

// 這些的字級來自外層的標籤（14px）或變數，原本的規則裡看不到數字
test.each([
  ['舊版老師頁', 'styles/teacher-dashboard.css', '.teacher-desk input,.teacher-desk select,.teacher-desk textarea,.sc-classroom select'],
  ['舊版教室頁', 'styles/style.css', '.sc-home input,.sc-home textarea,.sc-home select,.sc-classroom input,.sc-classroom textarea,.sc-auth input'],
  ['出題表單', 'features/authoring/activity-form/activity-form.css', '.activity-form-limit .activity-form-input'],
])('on touch screens the fields of %s are 16px too', (_, file, selector) => {
  const css = squash(readFileSync(join(__dirname, '..', file), 'utf8'))
  const first = selector.split(',')[0]
  const base = css.indexOf(first)
  const touch = css.indexOf(`${selector}{font-size: 16px;`)
  expect(touch).toBeGreaterThan(base)
  expect(css.lastIndexOf('@media (pointer: coarse){', touch)).toBeGreaterThan(css.lastIndexOf('}', touch))
})
