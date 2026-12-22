import { drawRoundFace, drawUpperBody } from './art'
import { DELTA, DIR_LIST, OPPOSITE, type Art, type Dir, type Game } from './types'

/** `#` 牆、`.` 豆子、`o` 大力丸、`P` 玩家起點、`G` 鬼屋裡鬼的位置、`-` 鬼屋的門（只有鬼出得去）。 */
export const MAZE = [
  '#################',
  '#o......#......o#',
  '#.###.#.#.#.###.#',
  '#.....#...#.....#',
  '#.###.##-##.###.#',
  '#.....#GGG#.....#',
  '#.###.#####.###.#',
  '#.....#...#.....#',
  '#.###.#.#.#.###.#',
  '#.......#.......#',
  '#.###.#####.###.#',
  '#o......P......o#',
  '#################',
]
export const COLS = MAZE[0].length
export const ROWS = MAZE.length
export const CELL = 40
/** 迷宮下面多一列，放剩幾條命和大力丸剩多久。 */
const HUD_ROWS = 1

/** 走一格要多久（毫秒）：玩家比鬼快一點，鬼被嚇到時最慢。 */
export const PLAYER_MS = 230
const GHOST_MS = 290
const SCARED_GHOST_MS = 400
const SCARED_TOTAL_MS = 7000
const FREEZE_MS = 1400
/** 鬼一隻一隻從鬼屋出來，間隔這麼久。 */
const RELEASE_MS = 3500
const LIVES = 3
const COLORS = ['#ef4444', '#f472b6', '#38bdf8']

type Pos = { x: number; y: number }
type Walker = Pos & { prev: Pos; dir: Dir; acc: number }
type Ghost = Walker & { home: Pos; delay: number }

export interface PacmanState {
  cells: string[][]
  player: Walker & { want: Dir }
  ghosts: Ghost[]
  start: Pos
  dots: number
  score: number
  lives: number
  scared: number
  freeze: number
  over: boolean
  won: boolean
  random: () => number
}

/** 門對玩家和在外面的鬼都是牆；只有鬼屋裡的鬼出門時，由 `leaveHouse` 直接帶出去。 */
const isWall = (cells: string[][], x: number, y: number) => cells[y]?.[x] === undefined || cells[y][x] === '#' || cells[y][x] === '-'

function find(char: string): Pos {
  const y = MAZE.findIndex(row => row.includes(char))
  return { x: MAZE[y].indexOf(char), y }
}

const GHOST_STARTS: Pos[] = MAZE.flatMap((row, y) => [...row].flatMap((char, x) => (char === 'G' ? [{ x, y }] : [])))
/** 鬼屋正中間：被吃掉的鬼回到這裡。 */
const HOUSE = GHOST_STARTS[Math.floor(GHOST_STARTS.length / 2)]
const DOOR = find('-')

const walker = (pos: Pos, dir: Dir): Walker => ({ ...pos, prev: { ...pos }, dir, acc: 0 })

const inHouse = (pos: Pos) => pos.y === HOUSE.y && pos.x >= GHOST_STARTS[0].x && pos.x <= GHOST_STARTS[GHOST_STARTS.length - 1].x

/** 鬼還在鬼屋裡（或剛站在門上）時的走法：先走到正中間，再直直往上出門。 */
function leaveHouse(ghost: Pos): Dir | null {
  if (inHouse(ghost)) return ghost.x < HOUSE.x ? 'right' : ghost.x > HOUSE.x ? 'left' : 'up'
  if (ghost.x === DOOR.x && ghost.y === DOOR.y) return 'up'
  return null
}

function placeActors(state: PacmanState): void {
  state.player = { ...walker(state.start, 'left'), want: 'left' }
  state.ghosts = GHOST_STARTS.map((pos, index) => ({ ...walker(pos, 'up'), home: HOUSE, delay: index * RELEASE_MS }))
  state.scared = 0
}

function create(random: () => number): PacmanState {
  const cells = MAZE.map(row => [...row].map(char => (char === 'P' || char === 'G' ? ' ' : char)))
  const dots = cells.flat().filter(char => char === '.' || char === 'o').length
  const state = { cells, dots, score: 0, lives: LIVES, scared: 0, freeze: 0, over: false, won: false, random, start: find('P') } as PacmanState
  placeActors(state)
  return state
}

function ghostDir(state: PacmanState, ghost: Ghost, index: number): Dir {
  const leaving = leaveHouse(ghost)
  if (leaving) return leaving
  const open = DIR_LIST.filter(dir => !isWall(state.cells, ghost.x + DELTA[dir].dx, ghost.y + DELTA[dir].dy))
  const ahead = open.filter(dir => dir !== OPPOSITE[ghost.dir])
  const pool = ahead.length ? ahead : open
  const wander = state.scared > 0 || state.random() < (index === 0 ? 0.1 : 0.3)
  if (wander) return pool[Math.floor(state.random() * pool.length)]
  const gap = (dir: Dir) => Math.abs(ghost.x + DELTA[dir].dx - state.player.x) + Math.abs(ghost.y + DELTA[dir].dy - state.player.y)
  return pool.reduce((best, dir) => (gap(dir) < gap(best) ? dir : best))
}

/** 玩家和鬼同格、或剛好對穿而過，都算碰到。 */
function meets(state: PacmanState, ghost: Ghost): boolean {
  const { player } = state
  if (ghost.x === player.x && ghost.y === player.y) return true
  return ghost.x === player.prev.x && ghost.y === player.prev.y && player.x === ghost.prev.x && player.y === ghost.prev.y
}

function resolveHits(state: PacmanState): void {
  for (const ghost of state.ghosts) {
    if (!meets(state, ghost)) continue
    if (state.scared > 0) {
      state.score += 200
      Object.assign(ghost, walker(ghost.home, 'up'), { delay: 2000 })
      continue
    }
    state.lives -= 1
    if (state.lives <= 0) { state.over = true; return }
    placeActors(state)
    state.freeze = FREEZE_MS
    return
  }
}

function movePlayer(state: PacmanState): void {
  const { player } = state
  player.prev = { x: player.x, y: player.y }
  if (!isWall(state.cells, player.x + DELTA[player.want].dx, player.y + DELTA[player.want].dy)) player.dir = player.want
  const nx = player.x + DELTA[player.dir].dx
  const ny = player.y + DELTA[player.dir].dy
  if (isWall(state.cells, nx, ny)) return
  player.x = nx
  player.y = ny
  const here = state.cells[ny][nx]
  if (here !== '.' && here !== 'o') return
  state.cells[ny][nx] = ' '
  state.dots -= 1
  state.score += here === 'o' ? 50 : 10
  if (here === 'o') state.scared = SCARED_TOTAL_MS
  if (state.dots === 0) { state.won = true; state.over = true }
}

function moveGhost(state: PacmanState, ghost: Ghost, index: number): void {
  ghost.prev = { x: ghost.x, y: ghost.y }
  ghost.dir = ghostDir(state, ghost, index)
  ghost.x += DELTA[ghost.dir].dx
  ghost.y += DELTA[ghost.dir].dy
}

function step(state: PacmanState, input: { dir: Dir | null }, dt: number): void {
  if (state.over) return
  if (input.dir) state.player.want = input.dir
  if (state.freeze > 0) { state.freeze = Math.max(0, state.freeze - dt); return }
  state.scared = Math.max(0, state.scared - dt)
  state.player.acc += dt
  while (state.player.acc >= PLAYER_MS && !state.over && state.freeze === 0) {
    state.player.acc -= PLAYER_MS
    movePlayer(state)
    resolveHits(state)
  }
  state.ghosts.forEach((ghost, index) => {
    if (state.over || state.freeze > 0) return
    if (ghost.delay > 0) { ghost.delay = Math.max(0, ghost.delay - dt); return }
    const interval = state.scared > 0 ? SCARED_GHOST_MS : GHOST_MS
    ghost.acc += dt
    while (ghost.acc >= interval && !state.over && state.freeze === 0) {
      ghost.acc -= interval
      moveGhost(state, ghost, index)
      resolveHits(state)
    }
  })
}

const lerp = (from: number, to: number, t: number) => from + (to - from) * t
const WALL = '#3b6cff'
const BACKDROP = '#070b1a'
const HEADING: Record<Dir, number> = { right: 0, down: Math.PI / 2, left: Math.PI, up: -Math.PI / 2 }

/** 牆畫成霓虹管線：先畫一條粗的藍線，再用背景色畫細一點的線蓋在中間，只剩兩側的亮邊。 */
function drawWalls(ctx: CanvasRenderingContext2D, cells: string[][]): void {
  const wall = (x: number, y: number) => cells[y]?.[x] === '#'
  const segments: Array<[number, number, number, number]> = []
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (!wall(x, y)) continue
      const cx = x * CELL + CELL / 2
      const cy = y * CELL + CELL / 2
      segments.push([cx, cy, cx, cy]) // 單獨一格也要有點
      if (wall(x + 1, y)) segments.push([cx, cy, cx + CELL, cy])
      if (wall(x, y + 1)) segments.push([cx, cy, cx, cy + CELL])
    }
  }
  ctx.lineCap = 'round'
  const stroke = (color: string, width: number) => {
    ctx.strokeStyle = color
    ctx.lineWidth = width
    ctx.beginPath()
    for (const [x1, y1, x2, y2] of segments) { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2) }
    ctx.stroke()
  }
  ctx.shadowColor = WALL
  ctx.shadowBlur = 10
  stroke(WALL, CELL * 0.62)
  ctx.shadowBlur = 0
  stroke(BACKDROP, CELL * 0.62 - 7)
  // 鬼屋的門
  ctx.fillStyle = '#f9a8d4'
  ctx.fillRect(DOOR.x * CELL + 3, DOOR.y * CELL + CELL / 2 - 2, CELL - 6, 4)
}

function drawGhost(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, look: Dir, scared: boolean, flash: boolean, tick: number): void {
  const radius = CELL * 0.38
  const cx = x + CELL / 2
  const top = y + CELL / 2 - radius
  const bottom = y + CELL / 2 + radius
  ctx.fillStyle = flash ? '#f8fafc' : color
  ctx.beginPath()
  ctx.arc(cx, y + CELL / 2, radius, Math.PI, 0)
  ctx.lineTo(cx + radius, bottom)
  // 下緣的波浪；跟著時間左右晃，看起來在飄
  const humps = 3
  const width = (radius * 2) / humps
  const sway = Math.sin(tick / 120) * 2
  for (let hump = 0; hump < humps; hump++) {
    const startX = cx + radius - hump * width
    ctx.quadraticCurveTo(startX - width / 4, bottom + 5 + sway, startX - width / 2, bottom)
    ctx.quadraticCurveTo(startX - (width * 3) / 4, bottom - 5 - sway, startX - width, bottom)
  }
  ctx.lineTo(cx - radius, y + CELL / 2)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = scared ? '#fde68a' : '#fff'
  const { dx, dy } = DELTA[look]
  for (const eye of [-1, 1]) {
    const ex = cx + eye * radius * 0.38
    const ey = top + radius * 0.8
    if (scared) { ctx.fillRect(ex - 2, ey - 2, 4, 4); continue }
    ctx.beginPath()
    ctx.arc(ex, ey, radius * 0.27, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#1d4ed8'
    ctx.beginPath()
    ctx.arc(ex + dx * 2.5, ey + dy * 2.5, radius * 0.13, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#fff'
  }
}

/** 吃豆人的樣子：圓形缺一個嘴巴，嘴巴開合、朝著前進的方向；缺口以外是 Mr.Ji 的臉，外圈鑲金邊。 */
function drawPlayer(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, heading: number, mouth: number, art: Art): void {
  const cx = x + size / 2
  const cy = y + size / 2
  if (art.steps) {
    // Mr.Ji 的頭和上半身：嘴一開一合改成身體一壓一彈，往左右走時身體往前傾
    const open = Math.min(1, Math.max(0, (mouth / Math.PI - 0.04) / 0.17))
    const lean = heading === 0 ? 0.16 : heading === Math.PI ? -0.16 : 0
    ctx.fillStyle = 'rgba(250, 204, 21, 0.28)' // 腳下一圈淡金色，在牆邊也看得清楚
    ctx.beginPath()
    ctx.ellipse(cx, cy + size * 0.5, size * 0.5, size * 0.16, 0, 0, Math.PI * 2)
    ctx.fill()
    drawUpperBody(ctx, art.steps, cx, cy, size, lean, 1 - open * 0.12)
    return
  }
  const shape = () => {
    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.arc(cx, cy, size / 2, heading + mouth, heading + Math.PI * 2 - mouth)
    ctx.closePath()
  }
  if (art.player) {
    ctx.save()
    shape()
    ctx.clip()
    drawRoundFace(ctx, art.player, x, y, size)
    ctx.restore()
  } else {
    ctx.fillStyle = '#facc15'
    shape()
    ctx.fill()
  }
  ctx.strokeStyle = '#facc15'
  ctx.lineWidth = 3
  ctx.lineJoin = 'round'
  shape()
  ctx.stroke()
}

function drawHud(ctx: CanvasRenderingContext2D, state: PacmanState, art: Art): void {
  const top = ROWS * CELL
  ctx.fillStyle = BACKDROP
  ctx.fillRect(0, top, COLS * CELL, HUD_ROWS * CELL)
  // 剩下的命：一個個小的 Mr.Ji
  const size = CELL * 0.62
  for (let life = 0; life < state.lives; life++) drawPlayer(ctx, CELL * 0.6 + life * CELL * 0.85, top + (CELL - size) / 2, size, 0, 0.18 * Math.PI, art)
  // 大力丸的剩餘時間
  if (state.scared > 0) {
    const full = CELL * 4
    const left = COLS * CELL - CELL * 0.6 - full
    ctx.fillStyle = 'rgba(59,108,255,0.25)'
    ctx.fillRect(left, top + CELL * 0.38, full, CELL * 0.24)
    ctx.fillStyle = '#60a5fa'
    ctx.fillRect(left, top + CELL * 0.38, (full * state.scared) / SCARED_TOTAL_MS, CELL * 0.24)
  }
}

function draw(ctx: CanvasRenderingContext2D, state: PacmanState, art: Art): void {
  const tick = performance.now()
  ctx.fillStyle = BACKDROP
  ctx.fillRect(0, 0, COLS * CELL, (ROWS + HUD_ROWS) * CELL)
  drawWalls(ctx, state.cells)
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const char = state.cells[y][x]
      if (char !== '.' && char !== 'o') continue
      ctx.fillStyle = '#fbd5a5'
      ctx.beginPath()
      // 大力丸會一脹一縮
      ctx.arc(x * CELL + CELL / 2, y * CELL + CELL / 2, char === 'o' ? 8 + Math.sin(tick / 160) * 2 : 3.5, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  const at = (actor: Walker, interval: number) => {
    const t = Math.min(1, actor.acc / interval)
    return { x: lerp(actor.prev.x, actor.x, t) * CELL, y: lerp(actor.prev.y, actor.y, t) * CELL }
  }
  state.ghosts.forEach((ghost, index) => {
    const pos = at(ghost, state.scared > 0 ? SCARED_GHOST_MS : GHOST_MS)
    // 還沒輪到出門的鬼在鬼屋裡輕輕上下晃
    const bob = ghost.delay > 0 ? Math.sin(tick / 200 + index * 2) * 3 : 0
    // 快解除驚嚇時閃一下提醒
    const flash = state.scared > 0 && state.scared < 1800 && Math.floor(state.scared / 220) % 2 === 0
    drawGhost(ctx, pos.x, pos.y + bob, state.scared > 0 ? '#2f56d8' : COLORS[index % COLORS.length], ghost.dir, state.scared > 0, flash, tick)
  })
  // 剛失去一條命的暫停期間，主角閃爍
  const blink = state.freeze > 0 && Math.floor(state.freeze / 150) % 2 === 0
  if (!blink) {
    const me = at(state.player, PLAYER_MS)
    const size = CELL * 0.9
    const mouth = (0.04 + 0.17 * Math.abs(Math.sin(tick / 90))) * Math.PI
    drawPlayer(ctx, me.x + (CELL - size) / 2, me.y + (CELL - size) / 2, size, HEADING[state.player.dir], mouth, art)
  }
  drawHud(ctx, state, art)
}

export const pacman: Game<PacmanState> = {
  id: 'pacman', width: COLS * CELL, height: (ROWS + HUD_ROWS) * CELL, rewardScore: 300,
  create, step, draw, score: state => state.score, isOver: state => state.over,
}
