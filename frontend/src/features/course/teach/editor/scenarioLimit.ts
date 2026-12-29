const HAN_MAX = 300
const OTHER_MAX = 1500
const HAN_TITLE_MAX = 40
const OTHER_TITLE_MAX = 100
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/gu
const WORD = /(?:(?![\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}])\p{L})+/gu

/**
 * 只看文字本身，不看介面語言；一個漢字算一個詞，夾雜幾個外文字或漢字不會翻轉。
 * 規則由後端決定（course_management/contracts.py 的 scenario_limit、title_limit），
 * 這裡照著算來顯示字數；兩邊都用 scenarioLimit.cases.json 測。
 */
export function mostlyHan(text: string): boolean {
  const han = text.match(HAN)?.length ?? 0
  const words = text.match(WORD)?.length ?? 0
  return han > words
}

/** 情境描述最多幾字：以漢字為主 300，否則 1500（同一段話的英文、西文字數是中文的三四倍）。 */
export const scenarioLimit = (text: string): number => mostlyHan(text) ? HAN_MAX : OTHER_MAX

/** 活動名稱、題目名稱最多幾字：以漢字為主 40，否則 100。 */
export const titleLimit = (text: string): number => mostlyHan(text) ? HAN_TITLE_MAX : OTHER_TITLE_MAX

/** 字數跟後端（Python 的 len）一樣算字元，不算 UTF-16 單位 */
export const textLength = (text: string) => [...text].length
