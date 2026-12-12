/**
 * 題庫的「完全相同」（題庫 1/3〈完全相同〉）：題目名稱和情境描述去掉頭尾空白後一字不差。
 * 後端存之前用 Python 的 str.strip()；這裡照它的空白字元清單，不用 String.prototype.trim()
 * （trim 會多去掉 U+FEFF，少去掉 \x1c–\x1f 和 U+0085）。
 * 第 2 份的「已帶入」、取代確認和第 3 份的試答紀錄也用這裡的函式。
 */
import { LIMITS } from '../teach/editor/editorState'

const PY_SPACE = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const OUTER_SPACE = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g')

export function pyStrip(text: string): string {
  return text.replace(OUTER_SPACE, '')
}

export type QuestionText = { title: string; scenario: string }

export function sameQuestion(a: QuestionText, b: QuestionText): boolean {
  return pyStrip(a.title) === pyStrip(b.title) && pyStrip(a.scenario) === pyStrip(b.scenario)
}

/** 帶進新增活動頁的樣子：兩欄各截到活動的上限（題庫 2/3 帶入） */
export function clipQuestion(question: QuestionText): QuestionText {
  return { title: question.title.slice(0, LIMITS.title), scenario: question.scenario.slice(0, LIMITS.scenario) }
}

/**
 * 表單裡是不是已經帶入這題：跟帶入時一樣先截過再比，超過上限的題目帶入後才會顯示「已帶入」，
 * 不會每按一次都問要不要取代（#289 review）。
 */
export function isApplied(form: QuestionText, question: QuestionText): boolean {
  return sameQuestion(form, clipQuestion(question))
}

/** 搜尋框：比對題目名稱和情境描述，不分大小寫；空字串全部符合 */
export function matchesSearch(item: QuestionText, query: string): boolean {
  const needle = pyStrip(query).toLocaleLowerCase()
  if (!needle) return true
  return item.title.toLocaleLowerCase().includes(needle) || item.scenario.toLocaleLowerCase().includes(needle)
}
