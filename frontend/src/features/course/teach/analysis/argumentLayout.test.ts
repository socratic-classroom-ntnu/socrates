import { LOCALES } from '../../../../i18n/locale'
import type zhHant from '../../../../i18n/locales/zh-Hant/teach'
import { resources } from '../../../../i18n/resources'
import { buildArgumentMap, HEIGHT, overlap, shorten, textWidth, touches, WIDTH } from './argumentLayout'
import type { DecisionFactors, Stance } from './types'

const STANCES: Stance[] = [{ id: 's1', label: '拉桿' }, { id: 's2', label: '不拉' }, { id: 's3', label: '看情況' }, { id: 's4', label: '交給別人' }, { id: 's5', label: '不知道' }, { id: 's6', label: '都可以' }]
const FACTORS = ['lives', 'agency', 'duty', 'consent', 'means', 'intent', 'role', 'blame', 'law', 'ties', 'uncertainty', 'fate', 'precedent', 'volunteer']
const text = { factorWidth: () => 100, corner: (label: string, count: number) => `${label} ${count} 人` }

/** [立場, 因素…] 一列是一位學生；人數照後端 class_counts 的算法。 */
function view(rows: [string | null, ...string[]][]): DecisionFactors {
  const students = rows.map(([stance, ...ids], index) => ({
    enrollment_id: `e-${index}`, display_name: `學生${index}`,
    scenarios: [{
      scenario_index: 0, current_position: '', stance_id: stance, stance_label: STANCES.find(item => item.id === stance)?.label ?? null, evidence_status: 'classified' as const,
      factors: ids.map(id => ({ factor_id: id, factor_label: null, sources: [{ message_id: `m-${index}`, quote: `${id} 的原話`, start: 0, end: 3, method: 'tutor' as const }] })),
    }],
  }))
  const stances = [...new Set(rows.map(([stance]) => stance))].map(stance => {
    const mine = rows.filter(row => row[0] === stance)
    const ids = [...new Set(mine.flatMap(([, ...rest]) => rest))]
    return {
      stance_id: stance, stance_label: STANCES.find(item => item.id === stance)?.label ?? null, student_count: mine.length,
      classified_count: mine.filter(row => row.length > 1).length,
      factors: ids.map(id => ({ factor_id: id, factor_label: null, student_count: mine.filter(row => row.includes(id)).length })),
    }
  })
  return { activity_id: 'a-1', revision_id: 'r-1', taxonomy_source: 'catalog', taxonomy_version: '2', factors: [], stance_space: [], stances, students }
}

const crowded = (stances: number) => view(Array.from({ length: 30 }, (_, i) =>
  [STANCES[i % stances].id, FACTORS[i % FACTORS.length], FACTORS[(i * 3 + 1) % FACTORS.length], FACTORS[(i * 5 + 2) % FACTORS.length]] as [string, ...string[]]))
const oneSided = (stance: string) => view(Array.from({ length: 30 }, (_, i) => [stance, FACTORS[i % 9], FACTORS[(i + 4) % 9]] as [string, ...string[]]))

test.each([1, 2, 3, 4, 5, 6])('%i stances: no dot or its name is under a stance label or outside the map', count => {
  const stances = STANCES.slice(0, count)
  for (const factors of [crowded(count), oneSided('s1'), oneSided(`s${count}`)]) {
    const map = buildArgumentMap(factors, stances, text)
    expect(map.corners).toHaveLength(count)
    for (const node of map.nodes) {
      const hit = map.corners.filter(corner => touches(node, corner.pill)).map(corner => corner.label)
      expect({ node: node.id, hit }).toEqual({ node: node.id, hit: [] })
      expect(node.x - node.half).toBeGreaterThanOrEqual(0)
      expect(node.x + node.half).toBeLessThanOrEqual(WIDTH)
      expect(node.y - node.r).toBeGreaterThanOrEqual(0)
      expect(node.y + node.r).toBeLessThanOrEqual(HEIGHT)
    }
  }
})

test('three stances: every dot stays inside the triangle', () => {
  for (const factors of [crowded(3), oneSided('s1'), oneSided('s2'), oneSided('s3')]) {
    const { corners, nodes } = buildArgumentMap(factors, STANCES.slice(0, 3), text)
    const side = (a: { x: number; y: number }, b: { x: number; y: number }, p: { x: number; y: number }) =>
      ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / Math.hypot(b.x - a.x, b.y - a.y)
    const [a, b, c] = corners
    for (const node of nodes) {
      const distances = [side(a, b, node), side(b, c, node), side(c, a, node)]
      const inward = Math.sign(side(a, b, c))
      expect(Math.min(...distances.map(distance => distance * inward))).toBeGreaterThanOrEqual(node.r - 1)
    }
  }
})

// 一班 22 人、14 個因素的分佈；名字寬度用四種語言真的文案
const CLASS: [string | null, ...string[]][] = [
  ['s1', 'lives', 'fairness'], ['s1', 'lives', 'duty'], ['s1', 'lives', 'fairness', 'ties'], ['s1', 'lives'], ['s1', 'duty', 'lives', 'role'], ['s1', 'lives', 'uncertainty'],
  ['s1', 'fairness', 'lives'], ['s1', 'lives', 'duty', 'fairness'], ['s1', 'lives', 'safety'], ['s2', 'agency', 'means', 'conscience'], ['s2', 'agency', 'means'], ['s2', 'consent', 'means'],
  ['s2', 'agency', 'conscience'], ['s2', 'consent', 'means', 'agency'], ['s2', 'means'], ['s2', 'agency', 'law', 'means'], ['s2', 'lives', 'agency'], ['s3', 'uncertainty', 'lives'],
  ['s3', 'uncertainty', 'consent'], ['s3', 'uncertainty', 'lives', 'law'], ['s3', 'consent', 'uncertainty', 'lives'], [null, 'fate', 'empathy'],
]
test.each(LOCALES)('%s: in a real class no dot covers another dot or its name', locale => {
  const names: Record<string, string> = (resources[locale].teach as unknown as typeof zhHant).analysis.factorNames
  for (const count of [2, 3, 4]) {
    const { nodes } = buildArgumentMap(view(CLASS.filter(([stance]) => count > 2 || stance !== 's3')), STANCES.slice(0, count), { ...text, factorWidth: id => textWidth(names[id], 13) + 6 })
    const covered = nodes.flatMap((a, i) => nodes.slice(i + 1).filter(b => overlap(a, b)).map(b => `${names[a.id]}/${names[b.id]}`))
    expect({ count, covered }).toEqual({ count, covered: [] })
  }
})

test.each(LOCALES)('%s: in a real class a factor most of one stance mentioned is nearest to that stance', locale => {
  const names: Record<string, string> = (resources[locale].teach as unknown as typeof zhHant).analysis.factorNames
  const { nodes, corners } = buildArgumentMap(view(CLASS), STANCES.slice(0, 3), { ...text, factorWidth: id => textWidth(names[id], 13) + 6 })
  const wrong = nodes.filter(node => node.byStance.some(part => part.stanceId !== null && part.count / node.count > 0.6)).filter(node => {
    const main = [...node.byStance].sort((a, b) => b.count - a.count)[0].stanceId
    return [...corners].sort((a, b) => Math.hypot(a.x - node.x, a.y - node.y) - Math.hypot(b.x - node.x, b.y - node.y))[0].stanceId !== main
  })
  expect(wrong.map(node => names[node.id])).toEqual([])
})

test('a dot sits nearer the stance whose students mention it', () => {
  const { nodes, corners } = buildArgumentMap(view([['s1', 'lives'], ['s1', 'lives'], ['s2', 'means'], ['s3', 'law']]), STANCES.slice(0, 3), text)
  const nearest = (id: string) => {
    const node = nodes.find(item => item.id === id)!
    return [...corners].sort((a, b) => Math.hypot(a.x - node.x, a.y - node.y) - Math.hypot(b.x - node.x, b.y - node.y))[0].stanceId
  }
  expect([nearest('lives'), nearest('means'), nearest('law')]).toEqual(['s1', 's2', 's3'])
})

test('counts come from the class counts; lines join factors one student mentioned together', () => {
  const map = buildArgumentMap(view([['s1', 'lives', 'duty'], ['s2', 'lives', 'duty'], [null, 'lives'], ['s1']]), STANCES.slice(0, 3), text)
  expect(map.confirmed).toBe(4)
  expect(map.classified).toBe(3)
  expect(map.nodes.map(node => [node.id, node.count])).toEqual([['lives', 3], ['duty', 2]])
  expect(map.nodes[0].byStance.map(part => part.stanceId)).toEqual(['s1', 's2', null])
  expect(map.edges).toEqual([{ a: 'duty', b: 'lives', count: 2, students: ['e-0', 'e-1'] }])
})

test('quotes matched by keyword only are in neither the counts nor the lines', () => {
  const factors = view([['s1', 'lives']])
  factors.students[0].scenarios[0].factors.push({ factor_id: 'law', factor_label: null, sources: [{ message_id: 'm-0', quote: '法律', start: 0, end: 2, method: 'rule' }] })
  const map = buildArgumentMap(factors, STANCES.slice(0, 3), text)
  expect(map.nodes.map(node => node.id)).toEqual(['lives'])
  expect(map.edges).toEqual([])
})

test('every stance the teacher set has a corner in the same order and colour, also with nobody in it', () => {
  const map = buildArgumentMap(view([['s2', 'means']]), STANCES.slice(0, 3), text)
  expect(map.corners.map(corner => [corner.label, corner.tone, corner.count])).toEqual([['拉桿', 0, 0], ['不拉', 1, 1], ['看情況', 2, 0]])
})

test('a long stance name is cut on the map only', () => {
  const label = '只有在所有當事人都同意而且沒有其他辦法的時候才拉'
  const map = buildArgumentMap(view([]), [{ id: 's1', label }], text)
  expect(map.corners[0].label).toBe(label)
  expect(map.corners[0].text).toMatch(/…/)
  expect(textWidth(shorten(label, 150, 15), 15)).toBeLessThanOrEqual(150)
})
