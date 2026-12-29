import { type CSSProperties, useEffect, useRef } from 'react'
import { Dialog } from '../../components/Dialog'
import { useT } from '../../i18n/useT'
import { Button } from '../../ui'
import styles from './StageDialog.module.css'

type Spark = CSSProperties & Record<`--${string}`, string | number>

/** 飄在台上的亮片：位置、大小、速度都由編號算出來，每次開舞台長一樣，不用亂數。 */
const SPARKS: Spark[] = Array.from({ length: 24 }, (_, index) => ({
  '--x': `${(index * 37 + 11) % 96 + 2}%`,
  '--size': `${4 + (index * 5) % 7}px`,
  '--delay': `${-((index * 0.73) % 7).toFixed(2)}s`,
  '--time': `${5 + (index % 5)}s`,
  '--hue': index % 3,
}))

const BEAMS = [
  { color: 'rgba(255, 70, 200, 0.85)', from: -38, to: -12, time: 5.2, left: 18 },
  { color: 'rgba(70, 220, 255, 0.85)', from: 14, to: 40, time: 6.1, left: 82 },
  { color: 'rgba(160, 100, 255, 0.85)', from: -22, to: 26, time: 7.3, left: 40 },
  { color: 'rgba(255, 210, 90, 0.75)', from: 22, to: -26, time: 6.6, left: 60 },
]

const STICKS = ['#ff4fc8', '#46e0ff', '#ffd45a', '#a46bff', '#ff4fc8', '#46e0ff', '#ffd45a']

/** 好感度升到 5、10 時自動開的舞台：霓虹燈光、LED 牆、音響與觀眾，去背的 Mr.Ji 在台上跳舞，`video` 的聲音就是他的音樂，一開就播、只播一次，播完自動關掉舞台。 */
export function StageDialog({ video, onClose }: { video: string; onClose(): void }) {
  const { t } = useT('shell')
  const clip = useRef<HTMLVideoElement>(null)

  // 打開舞台就開演：有聲音（使用者剛按過按鈕，瀏覽器通常會放行）；不放行的話改成無聲照播
  useEffect(() => {
    const element = clip.current
    if (!element) return
    element.play().catch((error: unknown) => {
      // 被我們自己的 pause() 打斷（關掉舞台、開發模式重跑 effect）不是瀏覽器不放行，別因此把聲音關掉
      if (error instanceof DOMException && error.name === 'AbortError') return
      element.muted = true
      element.play().catch(() => undefined)
    })
    return () => element.pause()
  }, [])

  return (
    <Dialog title={t('accountSettings.pet.stage.title')} description={t('accountSettings.pet.stage.hint')} size="wide" onClose={onClose}>
      <div className={styles.stage} data-autofocus tabIndex={-1}>
        <div className={styles.wall} aria-hidden="true" />
        <p className={styles.sign} aria-hidden="true">MR.JI</p>
        <div className={styles.beams} aria-hidden="true">
          {BEAMS.map((beam, index) => (
            <span
              key={index}
              className={styles.beam}
              style={{ '--color': beam.color, '--from': `${beam.from}deg`, '--to': `${beam.to}deg`, '--time': `${beam.time}s`, left: `${beam.left}%` } as Spark}
            />
          ))}
        </div>
        <div className={styles.truss} aria-hidden="true" />
        <div className={`${styles.speaker} ${styles.speakerLeft}`} aria-hidden="true" />
        <div className={`${styles.speaker} ${styles.speakerRight}`} aria-hidden="true" />
        <div className={styles.floor} aria-hidden="true"><div className={styles.grid} /></div>
        <div className={styles.glow} aria-hidden="true" />
        <video ref={clip} className={styles.dancer} src={video} playsInline disablePictureInPicture draggable={false} onEnded={onClose} />
        <div className={styles.spot} aria-hidden="true" />
        <div className={styles.sparks} aria-hidden="true">
          {SPARKS.map((spark, index) => <span key={index} className={styles.spark} style={spark} />)}
        </div>
        <div className={styles.crowd} aria-hidden="true">
          {STICKS.map((color, index) => (
            <span key={index} className={styles.stick} style={{ '--color': color, '--i': index } as Spark} />
          ))}
        </div>
        <div className={styles.lip} aria-hidden="true" />
      </div>
      <div className={styles.buttons}>
        <Button variant="outline" onClick={onClose}>{t('accountSettings.pet.stage.close')}</Button>
      </div>
    </Dialog>
  )
}
