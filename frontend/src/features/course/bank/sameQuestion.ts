import { shownScenario, shownTitle } from '../reading'

/**
 * 題庫的「完全相同」（題庫 1/3〈完全相同〉）：題目名稱和情境描述去掉頭尾空白後一字不差。
 * 後端存之前用 Python 的 str.strip()；這裡照它的空白字元清單，不用 String.prototype.trim()
 * （trim 會多去掉 U+FEFF，少去掉 \x1c–\x1f 和 U+0085）。
 * 第 2 份的「已帶入」、取代確認和第 3 份的試答紀錄也用這裡的函式。
 */
const PY_SPACE = '\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const OUTER_SPACE = new RegExp(`^[${PY_SPACE}]+|[${PY_SPACE}]+$`, 'g')

export function pyStrip(text: string): string {
  return text.replace(OUTER_SPACE, '')
}

export type QuestionText = { title: string; scenario: string }

export function sameQuestion(a: QuestionText, b: QuestionText): boolean {
  return pyStrip(a.title) === pyStrip(b.title) && pyStrip(a.scenario) === pyStrip(b.scenario)
}

/** `item`（題庫商店現在這個語言的題目）是不是老師題庫裡的 `mine`：跟原文或老師看到的譯文相同都算。 */
export function sameAsMine(mine: QuestionText & { translated_title?: string | null; translated_scenario?: string | null }, item: QuestionText): boolean {
  return sameQuestion(mine, item) || sameQuestion({ title: shownTitle(mine), scenario: shownScenario(mine) }, item)
}

type BankQuestion = QuestionText & { translated_title?: string | null; translated_scenario?: string | null; text_lang?: string | null }

/**
 * 「使用這題」帶進表單的兩欄：畫面上是什麼語言就帶什麼語言，整題照放、不截（超過上限由欄位提示）。
 * 兩欄要同一種語言：情境沒有譯文，或中文題名沒有外文譯文時，兩欄都帶原文。
 * 題名沒有譯文但本來就是外文的名稱（後端不給跟原文一樣的譯文）照常搭配情境的譯文。
 */
export function broughtIn(item: BankQuestion): QuestionText {
  const original = { title: item.title, scenario: item.scenario }
  if (!item.translated_scenario) return original
  if (!item.translated_title && !item.text_lang?.startsWith('zh') && /\p{Script=Han}/u.test(item.title)) return original
  return { title: shownTitle(item), scenario: item.translated_scenario }
}

/** 表單裡是不是已經帶入這題 */
export const isApplied = (form: QuestionText, item: BankQuestion) => sameQuestion(form, broughtIn(item))

/** 搜尋框：比對題目名稱和情境描述（原文和譯文都比），不分大小寫；空字串全部符合 */
export function matchesSearch(item: QuestionText & { translated_title?: string | null; translated_scenario?: string | null }, query: string): boolean {
  const needle = pyStrip(query).toLocaleLowerCase()
  if (!needle) return true
  return [item.title, item.scenario, item.translated_title, item.translated_scenario]
    .some(text => text?.toLocaleLowerCase().includes(needle))
}
