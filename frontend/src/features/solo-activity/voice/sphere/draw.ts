import { TOPOLOGY, VIEW, type SphereSample } from './hoberman'

export interface SpherePalette { main: string; light: string; node: string; dark: string }

/** Figma 「Hoberman / 三狀態提案 · 淺深背景」: the original colours on the dark ground, and the
 * deeper greens the demo uses on a light ground. Canvas cannot read CSS variables, so they live here. */
export const PALETTES: Record<'dark' | 'light', SpherePalette> = {
  dark: { main: '#7FB7AA', light: '#BFECE1', node: '#DDF8F1', dark: '#508C81' },
  light: { main: '#5FA596', light: '#4F9384', node: '#3E8072', dark: '#2E6B5E' },
}

const TAU = Math.PI * 2
const CENTER = VIEW / 2
const smooth = (u: number) => {
  const t = Math.min(1, Math.max(0, u))
  return t * t * (3 - 2 * t)
}

type Point = { x: number; y: number }
interface Group {
  kind: 'poly' | 'line' | 'circle'
  color: keyof SpherePalette
  alpha: number
  weight: number
  items: (Point[] | (Point & { r: number }))[]
}

/** The demo's drawing layers, back to front: guide rings, links, light edges, seats, pins; links and
 * hinges split into three depth bands so the far side of the sphere is fainter. */
function layers(sample: SphereSample): Group[] {
  const P = sample.positions
  const r = sample.radius || 150
  const groups = new Map<string, Group>()
  const add = (name: string, group: Omit<Group, 'items'>, item: Group['items'][number]) => {
    const found = groups.get(name) ?? { ...group, items: [] }
    found.items.push(item)
    groups.set(name, found)
  }
  const point = (i: number): Point => ({ x: P[i * 3] + CENTER, y: P[i * 3 + 1] + CENTER })
  for (const rail of TOPOLOGY.rails) add('01', { kind: 'poly', color: 'dark', alpha: 0.22, weight: 0.7 }, rail.map(point))
  for (const bar of TOPOLOGY.bars) {
    const depth = smooth(0.5 + (P[bar.a * 3 + 2] + P[bar.b * 3 + 2]) / (4 * r))
    const band = Math.min(2, Math.floor(depth * 3))
    const line = [point(bar.a), point(bar.b)]
    add(`02-${band}`, { kind: 'line', color: 'main', alpha: 0.32 + 0.32 * band, weight: 2.7 }, line)
    add(`03-${band}`, { kind: 'line', color: 'light', alpha: 0.08 + 0.3 * band, weight: 0.78 }, line)
  }
  TOPOLOGY.vertices.forEach((vertex, i) => {
    const depth = smooth(0.5 + P[i * 3 + 2] / (2 * r))
    const band = Math.min(2, Math.floor(depth * 3))
    const centre = point(i)
    add(`04-${band}`, { kind: 'circle', color: 'dark', alpha: 0.35 + 0.275 * band, weight: 0 }, { ...centre, r: (vertex.radius + 0.65) * sample.pin })
    add(`05-${band}`, { kind: 'circle', color: 'node', alpha: sample.cfg.node * (0.35 + 0.325 * band), weight: 0 }, { ...centre, r: vertex.radius * 0.66 * sample.pin })
  })
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => group)
}

/** Paints one frame into a square canvas of any size. */
export function drawSphere(ctx: CanvasRenderingContext2D, size: number, sample: SphereSample, palette: SpherePalette) {
  const k = size / VIEW
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, size, size)
  ctx.setTransform(k, 0, 0, k, 0, 0)
  sample.rings.forEach((radius, i) => {
    ctx.beginPath()
    ctx.arc(CENTER, CENTER, radius, 0, TAU)
    ctx.strokeStyle = palette.main
    ctx.lineWidth = 0.9
    ctx.globalAlpha = Math.max(0.45, sample.cfg.energy) / (i + 1)
    ctx.stroke()
  })
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const group of layers(sample)) {
    ctx.beginPath()
    for (const item of group.items) {
      if (!Array.isArray(item)) {
        ctx.moveTo(item.x + item.r, item.y)
        ctx.arc(item.x, item.y, item.r, 0, TAU)
      } else {
        item.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
        if (group.kind === 'poly') ctx.closePath()
      }
    }
    ctx.globalAlpha = group.alpha
    if (group.kind === 'circle') {
      ctx.fillStyle = palette[group.color]
      ctx.fill()
    } else {
      ctx.strokeStyle = palette[group.color]
      ctx.lineWidth = group.weight
      ctx.stroke()
    }
  }
  ctx.globalAlpha = 1
}
