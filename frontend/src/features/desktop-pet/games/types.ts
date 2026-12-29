export type Dir = 'up' | 'down' | 'left' | 'right'
export type GameId = 'snake' | 'runner' | 'pacman'

export const DIR_LIST: readonly Dir[] = ['up', 'down', 'left', 'right']
export const DELTA: Record<Dir, { dx: number; dy: number }> = {
  up: { dx: 0, dy: -1 }, down: { dx: 0, dy: 1 }, left: { dx: -1, dy: 0 }, right: { dx: 1, dy: 0 },
}
export const OPPOSITE: Record<Dir, Dir> = { up: 'down', down: 'up', left: 'right', right: 'left' }

/**
 * 鍵盤／點擊整理後的輸入：`dir` 是最後按的方向（持續有效）；`presses` 是這一幀之間按過的方向，依序、一個都不漏
 * （一幀內快速連按「上、左」不會只剩最後一個）；`action` 是這一幀剛按下的動作（跳）；
 * `down` 是「下」現在有沒有被按住（跑酷用來蹲下、空中加速落地）。
 */
export type GameInput = { dir: Dir | null; presses: Dir[]; action: boolean; down: boolean }

/**
 * 遊戲用到的圖，還沒載入完時是 null，各遊戲要有程式畫的備用外觀。
 * `player` 是 Mr.Ji 站著的截圖；`steps` 是一排 `STEP_FRAMES` 格他踏步的截圖（跑酷用來跑步）。
 */
export type Art = { player: HTMLImageElement | null; steps: HTMLImageElement | null }
/** `steps` 這張圖橫向有幾格。 */
export const STEP_FRAMES = 6

/**
 * 一款遊戲：狀態是一個可變物件，`step` 直接改它，不碰 DOM，所以不需要瀏覽器就能測。
 * `dt` 是距離上一幀的毫秒數（上限由呼叫端控制）。
 */
export interface Game<State> {
  id: GameId
  width: number
  height: number
  /** 分數達到這個數字，結束時才有機會加好感度。 */
  rewardScore: number
  create(random: () => number): State
  step(state: State, input: GameInput, dt: number): void
  draw(ctx: CanvasRenderingContext2D, state: State, art: Art): void
  score(state: State): number
  isOver(state: State): boolean
}
