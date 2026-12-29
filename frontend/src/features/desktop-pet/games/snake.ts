import { drawBodyPart, drawRoundFace, roundedRect, type BodyPart } from './art'
import { DELTA, OPPOSITE, type Art, type Dir, type Game, type GameInput } from './types'

export const COLS = 20
export const ROWS = 16
export const CELL = 32
/** 走一格要多久（毫秒）：一開始慢慢走，每吃一個快一點，最快也還跟得上。 */
export const START_INTERVAL = 170
const MIN_INTERVAL = 100
/** 最多先記住幾個還沒走的轉向；再多的按鍵視為手滑。 */
const QUEUE_LIMIT = 3

/** 圖比格子大多少倍：故意超出格子，蛇才看得出是 Mr.Ji。 */
const PART_SCALE: Record<BodyPart, number> = { head: 1.4, body: 1.5, tail: 1.7 }

type Cell = { x: number; y: number }
export interface SnakeState {
  /** 蛇身，第一格是頭。 */
  body: Cell[]
  /** 上一步實際走的方向。 */
  dir: Dir
  /** 按了、還沒走的轉向，依序每走一格用掉一個。 */
  queue: Dir[]
  food: Cell
  eaten: number
  over: boolean
  acc: number
  random: () => number
}

function spawnFood(body: Cell[], random: () => number): Cell | null {
  const taken = new Set(body.map(cell => `${cell.x},${cell.y}`))
  const free: Cell[] = []
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (!taken.has(`${x},${y}`)) free.push({ x, y })
  return free.length ? free[Math.floor(random() * free.length)] : null
}

function create(random: () => number): SnakeState {
  const y = ROWS / 2
  const body = [{ x: 6, y }, { x: 5, y }, { x: 4, y }]
  return { body, dir: 'right', queue: [], food: spawnFood(body, random) as Cell, eaten: 0, over: false, acc: 0, random }
}

function advance(state: SnakeState): void {
  const turn = state.queue.shift()
  if (turn) state.dir = turn
  const { dx, dy } = DELTA[state.dir]
  const head = { x: state.body[0].x + dx, y: state.body[0].y + dy }
  const eating = head.x === state.food.x && head.y === state.food.y
  // 沒吃到東西時尾巴會讓開，所以尾巴那格不算撞到
  const solid = eating ? state.body : state.body.slice(0, -1)
  if (head.x < 0 || head.y < 0 || head.x >= COLS || head.y >= ROWS || solid.some(cell => cell.x === head.x && cell.y === head.y)) {
    state.over = true
    return
  }
  state.body.unshift(head)
  if (!eating) { state.body.pop(); return }
  state.eaten += 1
  const food = spawnFood(state.body, state.random)
  if (food) state.food = food
  else state.over = true // 整張圖都被蛇佔滿了
}

function step(state: SnakeState, input: Pick<GameInput, 'presses'>, dt: number): void {
  if (state.over) return
  // 每個按鍵依序排隊：同方向、或直接回頭的不算；連按「上、左」會在連續兩格各轉一次，不會被吃掉一個
  for (const dir of input.presses) {
    const last = state.queue[state.queue.length - 1] ?? state.dir
    if (dir !== last && dir !== OPPOSITE[last] && state.queue.length < QUEUE_LIMIT) state.queue.push(dir)
  }
  state.acc += dt
  const interval = Math.max(MIN_INTERVAL, START_INTERVAL - state.eaten * 2)
  while (state.acc >= interval && !state.over) {
    state.acc -= interval
    advance(state)
  }
}

function draw(ctx: CanvasRenderingContext2D, state: SnakeState, art: Art): void {
  ctx.fillStyle = '#14301f'
  ctx.fillRect(0, 0, COLS * CELL, ROWS * CELL)
  ctx.fillStyle = 'rgba(255,255,255,0.045)'
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if ((x + y) % 2 === 0) ctx.fillRect(x * CELL, y * CELL, CELL, CELL)
  // 果實：紅蘋果加一片葉子
  const fx = state.food.x * CELL + CELL / 2
  const fy = state.food.y * CELL + CELL / 2
  ctx.fillStyle = '#ef4444'
  ctx.beginPath()
  ctx.arc(fx, fy + 1, CELL * 0.34, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#4ade80'
  ctx.fillRect(fx, fy - CELL * 0.42, 5, 8)
  // 從尾巴畫到頭，頭疊在最上面，圖會超出格子。頭是 Mr.Ji 的頭，中間是上半身，最後一節是雙腳；
  // 頭、身體和腳都順著前進方向轉（往下走時頭就是倒著的）
  const last = state.body.length - 1
  for (let index = last; index >= 0; index--) {
    const cell = state.body[index]
    const x = cell.x * CELL
    const y = cell.y * CELL
    const head = index === 0
    if (!art.steps) { // 有圖就直接畫圖；沒圖才墊一格色塊
      ctx.fillStyle = head ? '#facc15' : index % 2 ? '#34d399' : '#10b981'
      roundedRect(ctx, x + 1, y + 1, CELL - 2, CELL - 2, CELL * 0.3)
      ctx.fill()
    }
    const ahead = head ? { x: state.dir === 'right' ? 1 : state.dir === 'left' ? -1 : 0, y: state.dir === 'down' ? 1 : state.dir === 'up' ? -1 : 0 }
      : { x: state.body[index - 1].x - cell.x, y: state.body[index - 1].y - cell.y }
    const part: BodyPart = head ? 'head' : index === last ? 'tail' : 'body'
    const angle = Math.atan2(ahead.x, -ahead.y)
    if (art.steps) drawBodyPart(ctx, art.steps, part, x + CELL / 2, y + CELL / 2, CELL * PART_SCALE[part], angle)
    else if (art.player) drawRoundFace(ctx, art.player, x + 4, y + 4, CELL - 8)
  }
}

export const snake: Game<SnakeState> = {
  id: 'snake', width: COLS * CELL, height: ROWS * CELL, rewardScore: 5,
  create, step, draw, score: state => state.eaten, isOver: state => state.over,
}
