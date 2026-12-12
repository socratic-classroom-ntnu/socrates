/**
 * The Socrates Hoberman sphere: three scissor hoops that fold and open (Figma 749:324,
 * 「Hoberman / 三狀態提案」 and 「動畫與替換規格」).
 *
 * A port of the voice demo's engine (prototypes/voice-comparison/static: sphere-lib.js and
 * live-sphere.js). The numbers are the demo's; hoberman.test.ts replays a run recorded from the demo
 * and checks every frame. Nothing here touches the DOM: HobermanSphere.tsx draws the frames.
 */

export type SphereState = 'Listening' | 'Thinking' | 'Speaking'

export interface SphereLook { glow: number; node: number; energy: number }

export interface SphereSample {
  /** Vertex positions around the centre, x, y, z per vertex, in a 360 × 360 view. */
  positions: Float64Array
  radius: number
  innerRadius: number
  rings: [number, number]
  /** How much the pins and seats grow with the sphere. */
  pin: number
  cfg: SphereLook
  angles: number[]
}

export const CELLS = 12
export const VIEW = 360
const TAU = Math.PI * 2
const CELL = TAU / CELLS
const YAW = 0.57
const PITCH = 0.48
const ROLL = 0.16

type Hinge = 'pivot' | 'outer' | 'inner'
const HINGE_RADIUS: Record<Hinge, number> = { pivot: 1.95, outer: 2.3, inner: 1.85 }

function project(plane: number, x: number, y: number): [number, number, number] {
  const raw = plane === 0 ? [x, y, 0] : plane === 1 ? [x, 0, y] : [0, x, y]
  const X = raw[0] * Math.cos(YAW) + raw[2] * Math.sin(YAW)
  const Z = -raw[0] * Math.sin(YAW) + raw[2] * Math.cos(YAW)
  const Y = raw[1] * Math.cos(PITCH) - Z * Math.sin(PITCH)
  const depth = raw[1] * Math.sin(PITCH) + Z * Math.cos(PITCH)
  return [X * Math.cos(ROLL) - Y * Math.sin(ROLL), X * Math.sin(ROLL) + Y * Math.cos(ROLL), depth]
}

/** The outer and inner radius of a planar scissor ring whose links all have the given length. */
function radii(rho: number, linkLength: number): { R: number; r: number } {
  const radicand = (linkLength * linkLength - 2 * rho * rho * (1 - Math.cos(CELL))) / (2 * (1 + Math.cos(CELL)))
  if (radicand <= 0) throw new Error('Scissor pose exceeds linkage range')
  const h = Math.sqrt(radicand)
  if (rho - h <= 0) throw new Error('Scissor inner radius must remain positive')
  return { R: rho + h, r: rho - h }
}

/** Every hinge in generation order: per hoop, per cell, the pivot, the outer and the inner hinge. */
function hinges(rho: number, linkLength: number) {
  const { R, r } = radii(rho, linkLength)
  const q = (R * r) / (R + r)
  const points: { plane: number; cell: number; hinge: Hinge; p: [number, number, number] }[] = []
  for (let plane = 0; plane < 3; plane += 1) {
    for (let j = 0; j < CELLS; j += 1) {
      const t = j * CELL
      const u = ((j + 1) % CELLS) * CELL
      points.push({ plane, cell: j, hinge: 'pivot', p: project(plane, q * (Math.cos(t) + Math.cos(u)), q * (Math.sin(t) + Math.sin(u))) })
      points.push({ plane, cell: j, hinge: 'outer', p: project(plane, R * Math.cos(t), R * Math.sin(t)) })
      points.push({ plane, cell: j, hinge: 'inner', p: project(plane, r * Math.cos(t), r * Math.sin(t)) })
    }
  }
  return { R, r, points }
}

// The demo keeps one vertex order for every pose: back to front in the folded Listening pose.
const ORDER = hinges(62, 54).points
  .map((point, index) => ({ index, z: point.p[2] }))
  .sort((a, b) => a.z - b.z)
  .map(entry => entry.index)

const slot = new Map<string, number>()
const reference = hinges(62, 54).points
ORDER.forEach((natural, position) => {
  const { plane, cell, hinge } = reference[natural]
  slot.set(`${plane}:${cell}:${hinge}`, position)
})
const at = (plane: number, cell: number, hinge: Hinge) => slot.get(`${plane}:${cell % CELLS}:${hinge}`) as number

/** Which vertices the links, guide rings and hoops join; the same for every pose. */
export const TOPOLOGY = {
  vertices: ORDER.map(natural => ({ layer: reference[natural].plane, radius: HINGE_RADIUS[reference[natural].hinge] })),
  bars: [0, 1, 2].flatMap(plane => Array.from({ length: CELLS }, (_, j) => [
    { layer: plane, a: at(plane, j, 'outer'), b: at(plane, j + 1, 'inner'), pivot: at(plane, j, 'pivot') },
    { layer: plane, a: at(plane, j, 'inner'), b: at(plane, j + 1, 'outer'), pivot: at(plane, j, 'pivot') },
  ]).flat()),
  rails: [0, 1, 2].flatMap(plane => (['outer', 'inner'] as const).map(hinge => Array.from({ length: CELLS }, (_, j) => at(plane, j, hinge)))),
}

/** A pose of the sphere: its radii and every vertex, centred, in TOPOLOGY's order. */
export function scissorPose(rho: number, linkLength: number): { R: number; r: number; positions: Float64Array } {
  const { R, r, points } = hinges(rho, linkLength)
  const positions = new Float64Array(points.length * 3)
  ORDER.forEach((natural, position) => positions.set(points[natural].p, position * 3))
  return { R, r, positions }
}

interface Model { R: number; r: number; cfg: SphereLook }
function model(rho: number, linkLength: number, cfg: SphereLook): Model {
  const { R, r } = radii(rho, linkLength)
  return { R, r, cfg }
}

/** The three states of Figma's 三狀態提案, and the folded Listening pose of a quiet room. */
export const MODELS: Record<SphereState, Model> = {
  Listening: model(80, 54, { glow: 0.24, node: 0.82, energy: 0.18 }),
  Thinking: model(54, 42, { glow: 0.2, node: 0.82, energy: 0.08 }),
  Speaking: model(124, 70, { glow: 0.4, node: 1, energy: 0.3 }),
}
export const CONTRACTED: Model = model(62, 54, { glow: 0.12, node: 0.57, energy: 0.035 })

const ATTACK = 0.08
const RELEASE = 0.18
const MIN_SCALE = MODELS.Thinking.R / MODELS.Speaking.R

function clampLevel(level: number): number {
  return Number.isFinite(level) ? Math.max(0, Math.min(100, level)) : 0
}

/** How big Speaking is at a volume of 0–100: from the Thinking size up to the full Speaking size. */
export function scaleFor(level: number): number {
  return MIN_SCALE + ((1 - MIN_SCALE) * clampLevel(level)) / 100
}

/** A volume of 0–100 that rises within 0.08 s and falls within 0.18 s. */
export class SphereVolume {
  target: number
  value: number
  constructor(level = 0) {
    this.target = clampLevel(level)
    this.value = this.target
  }
  setTarget(level: number) {
    this.target = clampLevel(level)
  }
  advance(dt: number): number {
    const tau = this.target > this.value ? ATTACK : RELEASE
    this.value += (this.target - this.value) * -Math.expm1(-Math.max(0, dt) / tau)
    return this.value
  }
}

/** Our loudness (0–1, the RMS × 4 of voiceAudio.level) on the demo's scale: −58 dB → 0, −18 dB → 100. */
export function demoLevel(loudness: number): number {
  if (!(loudness > 0)) return 0
  const db = 20 * Math.log10(Math.min(1, loudness) / 4 + 1e-9)
  return clampLevel(((db + 58) / 40) * 100)
}

const smooth = (u: number) => {
  const t = Math.min(1, Math.max(0, u))
  return t * t * (3 - 2 * t)
}
const DURATION: Record<SphereState, number> = { Listening: 1, Thinking: 1, Speaking: 1.2 }
// Seconds per turn of each hoop: Listening turns slowly too, Thinking fastest, Speaking in between.
const SPIN: Record<SphereState, number[]> = { Listening: [24, -30, 36], Thinking: [5.5, -7.5, 10], Speaking: [8, -11, 16] }
const rate = (state: SphereState, layer: number) => 1 / SPIN[state][layer]
const THINK = { amplitude: 0.09, breathSeconds: 2.2 }
const LISTEN_MAX = 1.22
const SPEAK_BOOST = 0.08
const AXES = [[0, 1, 0.15], [0.15, 1, 0], [0, 1, -0.2]].map(v => {
  const n = Math.hypot(...v)
  return v.map(x => x / n)
})

interface Shape { R: number; r: number; rings: [number, number]; cfg: SphereLook; pin: number }

function rotate(base: Float64Array, angles: number[]): Float64Array {
  const out = new Float64Array(base.length)
  const matrices = angles.map((angle, layer) => {
    const [x, y, z] = AXES[layer]
    const c = Math.cos(angle % TAU)
    const s = Math.sin(angle % TAU)
    const t = 1 - c
    return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]
  })
  TOPOLOGY.vertices.forEach((vertex, i) => {
    const M = matrices[vertex.layer]
    const a = i * 3
    const x = base[a]
    const y = base[a + 1]
    const z = base[a + 2]
    out[a] = M[0] * x + M[1] * y + M[2] * z
    out[a + 1] = M[3] * x + M[4] * y + M[5] * z
    out[a + 2] = M[6] * x + M[7] * y + M[8] * z
  })
  return out
}

function sampleOf(shape: Shape, angles: number[]): SphereSample {
  const rho = (shape.R + shape.r) / 2
  const link = Math.sqrt(shape.R * shape.R + shape.r * shape.r - 2 * shape.R * shape.r * Math.cos(CELL))
  return {
    positions: rotate(scissorPose(rho, link).positions, angles),
    radius: shape.R,
    innerRadius: shape.r,
    rings: shape.rings,
    pin: shape.pin,
    cfg: shape.cfg,
    angles: angles.slice(),
  }
}

/**
 * The live sphere. Listening: the student's voice opens it from the folded pose; Thinking: it turns
 * fast and breathes; Speaking: Socrates' voice sets its size. A change of state blends the size,
 * the look and the turning speed over about a second.
 */
export class LiveSphere {
  private state: SphereState = 'Listening'
  private from: SphereState = 'Listening'
  private snapshot: Shape | null = null
  private current: Shape | null = null
  private switchedAt = 0
  private angles = [0, 0, 0]
  private mic = new SphereVolume(0)
  private speaker = new SphereVolume(0)

  /** The student's microphone, 0–100. */
  setMicLevel(level: number) { this.mic.setTarget(level) }
  /** Socrates' voice, 0–100. */
  setSpeakerLevel(level: number) { this.speaker.setTarget(level) }

  setState(state: SphereState, now: number) {
    if (state === this.state) return
    this.snapshot = this.current ?? this.target(this.state, now)
    this.from = this.state
    this.state = state
    this.switchedAt = now
  }

  private target(state: SphereState, t: number): Shape {
    const m = MODELS[state]
    if (state === 'Listening') {
      // Quiet, it folds and breathes slowly; the louder the student, the wider it opens, up to 1.22×.
      const idle = 12 + 10 * Math.sin((TAU * t) / 3)
      const e = Math.min(1, Math.max(idle, this.mic.value) / 55)
      const c = CONTRACTED
      const towards = Math.min(1, e * 1.3)
      const cfg = {
        glow: c.cfg.glow + (m.cfg.glow - c.cfg.glow) * towards,
        node: c.cfg.node + (m.cfg.node - c.cfg.node) * towards,
        energy: c.cfg.energy + (m.cfg.energy - c.cfg.energy) * towards,
      }
      const R = c.R + (m.R * LISTEN_MAX - c.R) * e
      const r = c.r + (m.r * LISTEN_MAX - c.r) * e
      return { R, r, rings: [R + 9, R + 19], cfg, pin: 1 + 0.15 * e }
    }
    if (state === 'Speaking') {
      const level = this.speaker.value
      const s = scaleFor(level) * (1 + (SPEAK_BOOST * level) / 100)
      const R = m.R * s
      const outer = Math.max(m.R, R)
      return { R, r: m.r * s, rings: [outer + 9, outer + 19], cfg: { ...m.cfg }, pin: s }
    }
    const s = 1 + THINK.amplitude * Math.sin((TAU * t) / THINK.breathSeconds)
    return { R: m.R * s, r: m.r * s, rings: [m.R + 9, m.R + 19], cfg: { ...m.cfg }, pin: s }
  }

  /** The frame at time t (seconds), dt seconds after the previous one. */
  frame(t: number, dt: number): SphereSample {
    this.mic.advance(dt)
    this.speaker.advance(dt)
    const goal = this.target(this.state, t)
    const u = this.snapshot ? (t - this.switchedAt) / DURATION[this.state] : 1
    const mix = smooth(u)
    if (u >= 1) this.snapshot = null
    const a = this.snapshot ?? goal
    const lerp = (x: number, y: number) => x + (y - x) * mix
    const current: Shape = {
      R: lerp(a.R, goal.R),
      r: lerp(a.r, goal.r),
      rings: [lerp(a.rings[0], goal.rings[0]), lerp(a.rings[1], goal.rings[1])],
      cfg: { glow: lerp(a.cfg.glow, goal.cfg.glow), node: lerp(a.cfg.node, goal.cfg.node), energy: lerp(a.cfg.energy, goal.cfg.energy) },
      pin: lerp(a.pin, goal.pin),
    }
    this.current = current
    for (let layer = 0; layer < 3; layer += 1) {
      const from = this.snapshot ? rate(this.from, layer) : rate(this.state, layer)
      const to = rate(this.state, layer)
      this.angles[layer] += (layer === 1 ? -1 : 1) * TAU * dt * (from + (to - from) * mix)
    }
    return sampleOf(current, this.angles)
  }

  /** The Figma pose of a state, standing still (V06's waiting sphere, or reduced motion). */
  still(state: SphereState): SphereSample {
    const m = MODELS[state]
    return sampleOf({ R: m.R, r: m.r, rings: [m.R + 9, m.R + 19], cfg: { ...m.cfg }, pin: 1 }, [0, 0, 0])
  }
}
