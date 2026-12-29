import { Player, level } from './voiceAudio'

/** A context whose analyser hears whatever chunk is playing at ``currentTime``, as a real one would. */
function playingContext() {
  const scheduled: { start: number; end: number; samples: Float32Array }[] = []
  const connections: [unknown, unknown][] = []
  const context = {
    currentTime: 0,
    destination: { name: 'speakers' },
    createAnalyser() {
      const analyser = {
        name: 'analyser',
        fftSize: 2048,
        connect: (to: unknown) => { connections.push([analyser, to]) },
        getFloatTimeDomainData(out: Float32Array) {
          const now = scheduled.find(chunk => context.currentTime >= chunk.start && context.currentTime < chunk.end)
          out.fill(now ? now.samples[0] : 0)
        },
      }
      return analyser
    },
    createBuffer(_: number, length: number, rate: number) {
      const data = new Float32Array(length)
      return { duration: length / rate, getChannelData: () => data }
    },
    createBufferSource() {
      const source = {
        buffer: null as null | { duration: number; getChannelData: () => Float32Array },
        onended: null,
        connect: (to: unknown) => { connections.push([source, to]) },
        start: (at: number) => {
          const buffer = source.buffer!
          scheduled.push({ start: at, end: at + buffer.duration, samples: buffer.getChannelData() })
        },
        stop: () => undefined,
      }
      return source
    },
  }
  return { context, connections }
}

function chunk(value: number, seconds: number): ArrayBuffer {
  return new Int16Array(Math.round(24000 * seconds)).fill(Math.round(value * 0x7fff)).buffer
}

test('the level is what is playing now, not what arrived: three chunks at once play one after another', () => {
  const { context } = playingContext()
  const player = new Player(context as unknown as AudioContext)
  // The relay lets a whole sentence through at once: three seconds arrive in the same instant.
  player.play(chunk(0.2, 1))
  player.play(chunk(0.01, 1))
  player.play(chunk(0.15, 1))
  context.currentTime = 0.5
  expect(player.level()).toBeCloseTo(level(new Float32Array([0.2])), 2)
  context.currentTime = 1.5
  expect(player.level()).toBeCloseTo(level(new Float32Array([0.01])), 2)
  context.currentTime = 2.5
  expect(player.level()).toBeCloseTo(level(new Float32Array([0.15])), 2)
  context.currentTime = 3.5
  expect(player.level()).toBe(0)
})

test('what plays goes through the analyser on its way to the speakers', () => {
  const { context, connections } = playingContext()
  const player = new Player(context as unknown as AudioContext)
  player.play(chunk(0.2, 0.1))
  const names = connections.map(([from, to]) => `${(from as { name?: string }).name ?? 'source'}→${(to as { name: string }).name}`)
  expect(names).toEqual(['analyser→speakers', 'source→analyser'])
})

test("played counts what the speakers played of the current reply, and a new reply counts from its own start", () => {
  const { context } = playingContext()
  const player = new Player(context as unknown as AudioContext)
  expect(player.played()).toBe(0)
  player.play(chunk(0.1, 1))
  player.play(chunk(0.1, 1))
  context.currentTime = 0.75
  expect(player.played()).toBe(750)
  context.currentTime = 9
  expect(player.played()).toBe(2000) // never past what was queued
  player.startReply()
  player.play(chunk(0.1, 1))
  context.currentTime = 9.4
  expect(player.played()).toBe(400)
})
