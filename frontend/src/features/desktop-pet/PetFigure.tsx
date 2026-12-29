import { type RefObject, useEffect, useRef } from 'react'
import cheerClip from './assets/cheer.webm'
import idleClip from './assets/idle.webm'
import jumpClip from './assets/jump.webm'
import danceClip from './assets/pet.webm'
import waveClip from './assets/wave.webm'
import styles from './DesktopPet.module.css'

/** 小人現在在做什麼。`take` 讓同一個動作可以從頭再來一次（連按兩次互動就跳兩次）。 */
export type Motion = { name: 'idle' | 'wave' | 'jump' | 'cheer' | 'dance'; take: number }

/** 做一次就回到站著的動作；idle 一直循環，dance 有聲音、由按鈕控制。 */
const ONCE = [
  { name: 'wave', src: waveClip },
  { name: 'jump', src: jumpClip },
  { name: 'cheer', src: cheerClip },
] as const

export function prefersStillness(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * 每個動作一支去背影片，全部疊在同一個位置、先載好，只顯示現在這一支，換動作時不會閃一下空白。
 * 跳舞那支要在按鈕的點擊事件裡直接 play() 才有聲音，所以由呼叫端拿 `danceRef` 控制。
 */
export function PetFigure({ motion, danceRef, onDone }: { motion: Motion; danceRef: RefObject<HTMLVideoElement>; onDone(): void }) {
  const idle = useRef<HTMLVideoElement>(null)
  const once = useRef<Partial<Record<Motion['name'], HTMLVideoElement | null>>>({})
  const done = useRef(onDone)
  done.current = onDone

  useEffect(() => {
    const clip = motion.name === 'idle' ? idle.current : once.current[motion.name]
    // 要求減少動態的人：站著就是一張靜止的畫面
    if (!clip || (motion.name === 'idle' && prefersStillness())) return
    clip.muted = true
    clip.currentTime = 0
    clip.play()?.catch((error: unknown) => {
      if (error instanceof DOMException && error.name === 'AbortError') return
      if (motion.name !== 'idle') done.current() // 播不了就直接回到站著，不要卡在動作中
    })
    return () => clip.pause()
  }, [motion])

  const shown = (name: Motion['name']) => ({ 'data-clip': name, className: motion.name === name ? styles.video : `${styles.video} ${styles.offstage}` })

  return (
    <>
      <video {...shown('dance')} ref={danceRef} src={danceClip} muted playsInline preload="auto" disablePictureInPicture draggable={false} onEnded={onDone} />
      <video {...shown('idle')} ref={idle} src={idleClip} muted loop playsInline preload="auto" disablePictureInPicture draggable={false} />
      {ONCE.map(({ name, src }) => (
        <video key={name} {...shown(name)} ref={element => { once.current[name] = element }} src={src} muted playsInline preload="auto"
          disablePictureInPicture draggable={false} onEnded={onDone} />
      ))}
    </>
  )
}
