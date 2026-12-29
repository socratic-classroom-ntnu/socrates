const HAN_MAX = 300
const OTHER_MAX = 1500
const HAN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/gu
const WORD = /(?:(?![\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u{20000}-\u{323af}])\p{L})+/gu

/**
 * 情境描述最多幾字：以漢字為主 300，否則 1500（同一段話的英文、西文字數是中文的三四倍）。
 * 只看文字本身，不看介面語言；一個漢字算一個詞，夾雜幾個外文字或漢字不會翻轉。
 * 規則由後端決定（course_management/contracts.py 的 scenario_limit），這裡照著算來顯示字數；
 * 兩邊都用 scenarioLimit.cases.json 測。
 */
export function scenarioLimit(text: string): number {
  const han = text.match(HAN)?.length ?? 0
  const words = text.match(WORD)?.length ?? 0
  return han > words ? HAN_MAX : OTHER_MAX
}

/** 字數跟後端（Python 的 len）一樣算字元，不算 UTF-16 單位 */
export const textLength = (text: string) => [...text].length
