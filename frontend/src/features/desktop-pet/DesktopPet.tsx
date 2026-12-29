import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useT } from '../../i18n/useT'
import { Button, IconButton } from '../../ui'
import styles from './DesktopPet.module.css'
import { AFFECTION_MAX, rollAffection, useAffection } from './petAffection'
import { GameDialog } from './games/GameDialog'
import { PetFigure, prefersStillness, type Motion } from './PetFigure'
import { StageDialog } from './StageDialog'
import { STAGE_VIDEOS, stageReached } from './stage'
import { pickGame } from './games/registry'
import type { GameId } from './games/types'
import { setPetEnabled, usePetEnabled, usePetSupported } from './petPreference'
import { clampPosition, defaultPosition, PANEL_HEIGHT_ESTIMATE, placementFor, readPosition, savePosition, type PetPosition } from './petPosition'

export const PET_NAME = 'Mr.Ji'

/** 指標移動超過這個距離才算拖曳，否則仍是一般的點擊。 */
const DRAG_THRESHOLD = 5
const NUDGE = 16

const REPLIES = ['day', 'opinion', 'more', 'together', 'idea', 'cheer'] as const

/** 站在視窗底部的桌寵，預設在左下側欄的空白處，可以拖曳到喜歡的位置（位置記在這台瀏覽器）。點小人只會打開／收起角色表；表裡有「跳舞」（影片的聲音）、「互動」（隨機回一句話）、「遊戲」（隨機抽一款小遊戲）三個按鈕，每個動作有機率 +1 好感度（遊戲要達到一定分數才擲），升到 5、10 時自動打開舞台播影片。小人平常站著輕輕動，出現時揮手、互動時跳一下、好感度 +1 時歡呼。只在電腦版、且使用者開啟時出現。 */
export function DesktopPet({ accountId }: { accountId: string }) {
  const enabled = usePetEnabled(accountId)
  const supported = usePetSupported()
  if (!enabled || !supported) return null
  // 換帳號就整個重來：好感度、舞台進度、位置都不會從上一個人接下去
  return <Mascot key={accountId} accountId={accountId} />
}

function Mascot({ accountId }: { accountId: string }) {
  const { t } = useT('shell')
  const video = useRef<HTMLVideoElement>(null)
  const bubbleTimer = useRef<ReturnType<typeof setTimeout>>()
  const affection = useAffection(accountId)
  const [panelOpen, setPanelOpen] = useState(false)
  // 一出現先揮個手（要求減少動態的人直接站著）
  const [motion, setMotion] = useState<Motion>(() => ({ name: prefersStillness() ? 'idle' : 'wave', take: 0 }))
  const dancing = motion.name === 'dance'
  const act = useCallback((name: Motion['name']) => setMotion(previous => ({ name, take: previous.take + 1 })), [])
  // 好感度剛加了，等手上的動作做完（小遊戲、舞台關掉）再歡呼
  const [cheerPending, setCheerPending] = useState(false)
  const [line, setLine] = useState<string | null>(null)
  const [gained, setGained] = useState(false)
  const [stageLevel, setStageLevel] = useState<number | null>(null)
  // 好感度剛升到舞台等級、但小遊戲還開著：等遊戲關掉再開舞台，不疊在一起
  const [stagePending, setStagePending] = useState<number | null>(null)
  const lastAffection = useRef(affection)
  const panel = useRef<HTMLElement>(null)
  const [panelHeight, setPanelHeight] = useState(PANEL_HEIGHT_ESTIMATE)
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

  // 好感度升到舞台等級（5、10）：自動開舞台。不管是跳舞、互動或小遊戲加的，只看數字從哪升到哪
  useEffect(() => {
    const before = lastAffection.current
    const reached = stageReached(before, affection)
    lastAffection.current = affection
    if (reached !== null) setStagePending(reached) // 舞台本身就是慶祝
    else if (affection > before) setCheerPending(true)
  }, [affection])

  useEffect(() => {
    if (stagePending === null || play) return
    clearTimeout(bubbleTimer.current)
    setLine(null)
    const clip = video.current
    if (clip) { clip.pause(); clip.muted = true; clip.currentTime = 0 }
    act('idle')
    setCheerPending(false)
    setPanelOpen(false)
    setStageLevel(stagePending)
    setStagePending(null)
  }, [stagePending, play, act])

  useEffect(() => {
    if (!cheerPending || play || stagePending !== null || stageLevel !== null || motion.name !== 'idle') return
    setCheerPending(false)
    act('cheer')
  }, [cheerPending, play, stagePending, stageLevel, motion, act])

  // 量角色表真正的高度（語言不同高度不同），位置才放得準；jsdom 量不到（0）就用估計值
  useLayoutEffect(() => {
    const element = panel.current
    if (!panelOpen || !element) return
    const measure = () => { if (element.offsetHeight > 0) setPanelHeight(element.offsetHeight) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [panelOpen])

  // 角色表開著時按 Esc 收起來（遊戲、舞台視窗開著時它們自己吃掉 Esc）
  useEffect(() => {
    if (!panelOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPanelOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [panelOpen])

  useEffect(() => () => clearTimeout(bubbleTimer.current), [])

  const rest = useCallback(() => {
    const clip = video.current
    if (clip) { clip.pause(); clip.muted = true; clip.currentTime = 0 }
    act('idle')
  }, [act])

  const roll = useCallback(() => setGained(rollAffection(accountId)), [accountId])

  const dance = useCallback(() => {
    const clip = video.current
    if (!clip) return
    clip.muted = false
    clip.currentTime = 0
    act('dance')
    clip.play().catch(() => {
      // 沒有互動授權就不能出聲：改成無聲照跳，不要整個卡住
      clip.muted = true
      clip.play().catch(rest)
    })
  }, [act, rest])

  const say = useCallback((text: string) => {
    clearTimeout(bubbleTimer.current)
    setLine(text)
    bubbleTimer.current = setTimeout(() => setLine(null), 3000)
  }, [])

  function onDance() {
    setGained(false)
    if (dancing) { rest(); return }
    dance()
    roll()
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
    act('jump')
    roll()
  }

  const placement = placementFor(position, viewport.width, viewport.height, panelHeight)

  return (
    <>
    <div className={styles.pet} style={{ right: position.right, bottom: position.bottom }}>
      <div className={styles.stage}>
        {panelOpen && (
          <section ref={panel} className={placement.panelToRight ? `${styles.panel} ${styles.panelToRight}` : styles.panel} style={{ top: placement.panelTop, maxHeight: placement.panelMaxHeight }} aria-label={PET_NAME}>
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
          className={dancing ? `${styles.button} ${styles.dancing}` : styles.button}
          onClick={onPetClick}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onKeyDown={onKeyDown}
          aria-label={t('accountSettings.pet.mascotLabel')}
          aria-expanded={panelOpen}
        >
          <PetFigure motion={motion} danceRef={video} onDone={rest} />
          {/* 影片外框大半是透明的，只有人物本身吃滑鼠，不然會蓋住背後的頁面按鈕 */}
          <span className={styles.hit} aria-hidden="true" />
        </button>
      </div>
    </div>
    {/* 視窗不能放在 .pet 裡面：那層設了 pointer-events: none，裡面的按鈕會點不到 */}
    {stageLevel !== null && <StageDialog video={STAGE_VIDEOS[stageLevel]} onClose={() => setStageLevel(null)} />}
    {play && <GameDialog key={play.attempt} accountId={accountId} id={play.id} onAgain={onGame} onClose={() => setPlay(null)} />}
    </>
  )
}
