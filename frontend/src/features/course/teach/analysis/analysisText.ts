import type { T } from '../transcript/transcriptText'
import type { DecisionFactors } from './types'

/**
 * 立場與理由的名字換成老師的語言，只換畫面上的字：id、人數、原話和它的位置都不動。
 * 題庫的四語版本一直用；老師改看原文時，機器翻譯的換回原文。
 */
export function inTeachersLanguage(factors: DecisionFactors, machine: boolean): DecisionFactors {
  const read = (kind: 'stance' | 'reason', id: string | null, label: string | null) => {
    const found = factors.label_translations?.[`${kind}:${id}`]
    return found?.status === 'ready' && (machine || found.origin === 'bank') ? found.text : label
  }
  const reason = <R extends { factor_id: string; factor_label: string | null }>(item: R): R => ({ ...item, factor_label: read('reason', item.factor_id, item.factor_label) })
  const stance = <S extends { stance_id: string | null; stance_label: string | null }>(item: S): S => ({ ...item, stance_label: read('stance', item.stance_id, item.stance_label) })
  return {
    ...factors,
    factors: factors.factors.map(reason),
    stance_space: factors.stance_space.map(stance),
    stances: factors.stances.map(row => ({ ...stance(row), factors: row.factors.map(reason) })),
    students: factors.students.map(student => ({ ...student, scenarios: student.scenarios.map(scenario => ({ ...stance(scenario), factors: scenario.factors.map(reason) })) })),
  }
}

/**
 * 決策因素的名字。這一題有自己的理由清單時用清單上的名字，「其他」照介面語言；否則是通用分類，
 * 後端新增了前端還沒有名字的因素時顯示它的代碼，不會是空的。
 */
export function factorNamer(t: unknown, factors: DecisionFactors): (id: string) => string {
  const own = factors.taxonomy_source === 'activity' ? new Map(factors.factors.map(item => [item.factor_id, item.factor_label])) : null
  return id => (id === 'other' ? null : own?.get(id)) ?? (t as T)(`analysis.factorNames.${id}`, { defaultValue: id })
}
