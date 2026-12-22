import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { Dialog } from '../../../components/Dialog'
import { useT } from '../../../i18n/useT'
import { Button } from '../../../ui'
import { loadArt } from './art'
import { GAMES } from './registry'
import { finishGame, readBest, type GameResult } from './scores'
import type { Art, Dir, GameId } from './types'
import styles from './GameDialog.module.css'

type Phase = 'ready' | 'playing' | 'paused' | 'over'

const KEY_DIR: Record<string, Dir> = {
  ArrowUp: 'up', w: 'up', W: 'up', ArrowDown: 'down', s: 'down', S: 'down',
  ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right',
}
/** 實體按鍵（不受 Shift、大小寫、輸入法影響）對應的方向。 */
const CODE_DIR: Record<string, Dir> = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down',
  ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
}
const dirOf = (event: KeyboardEvent): Dir | undefined => CODE_DIR[event.code] ?? KEY_DIR[event.key]
/** 跑酷的「蹲下」：↓、S，或按住 Shift。 */
const isDuckKey = (event: KeyboardEvent) => dirOf(event) === 'down' || event.key === 'Shift'
const keyId = (event: KeyboardEvent) => event.code || event.key
/** 一幀最多往前推這麼久；切分頁回來時不會一口氣跳很遠。 */
const MAX_FRAME_MS = 50

type Props = { accountId: string; id: GameId; onAgain(): void; onClose(): void }

/** 抽到的那一款遊戲的視窗：按任意方向鍵／空白鍵／點一下開始，P 暫停，結束時記最高分並擲好感度。 */
export function GameDialog({ accountId, id, onAgain, onClose }: Props) {
  const { t } = useT('shell')
  const game = GAMES[id]
  const canvas = useRef<HTMLCanvasElement>(null)
  const run = useRef({ phase: 'ready' as Phase, dir: null as Dir | null, presses: [] as Dir[], action: false, down: false })
  // 高解析度螢幕上用實際像素畫，線條才不會糊
  const scale = Math.max(1, Math.round(window.devicePixelRatio || 1))
  // 玩到一半縮放瀏覽器或換螢幕只會讓 scale 變：畫的時候讀最新值，不要因此重建遊戲
  const scaleRef = useRef(scale)
  scaleRef.current = scale
  const [phase, setPhase] = useState<Phase>('ready')
  const [score, setScore] = useState(0)
  const [best, setBest] = useState(() => readBest(accountId, id))
  const [result, setResult] = useState<(GameResult & { won: boolean; score: number }) | null>(null)

  const change = useCallback((next: Phase) => { run.current.phase = next; setPhase(next) }, [])
  const start = useCallback(() => { if (run.current.phase === 'ready') change('playing') }, [change])
  const togglePause = useCallback(() => {
    if (run.current.phase === 'playing') change('paused')
    else if (run.current.phase === 'paused') change('playing')
  }, [change])

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    const state = game.create(Math.random)
    let art: Art = { player: null, steps: null }
    let alive = true
    let raf = 0
    let last = performance.now()
    let shown = 0
    void loadArt().then(loaded => { if (alive) art = loaded })
    const frame = (now: number) => {
      const dt = Math.max(0, Math.min(MAX_FRAME_MS, now - last))
      last = now
      const live = run.current
      if (live.phase === 'playing') {
        game.step(state, { dir: live.dir, presses: live.presses.splice(0), action: live.action, down: live.down }, dt)
        live.action = false
        const current = game.score(state)
        if (current !== shown) { shown = current; setScore(current) }
        if (game.isOver(state)) {
          const finished = finishGame(accountId, id, current)
          setBest(finished.best)
          setResult({ ...finished, won: 'won' in state && state.won === true, score: current })
          change('over')
        }
      }
      if (ctx) { ctx.setTransform(scaleRef.current, 0, 0, scaleRef.current, 0, 0); game.draw(ctx, state, art) }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => { alive = false; cancelAnimationFrame(raf) }
  }, [game, id, accountId, change])

  useEffect(() => {
    // 目前按住的「蹲下」鍵；用集合記，才不會因為 Shift 等組合鍵讓放開的事件對不上而一直蹲著
    const held = new Set<string>()
    function onKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const live = run.current
      if (live.phase === 'over') return
      if (isDuckKey(event)) { held.add(keyId(event)); live.down = true }
      const dir = dirOf(event)
      if (dir) {
        event.preventDefault()
        if (live.phase === 'paused') return
        live.dir = dir
        if (live.presses.length < 8) live.presses.push(dir)
        if (dir === 'up') live.action = true
        start()
      } else if (event.key === ' ') {
        // 焦點在按鈕上（例如右上角的 ×、結束畫面的按鈕）時，空白鍵是按下那顆按鈕，不能吃掉
        if (event.target instanceof Element && event.target.closest('button')) return
        event.preventDefault()
        if (live.phase === 'paused') return
        live.action = true
        start()
      } else if (event.key === 'p' || event.key === 'P') {
        event.preventDefault()
        togglePause()
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      held.delete(keyId(event))
      held.delete(event.key)
      run.current.down = held.size > 0
    }
    // 切到別的視窗或分頁就先暫停，回來才不會一下子就死了；放開的按鍵事件也收不到，所以順便把「按住」清掉
    const pauseAway = () => {
      held.clear()
      run.current.down = false
      if (run.current.phase === 'playing') change('paused')
    }
    const onVisibility = () => { if (document.hidden) pauseAway() }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', pauseAway)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', pauseAway)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [change, start, togglePause])

  function onStagePointerDown() {
    const live = run.current
    if (live.phase === 'ready') start()
    else if (live.phase === 'paused') togglePause()
    else if (live.phase === 'playing') live.action = true
  }

  const name = t(`accountSettings.pet.games.${id}.name`)
  return (
    <Dialog title={name} description={t(`accountSettings.pet.games.${id}.hint`)} size="wide" onClose={onClose}>
      <div className={styles.scores}>
        <span>{t('accountSettings.pet.games.score')}<strong>{score}</strong></span>
        <span>{t('accountSettings.pet.games.best')}<strong>{best}</strong></span>
      </div>
      <div className={styles.stage} style={{ '--w': game.width, '--h': game.height } as CSSProperties} data-autofocus tabIndex={-1} onPointerDown={onStagePointerDown}>
        <canvas ref={canvas} className={styles.canvas} width={game.width * scale} height={game.height * scale} aria-label={name} />
        {phase === 'ready' && <p className={styles.overlay}>{t('accountSettings.pet.games.ready')}</p>}
        {phase === 'paused' && <p className={styles.overlay}>{t('accountSettings.pet.games.paused')}</p>}
        {phase === 'over' && result && (
          <div className={styles.overlay} role="status" onPointerDown={event => event.stopPropagation()}>
            <strong className={styles.headline}>{t(result.won ? 'accountSettings.pet.games.won' : 'accountSettings.pet.games.over')}</strong>
            <span>{t('accountSettings.pet.games.score')}{result.score}</span>
            {result.isNewBest && <span>{t('accountSettings.pet.games.newBest')}</span>}
            {result.gained && <span>{t('accountSettings.pet.gained')}</span>}
            <span className={styles.buttons}>
              <Button variant="primary" onClick={onAgain}>{t('accountSettings.pet.games.again')}</Button>
              <Button variant="outline" onClick={onClose}>{t('accountSettings.pet.panel.close')}</Button>
            </span>
          </div>
        )}
      </div>
    </Dialog>
  )
}
