import type { DecisionFactors, Stance } from './types'

/**
 * 論點分佈（立場三角）：一個點＝一個決策因素，不是一位學生。
 *
 * - 點的大小＝提到這個因素的人數，直接用後端的 stances[].factors：只算第一個情境、每人每個因素算一次、只算導師標記。
 * - 點的位置＝講它的人的立場比例：落在各立場角依人數加權的平均位置；還沒歸立場的人拉向中心。
 * - 連線＝同一位學生在第一個情境同時提到這兩個因素（導師標記的原話，和人數同一個範圍）。
 */
export const WIDTH = 720
export const HEIGHT = 480
const PAD = 14
const PILL_HEIGHT = 30
/** 目標位置往中心收的比例（1＝貼在角上）。 */
const PULL = 0.66
/** 點和下方名字之間的距離，畫面與避讓共用同一個數字。 */
export const LABEL_BASELINE = 16
const LABEL_BOTTOM = LABEL_BASELINE + 5

/** 一個立場（或 null：還沒歸立場）提到這個因素的人數。 */
export type StanceCount = { stanceId: string | null; tone: number | null; count: number }
/** 一句原話，和它在對話裡的位置（譯文照位置找）。 */
export type Said = Pick<DecisionFactors['students'][number]['scenarios'][number]['factors'][number]['sources'][number], 'message_id' | 'quote' | 'start' | 'end'>
export type ArgumentQuote = { enrollmentId: string; stanceId: string | null; quotes: Said[] }

/** 同一句話只列一次。 */
export const distinct = (quotes: Said[]) => quotes.filter((said, index) => quotes.findIndex(other => other.quote === said.quote) === index)
export type ArgumentNode = {
  id: string
  count: number
  byStance: StanceCount[]
  x: number
  y: number
  r: number
  /** 點連同名字的半寬：避讓用。 */
  half: number
  quotes: ArgumentQuote[]
}
/** students：同時提到這兩個因素的學生，人數就是名單的長度。 */
export type ArgumentEdge = { a: string; b: string; count: number; students: string[] }
export type Box = { x: number; y: number; width: number; height: number }
export type Corner = { stanceId: string; label: string; tone: number; count: number; classified: number; x: number; y: number; text: string; pill: Box }
export type ArgumentMapModel = {
  nodes: ArgumentNode[]
  edges: ArgumentEdge[]
  corners: Corner[]
  /** 第一個情境已確認、但還沒歸到任何立場的人。 */
  unplaced: { count: number; classified: number }
  /** 第一個情境已確認、放進統計的人數，和其中導師有標記因素的人數。 */
  confirmed: number
  classified: number
}

export const radius = (count: number) => 9 + 7 * Math.sqrt(count)

/** 估計文字寬度：中日韓字一格，其他約半格多一點。 */
export const textWidth = (text: string, size: number) =>
  Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? size : size * 0.61), 0)

/** 太長的立場名在圖上截短；完整名稱在圖例、右側和提示裡。 */
export function shorten(text: string, max: number, size: number): string {
  if (textWidth(text, size) <= max) return text
  let kept = ''
  for (const char of text) {
    if (textWidth(`${kept}${char}…`, size) > max) break
    kept += char
  }
  return `${kept.trimEnd()}…`
}

/** 立場的角：1 個在中間、2 個左右、3 個是三角形（第一個左下、第二個右下、第三個在上）；更多就排成一圈。 */
export function cornerPoints(n: number): { x: number; y: number }[] {
  const cx = WIDTH / 2, cy = HEIGHT / 2 + 10
  if (n <= 0) return []
  if (n === 1) return [{ x: cx, y: cy }]
  if (n === 2) return [{ x: WIDTH * 0.2, y: cy }, { x: WIDTH * 0.8, y: cy }]
  if (n === 3) return [{ x: WIDTH * 0.07, y: HEIGHT * 0.88 }, { x: WIDTH * 0.93, y: HEIGHT * 0.88 }, { x: cx, y: HEIGHT * 0.09 }]
  return Array.from({ length: n }, (_, i) => {
    const angle = Math.PI / 2 + (i * 2 * Math.PI) / n
    return { x: cx - WIDTH * 0.4 * Math.cos(angle), y: HEIGHT / 2 + HEIGHT * 0.42 * Math.sin(angle) }
  })
}

/** 立場標籤的位置：三個立場在角的外側；一、二個立場排在圖的最上面；更多就放在角上。 */
function pillBox(n: number, point: { x: number; y: number }, width: number): Box {
  const x = Math.max(4, Math.min(WIDTH - 4 - width, point.x - width / 2))
  const y = n <= 2 ? 6 : n === 3 ? (point.y < HEIGHT / 2 ? 6 : HEIGHT - 6 - PILL_HEIGHT) : Math.max(6, Math.min(HEIGHT - 6 - PILL_HEIGHT, point.y - PILL_HEIGHT / 2))
  return { x, y, width, height: PILL_HEIGHT }
}

export function buildArgumentMap(factors: DecisionFactors, stances: Stance[], text: {
  factorWidth(id: string): number
  /** 角上標籤的字（立場名可能已截短）。 */
  corner(label: string, count: number): string
}): ArgumentMapModel {
  const rows = new Map(factors.stances.map(row => [row.stance_id, row]))
  // 老師設定的立場全部都有角（0 人也有），順序與顏色才不會隨作答人數跳動；統計裡多出來的立場接在後面
  const known: Stance[] = [...stances, ...factors.stances.flatMap(row =>
    row.stance_id !== null && !stances.some(stance => stance.id === row.stance_id) ? [{ id: row.stance_id, label: row.stance_label ?? row.stance_id }] : [])]
  const points = cornerPoints(known.length)
  const corners: Corner[] = known.map((stance, i) => {
    const row = rows.get(stance.id)
    const label = row?.stance_label ?? stance.label
    const count = row?.student_count ?? 0
    const shown = text.corner(shorten(label, 150, 15), count)
    return { stanceId: stance.id, label, tone: i, count, classified: row?.classified_count ?? 0, ...points[i], text: shown, pill: pillBox(known.length, points[i], textWidth(shown, 15) + 28) }
  })
  const cornerOf = new Map(corners.map(corner => [corner.stanceId, corner]))
  const center = corners.length >= 3
    ? { x: corners.reduce((sum, c) => sum + c.x, 0) / corners.length, y: corners.reduce((sum, c) => sum + c.y, 0) / corners.length }
    : { x: WIDTH / 2, y: HEIGHT / 2 + 10 }

  const counts = new Map<string, StanceCount[]>()
  for (const row of factors.stances) {
    const tone = row.stance_id === null ? null : cornerOf.get(row.stance_id)?.tone ?? null
    for (const factor of row.factors) {
      if (factor.student_count <= 0) continue
      counts.set(factor.factor_id, [...(counts.get(factor.factor_id) ?? []), { stanceId: row.stance_id, tone, count: factor.student_count }])
    }
  }
  for (const list of counts.values()) list.sort((a, b) => (a.tone ?? Infinity) - (b.tone ?? Infinity))

  // 原話與連線：第一個情境、導師標記（method = tutor），和人數同一個範圍
  const quotes = new Map<string, ArgumentQuote[]>()
  const pairs = new Map<string, string[]>()
  for (const student of factors.students) {
    const first = student.scenarios.find(scenario => scenario.scenario_index === 0)
    if (!first) continue
    const said = first.factors
      .map(factor => ({ id: factor.factor_id, quotes: distinct(factor.sources.filter(source => source.method === 'tutor')) }))
      .filter(item => item.quotes.length > 0 && counts.has(item.id))
      .sort((a, b) => a.id.localeCompare(b.id))
    for (const item of said) {
      quotes.set(item.id, [...(quotes.get(item.id) ?? []), { enrollmentId: student.enrollment_id, stanceId: first.stance_id, quotes: item.quotes }])
    }
    said.forEach((a, i) => said.slice(i + 1).forEach(b => {
      const key = `${a.id}|${b.id}`
      pairs.set(key, [...(pairs.get(key) ?? []), student.enrollment_id])
    }))
  }

  const start = [...counts.entries()]
    .map(([id, byStance]) => ({ id, byStance, count: byStance.reduce((sum, item) => sum + item.count, 0) }))
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
    .map(({ id, byStance, count }) => {
      const at = (stanceId: string | null) => (stanceId !== null && cornerOf.get(stanceId)) || center
      const wx = byStance.reduce((sum, item) => sum + at(item.stanceId).x * item.count, 0) / count
      const wy = byStance.reduce((sum, item) => sum + at(item.stanceId).y * item.count, 0) / count
      const tx = center.x + (wx - center.x) * PULL, ty = center.y + (wy - center.y) * PULL
      const r = radius(count)
      return { id, count, byStance, tx, ty, x: tx, y: ty, r, half: Math.max(r, text.factorWidth(id) / 2) + 3, quotes: quotes.get(id) ?? [] }
    })
  const nodes = arrange(start, corners)

  return {
    nodes: nodes.map(({ id, count, byStance, x, y, r, half, quotes: said }) => ({ id, count, byStance, x, y, r, half, quotes: said })),
    edges: [...pairs.entries()].map(([key, together]) => { const [a, b] = key.split('|'); return { a, b, count: together.length, students: together } }),
    corners,
    unplaced: { count: rows.get(null)?.student_count ?? 0, classified: rows.get(null)?.classified_count ?? 0 },
    confirmed: factors.stances.reduce((sum, row) => sum + row.student_count, 0),
    classified: factors.stances.reduce((sum, row) => sum + row.classified_count, 0),
  }
}

type Placed = { x: number; y: number; tx: number; ty: number; r: number; half: number }
const top = (node: Pick<Placed, 'y' | 'r'>) => node.y - node.r - 3
const bottom = (node: Pick<Placed, 'y' | 'r'>) => node.y + node.r + LABEL_BOTTOM

/** 點連同名字佔的範圍，有沒有碰到立場標籤。 */
export function touches(node: Pick<Placed, 'x' | 'y' | 'r' | 'half'>, box: Box): boolean {
  return node.x + node.half > box.x && node.x - node.half < box.x + box.width && bottom(node) > box.y && top(node) < box.y + box.height
}

type Shape = Pick<Placed, 'x' | 'y' | 'r' | 'half'>
type Hit = { across: number; down: number }

/**
 * 兩個點互相蓋住最多的那一塊有多寬、多高；沒碰到就是 null。一個點佔兩塊：圓，和下面那行名字，
 * 分開算才不會把名字上方兩側的空白也當成佔用。排版會呼叫幾十萬次，所以先擋掉離得遠的。
 */
export function overlap(a: Shape, b: Shape): Hit | null {
  const dx = Math.abs(b.x - a.x)
  if (dx >= Math.max(a.r + 3, a.half) + Math.max(b.r + 3, b.half) || top(a) >= bottom(b) || top(b) >= bottom(a)) return null
  let worst: Hit | null = null
  const check = (halfA: number, topA: number, bottomA: number, halfB: number, topB: number, bottomB: number) => {
    const across = halfA + halfB - dx, down = Math.min(bottomA, bottomB) - Math.max(topA, topB)
    if (across > 0 && down > 0 && (worst === null || Math.min(across, down) > Math.min(worst.across, worst.down))) worst = { across, down }
  }
  const nameA = a.y + a.r + 3, nameB = b.y + b.r + 3
  check(a.r + 3, top(a), nameA, b.r + 3, top(b), nameB)
  check(a.r + 3, top(a), nameA, b.half, nameB, bottom(b))
  check(a.half, nameA, bottom(a), b.r + 3, top(b), nameB)
  check(a.half, nameA, bottom(a), b.half, nameB, bottom(b))
  return worst
}

const TRIES = 16

/**
 * 擠在角落的點有時排不開，所以用幾組不同的起點各排一次：依序比：誰蓋得最少、誰跑到別的立場
 * 那一邊的點最少、誰離原本的位置最近（越多人提到的點越重要）。
 * 起點用固定的種子：同一份資料每次畫出來的位置都一樣，十秒更新時點不會亂跳。
 */
function arrange<T extends Placed>(start: T[], corners: Corner[]): T[] {
  const polygon = corners.length === 3 ? corners : []
  const pills = corners.map(corner => corner.pill)
  const nearest = (x: number, y: number) => {
    let best = 0, least = Infinity
    corners.forEach((corner, i) => {
      const distance = (corner.x - x) ** 2 + (corner.y - y) ** 2
      if (distance < least) { best = i; least = distance }
    })
    return best
  }
  let seed = 7
  const jitter = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646 - 0.5 }
  let best = start, score = [Infinity, Infinity, Infinity]
  // 排出三個完全合格的就夠了，不必每一組都試
  for (let attempt = 0, good = 0; attempt < TRIES && good < 3; attempt++) {
    const spread = 30 + attempt * 40
    const nodes = start.map(node => ({ ...node, x: node.x + jitter() * spread, y: node.y + jitter() * spread }))
    relax(nodes, polygon, pills, node => nearest(node.x, node.y) !== nearest(node.tx, node.ty))
    const covered = nodes.reduce((sum, a, i) => sum + nodes.slice(i + 1).reduce((part, b) => { const hit = overlap(a, b); return part + (hit ? hit.across * hit.down : 0) }, 0), 0)
    const moved = nodes.reduce((sum, node) => sum + Math.hypot(node.x - node.tx, node.y - node.ty) * node.r * node.r, 0)
    const strayed = nodes.reduce((sum, node) => sum + (nearest(node.x, node.y) === nearest(node.tx, node.ty) ? 0 : node.r * node.r), 0)
    const found = [Math.round(covered), strayed, moved]
    if (found[0] === 0 && strayed === 0) good++
    const differs = found.findIndex((value, i) => value !== score[i])
    if (differs >= 0 && found[differs] < score[differs]) { best = nodes; score = found }
  }
  return best
}

/**
 * 碰撞排開：每個點盡量靠近自己的目標位置；圓和名字都不互相蓋住，也不碰到立場標籤。
 * 三個立場時，點（圓）一定留在三角形裡面，名字可以稍微超出斜邊。
 */
function relax(nodes: Placed[], polygon: { x: number; y: number }[], pills: Box[], strayed: (node: Placed) => boolean) {
  const sign = polygon.length === 3 ? Math.sign((polygon[1].x - polygon[0].x) * (polygon[2].y - polygon[0].y) - (polygon[1].y - polygon[0].y) * (polygon[2].x - polygon[0].x)) : 0
  const sides = polygon.map((a, i) => {
    const b = polygon[(i + 1) % polygon.length]
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1
    return { a, nx: (-(b.y - a.y) / length) * sign, ny: ((b.x - a.x) / length) * sign }
  })
  // 一、二、三個立場的標籤都排在圖的上下緣：點只能待在標籤之間的那一段，就不會碰到
  const banded = pills.length <= 3
  const roof = banded ? Math.max(4, ...pills.filter(pill => pill.y < HEIGHT / 2).map(pill => pill.y + pill.height + 4)) : 4
  const floor = banded ? Math.min(HEIGHT - 4, ...pills.filter(pill => pill.y >= HEIGHT / 2).map(pill => pill.y - 4)) : HEIGHT - 4
  const bound = (node: Placed) => {
    node.x = Math.max(PAD + node.half, Math.min(WIDTH - PAD - node.half, node.x))
    node.y = Math.max(roof + node.r + 3, Math.min(floor - node.r - LABEL_BOTTOM, node.y))
  }
  const settle = (node: Placed) => {
    // 被擠到別的立場那一邊：往自己的目標位置拉回來
    if (strayed(node)) { node.x += (node.tx - node.x) * 0.08; node.y += (node.ty - node.y) * 0.08 }
    bound(node)
    if (!banded) for (const pill of pills) if (touches(node, pill)) {
      const up = bottom(node) - pill.y, down = pill.y + pill.height - top(node)
      const left = node.x + node.half - pill.x, right = pill.x + pill.width - (node.x - node.half)
      // 往圖的中間推，才不會被邊界推回標籤上
      const dy = pill.y + pill.height / 2 > HEIGHT / 2 ? -up : down
      const dx = pill.x + pill.width / 2 > WIDTH / 2 ? -left : right
      if (Math.abs(dy) <= Math.abs(dx)) node.y += dy + Math.sign(dy); else node.x += dx + Math.sign(dx)
    }
    for (const side of sides) {
      const distance = (node.x - side.a.x) * side.nx + (node.y - side.a.y) * side.ny
      const need = node.r + 3
      if (distance < need) { node.x += side.nx * (need - distance); node.y += side.ny * (need - distance) }
    }
  }
  // 前段：拉向目標＋排開；後段：只排開，讓擠在一起的點散開
  for (let iteration = 0; iteration < 500; iteration++) {
    let touched = iteration < 250
    if (touched) for (const node of nodes) { node.x += (node.tx - node.x) * 0.05; node.y += (node.ty - node.y) * 0.05 }
    for (let pass = 0; pass < 2; pass++) for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j]
      const dx = b.x - a.x, dy = b.y - a.y
      const hit = overlap(a, b)
      if (!hit) continue
      touched = true
      const { across: ox, down: oy } = hit
      // 大的點幾乎不動，讓小的點讓開
      const shareA = 2 * b.r * b.r / (a.r * a.r + b.r * b.r), shareB = 2 - shareA
      // 前段沿兩點連線方向推開，貼著邊的點才能沿著邊滑開；後段沿重疊較少的方向推，卡住的才分得開
      if (iteration >= 350) {
        const step = Math.min(ox, oy) / 4 + 0.25
        if (ox < oy) { a.x -= (Math.sign(dx) || 1) * step * shareA; b.x += (Math.sign(dx) || 1) * step * shareB }
        else { a.y -= (Math.sign(dy) || 1) * step * shareA; b.y += (Math.sign(dy) || 1) * step * shareB }
        continue
      }
      const distance = Math.sqrt(dx * dx + dy * dy) || 0.01
      const push = Math.min(ox, oy) / 2 + 0.5
      a.x -= (dx / distance) * push * shareA; a.y -= (dy / distance) * push * shareA
      b.x += (dx / distance) * push * shareB; b.y += (dy / distance) * push * shareB
    }
    for (const node of nodes) settle(node)
    if (!touched) return // 都排開了，也在範圍裡
  }
}
