import { useEffect, useRef, useState } from 'react'
import { PALETTES, drawSphere } from './sphere/draw'
import { LiveSphere, demoLevel, type SphereSample, type SphereState } from './sphere/hoberman'
import type { VoiceStatus } from './useSoloVoice'

const STATE: Record<VoiceStatus, SphereState> = {
  off: 'Listening',
  connecting: 'Thinking',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function paint(canvas: HTMLCanvasElement, sample: SphereSample, tone: 'dark' | 'light') {
  const size = Math.max(1, Math.round(canvas.getBoundingClientRect().width * (window.devicePixelRatio || 1)))
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size
    canvas.height = size
  }
  const ctx = canvas.getContext('2d')
  if (ctx) drawSphere(ctx, size, sample, PALETTES[tone])
}

/**
 * The Socrates Hoberman sphere (Figma 749:324): three scissor hoops that turn and fold with the
 * conversation. While voice is on it animates (sphere/hoberman.ts, ported from the voice demo);
 * waiting to start (V06) or with reduced motion it stands still in the pose of its state.
 * ``tone`` is the ground it sits on: the dark 蘇格拉底 card or the light full screen.
 */
export function HobermanSphere({ status, level, tone }: {
  status: VoiceStatus
  /** Loudness (0–1) right now, read on every frame (useSoloVoice: Socrates' voice as it plays, else the microphone). */
  level: () => number
  tone: 'dark' | 'light'
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [sphere] = useState(() => new LiveSphere())
  const input = useRef({ status, level, tone })
  input.current = { status, level, tone }
  const state = STATE[status]
  const moving = status !== 'off' && !prefersReducedMotion()

  useEffect(() => {
    const element = canvas.current
    if (!element || moving) return
    const redraw = () => paint(element, sphere.still(state), tone)
    redraw()
    // A still canvas can mount inside the hidden desktop/mobile entry.
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', redraw)
      return () => window.removeEventListener('resize', redraw)
    }
    const observer = new ResizeObserver(redraw)
    observer.observe(element)
    return () => observer.disconnect()
  }, [moving, sphere, state, tone])

  useEffect(() => {
    const element = canvas.current
    if (!element || !moving) return
    let handle = 0
    let last: number | null = null
    const tick = (now: number) => {
      const t = now / 1000
      const dt = last === null ? 0 : Math.min(0.1, Math.max(0, t - last))
      last = t
      const current = input.current
      const volume = demoLevel(current.level())
      sphere.setMicLevel(current.status === 'listening' ? volume : 0)
      sphere.setSpeakerLevel(current.status === 'speaking' ? volume : 0)
      sphere.setState(STATE[current.status], t)
      paint(element, sphere.frame(t, dt), current.tone)
      handle = window.requestAnimationFrame(tick)
    }
    handle = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(handle)
  }, [moving, sphere])

  return <canvas
    ref={canvas}
    className={`solo-voice__sphere solo-voice__sphere--${status}`}
    data-sphere-state={state}
    aria-hidden="true"
  />
}
