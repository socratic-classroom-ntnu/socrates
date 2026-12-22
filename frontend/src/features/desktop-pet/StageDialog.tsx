import { useEffect, useRef } from 'react'
import { Dialog } from '../../components/Dialog'
import { useT } from '../../i18n/useT'
import { Button } from '../../ui'
import dancer from './assets/pet.webm'
import styles from './StageDialog.module.css'
import { STAGE_VIDEO } from './stage'

/** 好感度夠了才開的舞台：布幕、聚光燈，Mr.Ji 在台上跳舞；有影片的話，影片放在他背後的大螢幕上。 */
export function StageDialog({ onClose }: { onClose(): void }) {
  const { t } = useT('shell')
  const dancerClip = useRef<HTMLVideoElement>(null)
  const screenClip = useRef<HTMLVideoElement>(null)

  // 打開舞台就開演：有聲音，按下按鈕就是使用者互動，瀏覽器會放行；不放行的話改成無聲照跳
  useEffect(() => {
    const clips = [dancerClip.current, screenClip.current].filter((clip): clip is HTMLVideoElement => clip !== null)
    for (const clip of clips) {
      clip.play().catch(() => { clip.muted = true; clip.play().catch(() => undefined) })
    }
    return () => { for (const clip of clips) clip.pause() }
  }, [])

  return (
    <Dialog title={t('accountSettings.pet.stage.title')} description={t('accountSettings.pet.stage.hint')} size="wide" onClose={onClose}>
      <div className={styles.stage} data-autofocus tabIndex={-1}>
        <div className={styles.lights} aria-hidden="true" />
        <div className={`${styles.curtain} ${styles.left}`} aria-hidden="true" />
        <div className={`${styles.curtain} ${styles.right}`} aria-hidden="true" />
        <div className={styles.valance} aria-hidden="true" />
        {STAGE_VIDEO && (
          <video ref={screenClip} className={styles.screen} src={STAGE_VIDEO} loop playsInline disablePictureInPicture />
        )}
        <div className={styles.spot} aria-hidden="true" />
        {/* 有影片時聲音交給影片，Mr.Ji 只負責跳舞；沒有影片就用他自己的音樂 */}
        <video ref={dancerClip} className={styles.dancer} src={dancer} loop muted={STAGE_VIDEO !== null} playsInline disablePictureInPicture draggable={false} />
        <div className={styles.floor} aria-hidden="true" />
      </div>
      <div className={styles.buttons}>
        <Button variant="outline" onClick={onClose}>{t('accountSettings.pet.stage.close')}</Button>
      </div>
    </Dialog>
  )
}
