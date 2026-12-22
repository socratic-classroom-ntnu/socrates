import { mixColor, roundedRect } from './art'
import { STEP_FRAMES, type Art, type Game, type GameInput } from './types'

export const WIDTH = 640
export const HEIGHT = 240
export const GROUND = 200
const PLAYER_X = 70
const PLAYER_W = 26
const PLAYER_H = 60
/** 蹲下時的高度；比「中間高度的鳥」的下緣再矮一點，才鑽得過去。 */
const DUCK_H = 30
const SPRITE_H = 76
const GRAVITY = 1800
/** 空中按住「下」時額外往下拉，可以快點落地。 */
const FALL_PULL = 3200
const JUMP_SPEED = 640
const START_SPEED = 260
const MAX_SPEED = 520
/** 跑過這麼遠（分數 150）以後才會出現鳥。 */
const BIRD_AFTER = 1500
/** 鳥比地面快多少（像素／秒）。 */
const BIRD_EXTRA_SPEED = 60
/** 一個晝夜循環跑多遠（分數 1200）。 */
const DAY_LENGTH = 12000

export type ObstacleKind = 'small' | 'tall' | 'double' | 'bird'
/** `lift` 是下緣離地多高：仙人掌是 0，鳥有兩種飛行高度。 */
export type Obstacle = { kind: ObstacleKind; x: number; w: number; h: number; lift: number }
type Cloud = { x: number; y: number; size: number }
type Dust = { x: number; y: number; vx: number; vy: number; life: number }

export interface RunnerState {
  /** 腳底的高度（0 = 站在地上）。 */
  lift: number
  vy: number
  ducking: boolean
  obstacles: Obstacle[]
  /** 到下一個障礙還要跑多遠（像素）。 */
  untilNext: number
  distance: number
  elapsed: number
  over: boolean
  clouds: Cloud[]
  dust: Dust[]
  dustClock: number
  dustCount: number
  random: () => number
}

const speedAt = (elapsed: number) => Math.min(MAX_SPEED, START_SPEED + elapsed * 8)
/** 0 = 白天、1 = 深夜，跑得越遠越暗，再慢慢亮回來。 */
const nightAt = (distance: number) => 0.5 - 0.5 * Math.cos((distance / DAY_LENGTH) * Math.PI * 2)

function create(random: () => number): RunnerState {
  const clouds = Array.from({ length: 4 }, (_, index) => ({ x: index * 170 + random() * 60, y: 24 + random() * 70, size: 0.7 + random() * 0.6 }))
  return {
    lift: 0, vy: 0, ducking: false, obstacles: [], untilNext: 400, distance: 0, elapsed: 0, over: false,
    clouds, dust: [], dustClock: 0, dustCount: 0, random,
  }
}

function spawn(state: RunnerState): Obstacle {
  const x = WIDTH + 20
  if (state.distance > BIRD_AFTER && state.random() < 0.3) {
    // 中間的鳥要蹲下才過得去；高的鳥站著就安全，只有跳起來才會撞到
    return { kind: 'bird', x, w: 36, h: 24, lift: state.random() < 0.5 ? 26 : 78 }
  }
  const kind = (['small', 'tall', 'double'] as const)[Math.min(2, Math.floor(state.random() * 3))]
  const extra = Math.floor(state.random() * 10)
  if (kind === 'small') return { kind, x, w: 18, h: 32 + extra, lift: 0 }
  if (kind === 'tall') return { kind, x, w: 22, h: 46 + extra, lift: 0 }
  return { kind, x, w: 44, h: 34 + extra, lift: 0 }
}

function step(state: RunnerState, input: Pick<GameInput, 'action' | 'down'>, dtMs: number): void {
  if (state.over) return
  const dt = dtMs / 1000
  state.elapsed += dt
  const speed = speedAt(state.elapsed)
  state.ducking = input.down && state.lift === 0
  if (input.action && state.lift === 0) { state.vy = JUMP_SPEED; state.ducking = false }
  if (state.vy !== 0 || state.lift > 0) {
    state.lift += state.vy * dt
    state.vy -= (GRAVITY + (input.down ? FALL_PULL : 0)) * dt
    if (state.lift <= 0) { state.lift = 0; state.vy = 0 }
  }
  const run = speed * dt
  state.distance += run
  for (const obstacle of state.obstacles) obstacle.x -= run + (obstacle.kind === 'bird' ? BIRD_EXTRA_SPEED * dt : 0)
  state.obstacles = state.obstacles.filter(obstacle => obstacle.x + obstacle.w > -10)
  state.untilNext -= run
  if (state.untilNext <= 0) {
    state.obstacles.push(spawn(state))
    // 間隔至少要夠玩家落地後再跳一次
    state.untilNext = speed * 0.8 + state.random() * 320
  }
  stepScenery(state, run, dt)
  if (collides(state)) state.over = true
}

/** 雲和揚塵：只是好看，不影響輸贏。 */
function stepScenery(state: RunnerState, run: number, dt: number): void {
  for (const cloud of state.clouds) {
    cloud.x -= run * 0.12
    if (cloud.x < -90) { cloud.x += WIDTH + 180 + state.random() * 80; cloud.y = 24 + state.random() * 70 }
  }
  state.dustClock -= dt
  if (state.lift === 0 && state.dustClock <= 0) {
    state.dustClock = 0.07
    state.dustCount += 1
    state.dust.push({ x: PLAYER_X + 6, y: GROUND - 1, vx: -30 - (state.dustCount % 3) * 18, vy: -14 - (state.dustCount % 2) * 12, life: 0.4 })
  }
  for (const puff of state.dust) {
    puff.x += puff.vx * dt - run
    puff.y += puff.vy * dt
    puff.life -= dt
  }
  state.dust = state.dust.filter(puff => puff.life > 0)
}

/** 碰撞盒比圖小一圈，擦到邊不算撞到。 */
function collides(state: RunnerState): boolean {
  const height = state.ducking ? DUCK_H : PLAYER_H
  const top = GROUND - state.lift - height + 6
  const bottom = GROUND - state.lift - 2
  const left = PLAYER_X + 5
  const right = PLAYER_X + PLAYER_W - 5
  return state.obstacles.some(obstacle => {
    const inset = obstacle.kind === 'bird' ? 4 : 3
    const obstacleTop = GROUND - obstacle.lift - obstacle.h + 3
    const obstacleBottom = GROUND - obstacle.lift - (obstacle.lift > 0 ? 3 : 0)
    return right > obstacle.x + inset && left < obstacle.x + obstacle.w - inset && bottom > obstacleTop && top < obstacleBottom
  })
}

function drawHills(ctx: CanvasRenderingContext2D, offset: number, base: number, amplitude: number, color: string): void {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(0, GROUND)
  for (let x = 0; x <= WIDTH; x += 16) {
    const wave = 0.5 + 0.5 * Math.sin((x + offset) * 0.011) + 0.4 * Math.sin((x + offset) * 0.027 + 1)
    ctx.lineTo(x, base - amplitude * wave)
  }
  ctx.lineTo(WIDTH, GROUND)
  ctx.closePath()
  ctx.fill()
}

function drawCloud(ctx: CanvasRenderingContext2D, cloud: Cloud, color: string): void {
  ctx.fillStyle = color
  const unit = 14 * cloud.size
  for (const [dx, dy, radius] of [[0, 0, 1], [1.1, -0.5, 1.3], [2.3, 0, 1], [1.2, 0.3, 1.2]] as const) {
    ctx.beginPath()
    ctx.arc(cloud.x + dx * unit, cloud.y + dy * unit, radius * unit * 0.85, 0, Math.PI * 2)
    ctx.fill()
  }
}

function drawScenery(ctx: CanvasRenderingContext2D, state: RunnerState, night: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, GROUND)
  sky.addColorStop(0, mixColor('#60a5fa', '#0b1026', night))
  sky.addColorStop(1, mixColor('#e0f2fe', '#3b2f7a', night))
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, WIDTH, HEIGHT)
  // 晚上才看得到星星，而且一閃一閃
  for (let index = 0; index < 22; index++) {
    ctx.globalAlpha = night * (0.45 + 0.45 * Math.sin(state.elapsed * 2 + index))
    ctx.fillStyle = '#fff'
    ctx.fillRect((index * 97) % WIDTH, (index * 53) % 110, 2, 2)
  }
  ctx.globalAlpha = 1
  // 太陽慢慢變成月亮
  ctx.fillStyle = mixColor('#fde047', '#e2e8f0', night)
  ctx.beginPath()
  ctx.arc(548, 54, 17, 0, Math.PI * 2)
  ctx.fill()
  // 雲用不透明的混色（半透明的圓疊在一起會看到圓的輪廓）
  const cloudColor = mixColor('#ffffff', '#59639c', night)
  for (const cloud of state.clouds) drawCloud(ctx, cloud, cloudColor)
  drawHills(ctx, state.distance * 0.15, GROUND - 26, 34, mixColor('#a5d6c0', '#1b2a5a', night))
  drawHills(ctx, state.distance * 0.4 + 200, GROUND - 6, 22, mixColor('#7cc08f', '#14214a', night))
  ctx.fillStyle = mixColor('#e7d9b0', '#2a2a45', night)
  ctx.fillRect(0, GROUND, WIDTH, HEIGHT - GROUND)
  ctx.fillStyle = mixColor('#a89968', '#6068b8', night)
  ctx.fillRect(0, GROUND, WIDTH, 2)
  // 地上的小石頭和草跟著距離移動，才看得出在跑
  for (let x = -(state.distance % 80); x < WIDTH; x += 80) ctx.fillRect(x + 30, GROUND + 9, 14, 2)
  ctx.fillStyle = mixColor('#86b36a', '#3b6b55', night)
  for (let x = -(state.distance % 130); x < WIDTH; x += 130) {
    ctx.fillRect(x + 70, GROUND + 15, 2, 5)
    ctx.fillRect(x + 74, GROUND + 13, 2, 7)
    ctx.fillRect(x + 78, GROUND + 16, 2, 4)
  }
  for (const puff of state.dust) {
    ctx.globalAlpha = Math.max(0, puff.life / 0.4) * 0.6
    ctx.fillStyle = mixColor('#e7d9b0', '#7a7aa8', night)
    ctx.beginPath()
    ctx.arc(puff.x, puff.y, 2 + (0.4 - puff.life) * 8, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

function drawTrunk(ctx: CanvasRenderingContext2D, x: number, width: number, height: number, body: string, light: string): void {
  ctx.fillStyle = body
  roundedRect(ctx, x, GROUND - height, width, height + 2, width / 2)
  ctx.fill()
  ctx.fillStyle = light
  roundedRect(ctx, x + width * 0.22, GROUND - height + 4, width * 0.2, height - 10, width * 0.1)
  ctx.fill()
}

function drawArm(ctx: CanvasRenderingContext2D, x: number, y: number, side: 1 | -1, rise: number, body: string): void {
  ctx.fillStyle = body
  // 橫的一小段接到樹幹，再往上長一截
  roundedRect(ctx, side === 1 ? x : x - 12, y, 12, 7, 3)
  ctx.fill()
  roundedRect(ctx, side === 1 ? x + 6 : x - 12, y - rise, 7, rise + 7, 3.5)
  ctx.fill()
}

function drawCactus(ctx: CanvasRenderingContext2D, cactus: Obstacle, night: number): void {
  const body = mixColor('#16a34a', '#15803d', night)
  const light = mixColor('#4ade80', '#22c55e', night)
  const trunk = (x: number, width: number, height: number) => drawTrunk(ctx, x, width, height, body, light)
  if (cactus.kind === 'small') {
    trunk(cactus.x, cactus.w, cactus.h)
    return
  }
  if (cactus.kind === 'tall') {
    drawArm(ctx, cactus.x + cactus.w - 2, GROUND - cactus.h * 0.5, 1, 15, body)
    drawArm(ctx, cactus.x + 2, GROUND - cactus.h * 0.7, -1, 12, body)
    trunk(cactus.x, cactus.w, cactus.h)
    return
  }
  trunk(cactus.x + 26, 18, cactus.h * 0.78)
  drawArm(ctx, cactus.x + 16, GROUND - cactus.h * 0.5, 1, 10, body)
  trunk(cactus.x, 18, cactus.h)
}

function drawBird(ctx: CanvasRenderingContext2D, bird: Obstacle, elapsed: number, night: number): void {
  const cx = bird.x + bird.w / 2
  const cy = GROUND - bird.lift - bird.h / 2
  const color = mixColor('#334155', '#cbd5e1', night)
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.ellipse(cx, cy + 2, 14, 6.5, 0, 0, Math.PI * 2)
  ctx.fill()
  // 頭和嘴在左邊（鳥是朝左飛的）
  ctx.beginPath()
  ctx.arc(cx - 13, cy - 1, 5.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = '#f59e0b'
  ctx.beginPath()
  ctx.moveTo(cx - 17, cy - 2)
  ctx.lineTo(cx - 25, cy + 1)
  ctx.lineTo(cx - 17, cy + 2.5)
  ctx.fill()
  ctx.fillStyle = mixColor('#fff', '#0b1026', night)
  ctx.fillRect(cx - 15, cy - 3, 2, 2)
  // 翅膀一上一下
  ctx.fillStyle = color
  const up = Math.floor(elapsed * 9) % 2 === 0
  ctx.beginPath()
  ctx.moveTo(cx - 6, cy)
  ctx.lineTo(cx + 5, cy)
  ctx.lineTo(cx + (up ? 0 : 12), cy + (up ? -17 : 13))
  ctx.closePath()
  ctx.fill()
  ctx.beginPath()
  ctx.moveTo(cx + 12, cy + 2)
  ctx.lineTo(cx + 22, cy - 2)
  ctx.lineTo(cx + 14, cy + 6)
  ctx.closePath()
  ctx.fill()
}

function drawPlayer(ctx: CanvasRenderingContext2D, state: RunnerState, art: Art): void {
  const centerX = PLAYER_X + PLAYER_W / 2
  const feet = GROUND - state.lift + 3
  // 影子：跳得越高越小
  ctx.fillStyle = 'rgba(0,0,0,0.18)'
  ctx.beginPath()
  ctx.ellipse(centerX, GROUND + 4, 22 * Math.max(0.35, 1 - state.lift / 220), 4, 0, 0, Math.PI * 2)
  ctx.fill()
  ctx.save()
  ctx.translate(centerX, feet)
  if (state.over) ctx.rotate(-0.4) // 撞到了：往後倒一點
  const sheet = art.steps
  const still = art.player
  const bob = state.lift === 0 && !state.over ? -Math.abs(Math.sin(state.elapsed * 18)) * 2.5 : 0
  const squash = state.ducking ? 0.56 : 1
  const height = SPRITE_H * squash
  if (sheet) {
    const frameWidth = sheet.width / STEP_FRAMES
    // 在地上輪流換腳；在空中定格
    const frame = state.lift > 0 || state.over ? 2 : Math.floor(state.elapsed * 9) % STEP_FRAMES
    const width = (SPRITE_H * frameWidth) / sheet.height * (state.ducking ? 1.25 : 1)
    ctx.drawImage(sheet, frame * frameWidth, 0, frameWidth, sheet.height, -width / 2, -height + bob, width, height)
  } else if (still) {
    const width = (SPRITE_H * still.width) / still.height
    ctx.drawImage(still, -width / 2, -height + bob, width, height)
  } else {
    ctx.fillStyle = '#1e293b'
    ctx.fillRect(-PLAYER_W / 2, -(state.ducking ? DUCK_H : PLAYER_H) + bob, PLAYER_W, state.ducking ? DUCK_H : PLAYER_H)
  }
  ctx.restore()
}

function draw(ctx: CanvasRenderingContext2D, state: RunnerState, art: Art): void {
  const night = nightAt(state.distance)
  drawScenery(ctx, state, night)
  for (const obstacle of state.obstacles) {
    if (obstacle.kind === 'bird') drawBird(ctx, obstacle, state.elapsed, night)
    else drawCactus(ctx, obstacle, night)
  }
  drawPlayer(ctx, state, art)
}

export const runner: Game<RunnerState> = {
  id: 'runner', width: WIDTH, height: HEIGHT, rewardScore: 300,
  create, step, draw, score: state => Math.floor(state.distance / 10), isOver: state => state.over,
}
