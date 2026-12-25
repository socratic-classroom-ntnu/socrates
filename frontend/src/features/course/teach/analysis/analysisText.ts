import type { T } from '../transcript/transcriptText'

/** 決策因素的名字；後端新增了前端還沒有名字的因素時，顯示它的代碼，不會是空的。 */
export const factorName = (t: unknown, id: string): string => (t as T)(`analysis.factorNames.${id}`, { defaultValue: id })
