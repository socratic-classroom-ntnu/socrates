import type { T } from '../transcript/transcriptText'
import type { DecisionFactors } from './types'

/**
 * 決策因素的名字。這一題有自己的理由清單時用清單上的名字，「其他」照介面語言；否則是通用分類，
 * 後端新增了前端還沒有名字的因素時顯示它的代碼，不會是空的。
 */
export function factorNamer(t: unknown, factors: DecisionFactors): (id: string) => string {
  const own = factors.taxonomy_source === 'activity' ? new Map(factors.factors.map(item => [item.factor_id, item.factor_label])) : null
  return id => (id === 'other' ? null : own?.get(id)) ?? (t as T)(`analysis.factorNames.${id}`, { defaultValue: id })
}
