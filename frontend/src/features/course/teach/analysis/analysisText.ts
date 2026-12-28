import type { T } from '../transcript/transcriptText'
import type { DecisionFactors } from './types'

/**
 * 立場與理由的名字換成老師的語言，只換畫面上的字：id、人數、原話和它的位置都不動。
 * 題庫的四語版本一直用；機器翻譯的只在老師打開譯文時用。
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

/** 機器翻譯的名字和原文，照老師設定的順序。 */
export function machineLabels(factors: DecisionFactors): { key: string; original: string; text: string }[] {
  const written = [
    ...factors.stance_space.map(item => ({ key: `stance:${item.stance_id}`, original: item.stance_label })),
    ...factors.factors.map(item => ({ key: `reason:${item.factor_id}`, original: item.factor_label ?? '' })),
  ]
  return written.flatMap(item => {
    const found = factors.label_translations?.[item.key]
    return found?.status === 'ready' && found.origin === 'ai' ? [{ ...item, text: found.text }] : []
  })
}

/**
 * 決策因素的名字。這一題有自己的理由清單時用清單上的名字，「其他」照介面語言；否則是通用分類，
 * 後端新增了前端還沒有名字的因素時顯示它的代碼，不會是空的。
 */
export function factorNamer(t: unknown, factors: DecisionFactors): (id: string) => string {
  const own = factors.taxonomy_source === 'activity' ? new Map(factors.factors.map(item => [item.factor_id, item.factor_label])) : null
  return id => (id === 'other' ? null : own?.get(id)) ?? (t as T)(`analysis.factorNames.${id}`, { defaultValue: id })
}
