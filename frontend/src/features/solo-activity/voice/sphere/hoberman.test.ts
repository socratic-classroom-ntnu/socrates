import {
  CELLS, CONTRACTED, LiveSphere, MODELS, SphereVolume, TOPOLOGY, demoLevel, scaleFor, scissorPose, type SphereState,
} from './hoberman'

/** Frames recorded from the demo's own engine (prototypes/voice-comparison/static, live-sphere.js) with
 * this script: at each t the levels and state are set, then frames step there in 0.02 s ticks. */
const DEMO_RUN: {
  t: number; state: SphereState; mic: number; speaker: number; R: number; r: number; rings: [number, number]; pin: number
  cfg: { glow: number; node: number; energy: number }; angles: number[]; p0: number[]; p50: number[]
}[] = [
  { t: 0, state: 'Listening', mic: 0, speaker: 0, R: 92.117871, r: 47.416675, rings: [101.117871, 111.117871], pin: 1.032727, cfg: { glow: 0.154036, node: 0.640909, energy: 0.076127 }, angles: [0, 0, 0], p0: [-10.988074, 41.268844, -81.620138], p50: [38.663795, -83.575354, -2.44403] },
  { t: 0.5, state: 'Listening', mic: 40, speaker: 0, R: 109.890283, r: 65.791573, rings: [118.890283, 128.890283], pin: 1.10888, cfg: { glow: 0.233236, node: 0.805907, energy: 0.171826 }, angles: [0.1309, 0.10472, 0.087266], p0: [-23.063269, 50.724179, -94.715455], p50: [43.99443, -100.471291, -6.773775] },
  { t: 1, state: 'Listening', mic: 80, speaker: 0, R: 119.486695, r: 75.713305, rings: [128.486695, 138.486695], pin: 1.15, cfg: { glow: 0.24, node: 0.82, energy: 0.18 }, angles: [0.261799, 0.20944, 0.174533], p0: [-35.544583, 56.72387, -98.975024], p50: [45.157558, -110.04144, -11.346665] },
  { t: 1.5, state: 'Thinking', mic: 0, speaker: 0, R: 119.486695, r: 75.713305, rings: [128.486695, 138.486695], pin: 1.15, cfg: { glow: 0.24, node: 0.82, energy: 0.18 }, angles: [0.392699, 0.314159, 0.261799], p0: [-45.539812, 58.223155, -93.878965], p50: [42.135097, -110.788894, -15.083932] },
  { t: 2, state: 'Thinking', mic: 0, speaker: 0, R: 93.148123, r: 55.824363, rings: [103.856655, 113.856655], pin: 1.050671, cfg: { glow: 0.22, node: 0.82, energy: 0.13 }, angles: [0.610602, 0.480957, 0.3939], p0: [-46.943302, 47.105248, -65.222656], p50: [28.811231, -87.167443, -15.758252] },
  { t: 3, state: 'Thinking', mic: 0, speaker: 0, R: 75.00325, r: 40.342636, rings: [79.226614, 89.226614], pin: 1.068017, cfg: { glow: 0.2, node: 0.82, energy: 0.08 }, angles: [1.674802, 1.26292, 0.981922], p0: [-62.043209, 41.565979, -6.956801], p50: [4.764888, -71.84811, -20.991246] },
  { t: 3.5, state: 'Speaking', mic: 0, speaker: 70, R: 75.00325, r: 40.342636, rings: [79.226614, 89.226614], pin: 1.068017, cfg: { glow: 0.2, node: 0.82, energy: 0.08 }, angles: [2.246001, 1.681799, 1.296082], p0: [-59.068431, 41.119762, 21.108603], p50: [-6.183234, -71.804054, -20.770965] },
  { t: 4, state: 'Speaking', mic: 0, speaker: 70, R: 93.657542, r: 62.247484, rings: [104.891967, 114.891967], pin: 1.004772, cfg: { glow: 0.275231, node: 0.887708, energy: 0.162755 }, angles: [2.791309, 2.081347, 1.593153], p0: [-57.344486, 48.884531, 55.62057], p50: [-19.975045, -88.849883, -21.87307] },
  { t: 5, state: 'Speaking', mic: 0, speaker: 10, R: 77.839903, r: 61.584615, rings: [147.456968, 157.456968], pin: 0.562196, cfg: { glow: 0.4, node: 1, energy: 0.3 }, angles: [3.634728, 2.695867, 2.024146], p0: [-11.683757, 35.232128, 68.419569], p50: [-28.580717, -71.904576, -8.480856] },
  { t: 6, state: 'Listening', mic: 0, speaker: 0, R: 77.839903, r: 61.584615, rings: [147.456968, 157.456968], pin: 0.562196, cfg: { glow: 0.4, node: 1, energy: 0.3 }, angles: [4.420126, 3.267066, 2.416845], p0: [27.531833, 29.349789, 66.630612], p50: [-34.984065, -69.424919, 3.917431] },
  { t: 7.5, state: 'Listening', mic: 0, speaker: 0, R: 92.117871, r: 47.416675, rings: [101.117871, 111.117871], pin: 1.032727, cfg: { glow: 0.154036, node: 0.640909, energy: 0.076127 }, angles: [5.069388, 3.758487, 2.785545], p0: [66.211294, 29.688939, 56.747983], p50: [-42.787517, -79.08063, 20.029589] },
]

test('every link of the three scissor hoops keeps its length, and each hoop is a ring of 12 cells', () => {
  for (const [rho, link] of [[54, 42], [80, 54], [124, 70], [62, 54]]) {
    const pose = scissorPose(rho, link)
    for (const bar of TOPOLOGY.bars) {
      const length = Math.hypot(...[0, 1, 2].map(k => pose.positions[bar.a * 3 + k] - pose.positions[bar.b * 3 + k]))
      expect(length).toBeCloseTo(link, 6)
    }
  }
  expect(TOPOLOGY.vertices).toHaveLength(3 * 3 * CELLS)
  expect(TOPOLOGY.bars).toHaveLength(3 * 2 * CELLS)
  expect(TOPOLOGY.rails).toHaveLength(6)
})

test('the three poses match the demo: Thinking folded, Listening between, Speaking fully open', () => {
  expect(MODELS.Thinking.R).toBeCloseTo(70.2266, 3)
  expect(MODELS.Listening.R).toBeCloseTo(97.9399, 3)
  expect(MODELS.Speaking.R).toBeCloseTo(138.4570, 3)
  expect(CONTRACTED.R).toBeCloseTo(84.4801, 3)
  expect(scaleFor(0)).toBeCloseTo(0.50721, 4)
  expect(scaleFor(100)).toBe(1)
})

test('the volume rises fast and falls slowly, as in the demo', () => {
  const volume = new SphereVolume(0)
  volume.setTarget(100)
  expect(volume.advance(0.08)).toBeCloseTo(63.212, 2)
  volume.setTarget(0)
  expect(volume.advance(0.18)).toBeCloseTo(23.254, 2)
  volume.setTarget(500)
  expect(volume.target).toBe(100)
})

test('our 0–1 loudness maps onto the demo\'s decibel scale', () => {
  expect(demoLevel(0)).toBe(0)
  expect(demoLevel(1)).toBe(100)
  // loudness = rms × 4, so 0.04 is an rms of 0.01: −40 dB, (−40 + 58) / 40 × 100 = 45.
  expect(demoLevel(0.04)).toBeCloseTo(45, 4)
})

test('frame by frame the port draws what the demo draws', () => {
  const sphere = new LiveSphere()
  let last = 0
  for (const row of DEMO_RUN) {
    sphere.setMicLevel(row.mic)
    sphere.setSpeakerLevel(row.speaker)
    sphere.setState(row.state, row.t)
    const steps = Math.max(1, Math.round((row.t - last) / 0.02))
    let sample = row.t === 0 ? sphere.frame(0, 0) : null
    if (row.t > 0) for (let i = 1; i <= steps; i += 1) sample = sphere.frame(last + (row.t - last) * i / steps, (row.t - last) / steps)
    if (!sample) throw new Error('no frame')
    last = row.t
    const at = `t=${row.t} ${row.state}`
    expect([at, sample.radius]).toEqual([at, expect.closeTo(row.R, 4)])
    expect([at, sample.innerRadius]).toEqual([at, expect.closeTo(row.r, 4)])
    expect([at, ...sample.rings]).toEqual([at, expect.closeTo(row.rings[0], 4), expect.closeTo(row.rings[1], 4)])
    expect([at, sample.pin]).toEqual([at, expect.closeTo(row.pin, 4)])
    expect([at, sample.cfg.glow, sample.cfg.node, sample.cfg.energy])
      .toEqual([at, expect.closeTo(row.cfg.glow, 4), expect.closeTo(row.cfg.node, 4), expect.closeTo(row.cfg.energy, 4)])
    expect([at, ...sample.angles]).toEqual([at, ...row.angles.map(a => expect.closeTo(a, 4))])
    expect([at, ...sample.positions.slice(0, 3)]).toEqual([at, ...row.p0.map(a => expect.closeTo(a, 3))])
    expect([at, ...sample.positions.slice(150, 153)]).toEqual([at, ...row.p50.map(a => expect.closeTo(a, 3))])
  }
})

test('listening, the hoops keep turning slowly; thinking turns them faster', () => {
  const sphere = new LiveSphere()
  const a = sphere.frame(1, 1).angles.slice()
  sphere.setState('Thinking', 1)
  sphere.frame(3, 2)
  const b = sphere.frame(4, 1).angles.slice()
  const c = sphere.frame(5, 1).angles.slice()
  expect(a.every(angle => angle > 0)).toBe(true)
  for (let layer = 0; layer < 3; layer += 1) expect(c[layer] - b[layer]).toBeGreaterThan(a[layer])
})

test('a still sphere is exactly the Figma pose of its state (V06: Listening, waiting) and never moves', () => {
  const sphere = new LiveSphere()
  sphere.frame(2, 2)
  for (const state of ['Listening', 'Thinking', 'Speaking'] as const) {
    const first = sphere.still(state)
    expect(first.radius).toBeCloseTo(MODELS[state].R, 6)
    expect(first.innerRadius).toBeCloseTo(MODELS[state].r, 6)
    expect(first.rings).toEqual([MODELS[state].R + 9, MODELS[state].R + 19])
    expect(first.cfg).toEqual(MODELS[state].cfg)
    expect(first.pin).toBe(1)
    expect(first.angles).toEqual([0, 0, 0])
    expect(Array.from(sphere.still(state).positions)).toEqual(Array.from(first.positions))
  }
})
