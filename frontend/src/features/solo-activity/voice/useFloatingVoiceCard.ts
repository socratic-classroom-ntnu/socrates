import { useLayoutEffect, useRef } from 'react'

type Dock = { right: boolean; top: number }
type Gesture = { id: number; x: number; y: number; left: number; top: number; moving: boolean }

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max))
}

function bounds(card: HTMLElement) {
  const viewport = window.visualViewport
  const width = viewport?.width ?? window.innerWidth
  const height = viewport?.height ?? window.innerHeight
  const x = viewport?.offsetLeft ?? 0
  const y = viewport?.offsetTop ?? 0
  const style = getComputedStyle(card)
  const inset = (side: string) => parseFloat(style.getPropertyValue('--voice-safe-' + side)) || 0
  const header = document.querySelector('.solo-dialogue__topbar')?.getBoundingClientRect()
  const bar = document.querySelector('.solo-composer--voice')?.getBoundingClientRect()
  const top = Math.max(y + inset('top'), header?.bottom ?? 0)
  const bottom = Math.min(y + height - inset('bottom'), bar?.top ?? Infinity)
  card.style.maxHeight = Math.max(0, bottom - top) + 'px'
  const rect = card.getBoundingClientRect()
  return {
    left: x + inset('left') + 12,
    right: x + width - inset('right') - 12 - rect.width,
    middle: x + (width - rect.width) / 2,
    top,
    bottom: bottom - rect.height,
  }
}

/** The portal remounts on maximize. Only keep the dock for the current phone voice session. */
export function useFloatingVoiceCard(active: boolean, full: boolean) {
  const ref = useRef<HTMLElement>(null)
  const dock = useRef<Dock | null>(null)

  useLayoutEffect(() => {
    if (!active) {
      dock.current = null
      return
    }
    const card = full ? null : ref.current
    let gesture: Gesture | null = null
    let suppressClick = false
    const viewport = window.visualViewport

    function place(left?: number, top?: number, snap = true) {
      if (!card) return
      const limits = bounds(card)
      const right = left === undefined ? dock.current?.right ?? true : left >= limits.middle
      const nextTop = clamp(top ?? dock.current?.top ?? card.getBoundingClientRect().top, limits.top, limits.bottom)
      const edge = right ? limits.right : limits.left
      const nextLeft = snap || left === undefined ? edge : clamp(left, limits.left, limits.right)
      card.style.left = nextLeft + 'px'
      card.style.top = nextTop + 'px'
      if (snap) dock.current = { right, top: nextTop }
    }

    function resize() {
      if (window.innerWidth <= 767) {
        place()
        return
      }
      gesture = null
      dock.current = null
      suppressClick = false
      if (card) {
        card.style.left = ''
        card.style.top = ''
        card.style.maxHeight = ''
      }
    }

    function down(event: PointerEvent) {
      if (!card || window.innerWidth > 767 || gesture || event.button !== 0 || !event.isPrimary) return
      suppressClick = false
      const { left, top } = card.getBoundingClientRect()
      gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, left, top, moving: false }
    }

    function move(event: PointerEvent) {
      if (!card || !gesture || event.pointerId !== gesture.id) return
      const dx = event.clientX - gesture.x
      const dy = event.clientY - gesture.y
      if (!gesture.moving) {
        if (Math.hypot(dx, dy) <= 6) return
        gesture.moving = true
        card.setPointerCapture(event.pointerId)
      }
      place(gesture.left + dx, gesture.top + dy, false)
    }

    function finish(event: PointerEvent) {
      if (!card || !gesture || event.pointerId !== gesture.id) return
      if (gesture.moving) {
        const { left, top } = card.getBoundingClientRect()
        place(left, top)
        suppressClick = event.type === 'pointerup'
      }
      gesture = null
    }

    function click(event: MouseEvent) {
      if (!suppressClick) return
      suppressClick = false
      // A touch drag may generate no click. Keep keyboard and assistive activation working.
      if (event.detail === 0) return
      event.preventDefault()
      event.stopPropagation()
    }

    resize()
    window.addEventListener('resize', resize)
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', resize)
    card?.addEventListener('pointerdown', down)
    card?.addEventListener('click', click, true)
    // A mouse may leave the card before crossing the capture threshold.
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    return () => {
      window.removeEventListener('resize', resize)
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', resize)
      card?.removeEventListener('pointerdown', down)
      card?.removeEventListener('click', click, true)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
  }, [active, full])

  return ref
}
