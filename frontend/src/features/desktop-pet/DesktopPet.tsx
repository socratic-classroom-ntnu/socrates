import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '../../i18n/useT'
import { Button, IconButton } from '../../ui'
import petClip from './assets/pet.webm'
import styles from './DesktopPet.module.css'
import { AFFECTION_MAX, rollAffection, useAffection } from './petAffection'
import { GameDialog } from './games/GameDialog'
import { StageDialog } from './StageDialog'
import { STAGE_AFFECTION } from './stage'
import { pickGame } from './games/registry'
import type { GameId } from './games/types'
import { setPetEnabled, usePetEnabled, usePetSupported } from './petPreference'
import { clampPosition, defaultPosition, placementFor, readPosition, savePosition, type PetPosition } from './petPosition'

export const PET_NAME = 'Mr.Ji'

/** 指標移動超過這個距離才算拖曳，否則仍是一般的點擊。 */
const DRAG_THRESHOLD = 5
const NUDGE = 16

const REPLIES = ['day', 'opinion', 'more', 'together', 'idea', 'cheer'] as const

/** 站在視窗底部的桌寵，預設在右下角，可以拖曳到喜歡的位置（位置記在這台瀏覽器）。點小人只會打開／收起角色表；表裡有「跳舞」（影片的聲音）、「互動」（隨機回一句話）、「遊戲」（隨機抽一款小遊戲）三個按鈕，每個動作有機率 +1 好感度（遊戲要達到一定分數才擲）。只在電腦版、且使用者開啟時出現。 */
export function DesktopPet({ accountId }: { accountId: string }) {
  const enabled = usePetEnabled(accountId)
  const supported = usePetSupported()
  if (!enabled || !supported) return null
  return <Mascot accountId={accountId} />
}

function Mascot({ accountId }: { accountId: string }) {
  const { t } = useT('shell')
  const video = useRef<HTMLVideoElement>(null)
  const bubbleTimer = useRef<ReturnType<typeof setTimeout>>()
  const affection = useAffection(accountId)
  const [panelOpen, setPanelOpen] = useState(false)
  const [dancing, setDancing] = useState(false)
  const [hopping, setHopping] = useState(false)
  const [line, setLine] = useState<string | null>(null)
  const [gained, setGained] = useState(false)
  const [stageOpen, setStageOpen] = useState(false)
  const [play, setPlay] = useState<{ id: GameId; attempt: number } | null>(null)
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }))
  // 使用者拖曳後想要的位置（null＝還沒拖過，用預設）；畫面上的位置每次都從它重新算，視窗縮小再放大才會回到原位
  const wanted = useRef<PetPosition | null>(readPosition())
  const place = (width: number, height: number) => clampPosition(wanted.current ?? defaultPosition(width), width, height)
  const [position, setPosition] = useState<PetPosition>(() => place(window.innerWidth, window.innerHeight))
  const positionRef = useRef(position)
  const drag = useRef<{ x: number; y: number; right: number; bottom: number; moved: boolean } | null>(null)
  const justDragged = useRef(false)

  /** 使用者挪動小人：記成「想要的位置」，畫面上的位置另外夾在視窗範圍內。 */
  const move = useCallback((next: PetPosition) => {
    wanted.current = next
    const clamped = clampPosition(next, window.innerWidth, window.innerHeight)
    positionRef.current = clamped
    setPosition(clamped)
  }, [])

  // 視窗大小改變：從想要的位置重新算，縮小時拉回可見範圍，放大後再回到原位
  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight })
      const next = clampPosition(wanted.current ?? defaultPosition(window.innerWidth), window.innerWidth, window.innerHeight)
      positionRef.current = next
      setPosition(next)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 角色表開著時按 Esc 收起來（遊戲、舞台視窗開著時它們自己吃掉 Esc）
  useEffect(() => {
    if (!panelOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPanelOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen])

  // 站著的樣子是影片第一格；不循環、不自己播
  useEffect(() => {
    const clip = video.current
    if (clip) { clip.pause(); clip.currentTime = 0 }
    return () => clearTimeout(bubbleTimer.current)
  }, [])

  const rest = useCallback(() => {
    const clip = video.current
    if (clip) { clip.pause(); clip.muted = true; clip.currentTime = 0 }
    setDancing(false)
  }, [])

  const roll = useCallback(() => setGained(rollAffection(accountId)), [accountId])

  const dance = useCallback(() => {
    const clip = video.current
    if (!clip) return
    clip.muted = false
    clip.currentTime = 0
    setDancing(true)
    clip.play().catch(() => {
      // 沒有互動授權就不能出聲：改成無聲照跳，不要整個卡住
      clip.muted = true
      clip.play().catch(rest)
    })
  }, [rest])

  const say = useCallback((text: string) => {
    clearTimeout(bubbleTimer.current)
    setLine(text)
    setHopping(true)
    bubbleTimer.current = setTimeout(() => { setLine(null); setHopping(false) }, 3000)
  }, [])

  function onDance() {
    setGained(false)
    if (dancing) { rest(); return }
    dance()
    roll()
  }

  function onStage() {
    setGained(false)
    rest()
    setStageOpen(true)
  }

  function onGame() {
    setGained(false)
    setPlay(previous => ({ id: pickGame(), attempt: (previous?.attempt ?? 0) + 1 }))
  }

  function onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return
    justDragged.current = false
    drag.current = { x: event.clientX, y: event.clientY, right: positionRef.current.right, bottom: positionRef.current.bottom, moved: false }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    const start = drag.current
    if (!start) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    start.moved = true
    move({ right: start.right - dx, bottom: start.bottom - dy })
  }

  function onPointerUp(event: React.PointerEvent<HTMLButtonElement>) {
    const start = drag.current
    drag.current = null
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    if (start?.moved) {
      justDragged.current = true
      savePosition(positionRef.current)
    }
  }

  function onPetClick() {
    // 拖曳放開時瀏覽器仍會補一個 click，那不是要開角色表
    if (justDragged.current) { justDragged.current = false; return }
    setPanelOpen(open => !open)
  }

  // 沒有滑鼠也能挪：聚焦在小人上按方向鍵
  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    const { right, bottom } = positionRef.current
    const next = {
      ArrowLeft: { right: right + NUDGE, bottom },
      ArrowRight: { right: right - NUDGE, bottom },
      ArrowUp: { right, bottom: bottom + NUDGE },
      ArrowDown: { right, bottom: bottom - NUDGE },
    }[event.key]
    if (!next) return
    event.preventDefault()
    move(next)
    savePosition(positionRef.current)
  }

  function onInteract() {
    setGained(false)
    say(t(`accountSettings.pet.replies.${REPLIES[Math.floor(Math.random() * REPLIES.length)]}`))
    roll()
  }

  const placement = placementFor(position, viewport.width, viewport.height)

  return (
    <>
    <div className={styles.pet} style={{ right: position.right, bottom: position.bottom }}>
      <div className={styles.stage}>
        {panelOpen && (
          <section className={[styles.panel, placement.panelBelow ? styles.panelBelow : '', placement.panelToRight ? styles.panelToRight : ''].join(' ').trim()} aria-label={PET_NAME}>
            <div className={styles.panelHeader}>
              <strong>{PET_NAME}</strong>
              <IconButton tone="quiet" className={styles.close} label={t('accountSettings.pet.panel.close')} onClick={() => setPanelOpen(false)}><span aria-hidden="true">×</span></IconButton>
            </div>
            <table className={styles.table}>
              <tbody>
                <tr>
                  <th scope="row">{t('accountSettings.pet.panel.name')}</th>
                  <td>{PET_NAME}</td>
                </tr>
                <tr>
                  <th scope="row">{t('accountSettings.pet.panel.affection')}</th>
                  <td>
                    <span className={styles.hearts} role="meter" aria-valuemin={1} aria-valuemax={AFFECTION_MAX} aria-valuenow={affection}
                      aria-label={t('accountSettings.pet.panel.affection')}>
                      {Array.from({ length: AFFECTION_MAX }, (_, index) => (
                        <span key={index} className={index < affection ? `${styles.heart} ${styles.heartOn}` : styles.heart} aria-hidden="true">♥</span>
                      ))}
                    </span>
                    <span className={styles.score}>{affection}/{AFFECTION_MAX}</span>
                  </td>
                </tr>
                <tr>
                  <th scope="row">{t('accountSettings.pet.panel.action')}</th>
                  <td>
                    <div className={styles.actions}>
                      <Button variant={dancing ? 'primary' : 'outline'} className={styles.action} aria-pressed={dancing} onClick={onDance}>
                        {dancing ? t('accountSettings.pet.panel.stop') : t('accountSettings.pet.panel.dance')}
                      </Button>
                      <Button variant="outline" className={styles.action} disabled={dancing} onClick={onInteract}>
                        {t('accountSettings.pet.panel.interact')}
                      </Button>
                      <Button variant="outline" className={styles.action} disabled={dancing} onClick={onGame}>
                        {t('accountSettings.pet.panel.game')}
                      </Button>
                    </div>
                    {affection >= STAGE_AFFECTION && (
                      <div className={`${styles.actions} ${styles.actionsRow}`}>
                        <Button variant="outline" className={styles.action} onClick={onStage}>
                          {t('accountSettings.pet.panel.stage')}
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className={styles.gain} role="status">{gained ? t('accountSettings.pet.gained') : affection >= AFFECTION_MAX ? t('accountSettings.pet.maxed') : ''}</p>
            {/* 訪客進不了個人設定頁，所以收起桌寵的入口放在這裡 */}
            <Button variant="quiet" className={styles.hide} onClick={() => setPetEnabled(accountId, false)}>{t('accountSettings.pet.panel.hide')}</Button>
          </section>
        )}
        {line && <p className={placement.bubbleToRight ? `${styles.bubble} ${styles.bubbleToRight}` : styles.bubble} role="status">{line}</p>}
        <button
          type="button"
          className={[styles.button, dancing ? styles.dancing : '', hopping ? styles.hop : ''].join(' ').trim()}
          onClick={onPetClick}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
          aria-label={t('accountSettings.pet.mascotLabel')}
          aria-expanded={panelOpen}
        >
          <video
            ref={video}
            className={styles.video}
            src={petClip}
            muted
            playsInline
            preload="auto"
            disablePictureInPicture
            draggable={false}
            onEnded={rest}
          />
          {/* 影片外框大半是透明的，只有人物本身吃滑鼠，不然會蓋住背後的頁面按鈕 */}
          <span className={styles.hit} aria-hidden="true" />
        </button>
      </div>
    </div>
    {/* 視窗不能放在 .pet 裡面：那層設了 pointer-events: none，裡面的按鈕會點不到 */}
    {stageOpen && <StageDialog onClose={() => setStageOpen(false)} />}
    {play && <GameDialog key={play.attempt} accountId={accountId} id={play.id} onAgain={onGame} onClose={() => setPlay(null)} />}
    </>
  )
}
