import { AFFECTION_MIN, rollAffection } from '../petAffection'
import { CELL, MAZE, PLAYER_MS, ROWS as MAZE_ROWS, pacman, type PacmanState } from './pacman'
import { GAME_IDS, GAMES, pickGame } from './registry'
import { runner, type Obstacle } from './runner'
import { finishGame, readBest } from './scores'
import { COLS, ROWS, START_INTERVAL, snake } from './snake'
import type { Dir, GameInput } from './types'

const none: GameInput = { dir: null, presses: [], action: false, down: false }
const press = (...dirs: Dir[]): GameInput => ({ dir: dirs[dirs.length - 1], presses: dirs, action: false, down: false })
const jump: GameInput = { dir: null, presses: [], action: true, down: false }
const duck: GameInput = { dir: 'down', presses: [], action: false, down: true }

describe('picking a game', () => {
  test('maps a random number to one of the three games', () => {
    expect(GAME_IDS).toEqual(['snake', 'runner', 'pacman'])
    expect(pickGame(() => 0)).toBe('snake')
    expect(pickGame(() => 0.5)).toBe('runner')
    expect(pickGame(() => 0.99)).toBe('pacman')
    expect(pickGame(() => 1)).toBe('pacman')
  })
})

describe('snake', () => {
  const fixed = () => 0
  test('moves one cell per interval and keeps its length', () => {
    const state = snake.create(fixed)
    const head = { ...state.body[0] }
    snake.step(state, none, START_INTERVAL - 1)
    expect(state.body[0]).toEqual(head)
    snake.step(state, none, 1)
    expect(state.body[0]).toEqual({ x: head.x + 1, y: head.y })
    expect(state.body).toHaveLength(3)
  })

  test('cannot turn straight back into itself', () => {
    const state = snake.create(fixed)
    snake.step(state, press('left'), START_INTERVAL)
    expect(state.dir).toBe('right')
    snake.step(state, press('up'), START_INTERVAL)
    expect(state.dir).toBe('up')
  })

  test('quick key presses are all kept: up then left turns twice, one cell apart', () => {
    const state = snake.create(fixed)
    const start = { ...state.body[0] }
    snake.step(state, press('up', 'left'), 0) // 一幀之內連按兩個鍵
    snake.step(state, none, START_INTERVAL)
    expect(state.dir).toBe('up')
    snake.step(state, none, START_INTERVAL)
    expect(state.dir).toBe('left')
    expect(state.body[0]).toEqual({ x: start.x - 1, y: start.y - 1 }) // 先往上一格，再往左一格
  })

  test('presses that do nothing are dropped and the queue is short', () => {
    const state = snake.create(fixed)
    snake.step(state, press('right', 'left', 'up', 'up', 'down', 'left', 'up'), 0)
    // right 是原方向、left 是回頭、第二個 up 重複、down 與 up 相反；剩下 up、left、up
    expect(state.queue).toEqual(['up', 'left', 'up'])
    snake.step(state, press('down', 'left', 'down', 'left', 'down'), 0)
    expect(state.queue).toEqual(['up', 'left', 'up']) // 已經滿了，再多按的不收
  })

  test('draws Mr.Ji as head, upper body (middle) and legs (tail)', () => {
    const state = snake.create(fixed)
    state.body = [{ x: 5, y: 5 }, { x: 4, y: 5 }, { x: 3, y: 5 }, { x: 2, y: 5 }]
    const crops: number[] = []
    const ctx = new Proxy({}, {
      get: (_target, prop) => (prop === 'drawImage' ? (_image: unknown, _sx: number, sy: number) => { crops.push(sy) } : () => undefined),
      set: () => true,
    }) as unknown as CanvasRenderingContext2D
    const sheet = { width: 762, height: 150 } as HTMLImageElement
    snake.draw(ctx, state, { player: null, steps: sheet })
    // 從尾巴畫到頭：腳、身體、身體、頭，每一段取自圖上不同的高度
    expect(crops).toHaveLength(4)
    const [tail, bodyA, bodyB, head] = crops
    expect(bodyA).toBe(bodyB)
    expect(head).toBeLessThan(bodyA)
    expect(bodyA).toBeLessThan(tail)
  })

  test('the board is bigger than before', () => {
    expect(snake.width).toBeGreaterThanOrEqual(600)
    expect(ROWS).toBeGreaterThan(10)
  })

  test('eating food grows the snake, scores and moves the food', () => {
    const state = snake.create(fixed)
    state.food = { x: state.body[0].x + 1, y: state.body[0].y }
    snake.step(state, none, START_INTERVAL)
    expect(snake.score(state)).toBe(1)
    expect(state.body).toHaveLength(4)
    expect(state.food).not.toEqual(state.body[0])
  })

  test('hitting the wall ends the game', () => {
    const state = snake.create(fixed)
    for (let i = 0; i < COLS; i++) snake.step(state, none, START_INTERVAL)
    expect(snake.isOver(state)).toBe(true)
  })

  test('hitting its own body ends the game', () => {
    const state = snake.create(fixed)
    state.body = [{ x: 5, y: 5 }, { x: 5, y: 6 }, { x: 6, y: 6 }, { x: 6, y: 5 }, { x: 6, y: 4 }]
    state.dir = 'up'
    state.food = { x: 0, y: 0 }
    snake.step(state, press('right'), START_INTERVAL)
    expect(snake.isOver(state)).toBe(true)
  })

  test('the tail cell is free when the snake is not eating', () => {
    const state = snake.create(fixed)
    state.body = [{ x: 5, y: 5 }, { x: 5, y: 6 }, { x: 6, y: 6 }, { x: 6, y: 5 }]
    state.dir = 'up'
    state.food = { x: 0, y: 0 }
    snake.step(state, press('right'), START_INTERVAL)
    expect(snake.isOver(state)).toBe(false)
  })

  test('starts at a relaxed pace, then speeds up as it eats and stops after game over', () => {
    expect(START_INTERVAL).toBeGreaterThanOrEqual(160)
    const state = snake.create(fixed)
    state.eaten = 10
    snake.step(state, none, START_INTERVAL - 20)
    expect(state.body[0].x).toBe(7)
    state.over = true
    snake.step(state, none, 1000)
    expect(state.body[0].x).toBe(7)
  })
})

describe('runner', () => {
  test('stays on the ground until the player jumps, then lands again', () => {
    const state = runner.create(() => 0.5)
    runner.step(state, none, 16)
    expect(state.lift).toBe(0)
    runner.step(state, jump, 16)
    expect(state.lift).toBeGreaterThan(0)
    for (let i = 0; i < 80; i++) runner.step(state, none, 16)
    expect(state.lift).toBe(0)
  })

  test('cannot jump again in mid-air', () => {
    const state = runner.create(() => 0.5)
    runner.step(state, jump, 16)
    runner.step(state, none, 100)
    const vy = state.vy
    runner.step(state, jump, 16)
    expect(state.vy).toBeLessThan(vy)
  })

  test('scores distance, spawns obstacles and speeds up', () => {
    const state = runner.create(() => 0.5)
    const early = state.distance
    for (let i = 0; i < 200; i++) runner.step(state, { dir: null, presses: [], action: state.lift === 0 && state.obstacles.some(o => o.x < 200), down: false }, 16)
    expect(state.distance).toBeGreaterThan(early)
    expect(runner.score(state)).toBe(Math.floor(state.distance / 10))
    expect(state.obstacles.length + (state.untilNext > 0 ? 1 : 0)).toBeGreaterThan(0)
  })

  const cactus: Obstacle = { kind: 'tall', x: 70, w: 24, h: 40, lift: 0 }

  test('running into a cactus ends the game', () => {
    const state = runner.create(() => 0.5)
    state.obstacles.push({ ...cactus })
    runner.step(state, none, 16)
    expect(runner.isOver(state)).toBe(true)
  })

  test('jumping over a cactus survives', () => {
    const state = runner.create(() => 0.5)
    state.obstacles.push({ ...cactus, x: 140 })
    runner.step(state, jump, 16)
    for (let i = 0; i < 60 && !runner.isOver(state); i++) runner.step(state, none, 16)
    expect(runner.isOver(state)).toBe(false)
  })

  describe('birds', () => {
    const lowBird: Obstacle = { kind: 'bird', x: 70, w: 36, h: 24, lift: 26 }
    const highBird: Obstacle = { kind: 'bird', x: 70, w: 36, h: 24, lift: 78 }
    const pass = (state: ReturnType<typeof runner.create>, input: GameInput) => {
      for (let i = 0; i < 40 && !runner.isOver(state); i++) runner.step(state, input, 16)
    }

    test('a bird at head height hits a standing player but not one who ducks', () => {
      const standing = runner.create(() => 0.5)
      standing.obstacles.push({ ...lowBird })
      pass(standing, none)
      expect(runner.isOver(standing)).toBe(true)
      const ducking = runner.create(() => 0.5)
      ducking.obstacles.push({ ...lowBird })
      pass(ducking, duck)
      expect(runner.isOver(ducking)).toBe(false)
      expect(ducking.ducking).toBe(true)
    })

    test('a high bird flies over a standing player', () => {
      const state = runner.create(() => 0.5)
      state.obstacles.push({ ...highBird })
      pass(state, none)
      expect(runner.isOver(state)).toBe(false)
    })

    test('birds only show up after the player has run a while', () => {
      const early = runner.create(() => 0.1)
      early.untilNext = 0
      runner.step(early, none, 16)
      expect(early.obstacles.map(o => o.kind)).not.toContain('bird')
      const later = runner.create(() => 0.1)
      later.distance = 2000
      later.untilNext = 0
      runner.step(later, none, 16)
      expect(later.obstacles.map(o => o.kind)).toContain('bird')
    })
  })

  test('holding down in the air drops faster, and ducking only happens on the ground', () => {
    const framesToLand = (input: GameInput) => {
      const state = runner.create(() => 0.5)
      runner.step(state, jump, 16)
      expect(state.ducking).toBe(false)
      let frames = 0
      while (state.lift > 0 && frames < 200) { runner.step(state, input, 16); frames += 1 }
      return frames
    }
    expect(framesToLand(duck)).toBeLessThan(framesToLand(none))
    const grounded = runner.create(() => 0.5)
    runner.step(grounded, duck, 16)
    expect(grounded.ducking).toBe(true)
  })
})

describe('pacman maze', () => {
  const house = (x: number, y: number) => MAZE[y][x] === 'G'
  const walkable = (x: number, y: number) => MAZE[y]?.[x] !== undefined && !'#-'.includes(MAZE[y][x]) && !house(x, y)
  const around = (x: number, y: number) => [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].filter(([nx, ny]) => walkable(nx, ny))

  test('is rectangular, mirrored left to right, and every walkable cell can be reached from the start', () => {
    expect(new Set(MAZE.map(row => row.length)).size).toBe(1)
    for (const row of MAZE) expect([...row].reverse().join('')).toBe(row)
    const state = pacman.create(() => 0)
    const seen = new Set<string>()
    const queue = [[state.player.x, state.player.y]]
    while (queue.length) {
      const [x, y] = queue.pop() as number[]
      if (seen.has(`${x},${y}`) || !walkable(x, y)) continue
      seen.add(`${x},${y}`)
      queue.push(...around(x, y))
    }
    const floor = MAZE.flatMap((row, y) => [...row].filter((_, x) => walkable(x, y))).length
    expect(seen.size).toBe(floor)
  })

  test('has no dead ends, so a ghost can never trap the player in a corridor', () => {
    MAZE.forEach((row, y) => [...row].forEach((_, x) => { if (walkable(x, y)) expect(around(x, y).length).toBeGreaterThanOrEqual(2) }))
  })

  test('has a ghost house with a door, three ghosts inside and a bar under the maze for the HUD', () => {
    expect(MAZE.join('')).toContain('-')
    expect(MAZE.join('').split('').filter(char => char === 'G')).toHaveLength(3)
    expect(pacman.height).toBe((MAZE_ROWS + 1) * CELL)
  })
})

describe('pacman', () => {
  const keepAway = (state: PacmanState) => state.ghosts.forEach(ghost => { ghost.delay = 1e9 })

  test('eats dots for 10 points and goes through walls never', () => {
    const state = pacman.create(() => 0)
    keepAway(state)
    const start = { x: state.player.x, y: state.player.y }
    pacman.step(state, press('left'), PLAYER_MS)
    expect(state.player.x).toBe(start.x - 1)
    expect(state.score).toBe(10)
    pacman.step(state, press('up'), PLAYER_MS) // 上面是牆：照原方向繼續走
    expect(state.player.y).toBe(start.y)
    expect(state.player.x).toBe(start.x - 2)
  })

  test('a power pellet scares the ghosts and eating one is worth 200', () => {
    const state = pacman.create(() => 0)
    state.player.x = 1; state.player.y = 10; state.player.prev = { x: 1, y: 10 }
    state.player.dir = state.player.want = 'down'
    pacman.step(state, none, PLAYER_MS)
    expect(state.scared).toBeGreaterThan(0)
    expect(state.score).toBe(50)
    const ghost = state.ghosts[0]
    ghost.delay = 0; ghost.x = state.player.x + 1; ghost.y = state.player.y; ghost.prev = { x: ghost.x, y: ghost.y }
    state.player.dir = state.player.want = 'right'
    pacman.step(state, none, PLAYER_MS)
    expect(state.score).toBe(50 + 10 + 200)
    expect(state.ghosts[0].delay).toBeGreaterThan(0)
  })

  test('touching a ghost costs a life and resets positions; the third ends the game', () => {
    const state = pacman.create(() => 0)
    for (let life = 3; life > 0; life--) {
      const ghost = state.ghosts[0]
      ghost.delay = 0; ghost.x = state.player.x - 1; ghost.y = state.player.y; ghost.prev = { x: ghost.x, y: ghost.y }
      state.player.dir = state.player.want = 'left'
      state.freeze = 0
      pacman.step(state, none, PLAYER_MS)
      expect(state.lives).toBe(life - 1)
    }
    expect(pacman.isOver(state)).toBe(true)
    expect(state.won).toBe(false)
  })

  test('swapping places with a ghost also counts as a hit', () => {
    const state = pacman.create(() => 0)
    const ghost = state.ghosts[0]
    ghost.delay = 0; ghost.x = state.player.x - 1; ghost.y = state.player.y
    ghost.prev = { x: ghost.x, y: ghost.y }
    state.player.dir = state.player.want = 'left'
    pacman.step(state, none, PLAYER_MS)
    expect(state.lives).toBe(2)
  })

  test('freezes briefly after losing a life', () => {
    const state = pacman.create(() => 0)
    state.freeze = 1000
    const x = state.player.x
    pacman.step(state, press('left'), 150)
    expect(state.player.x).toBe(x)
    expect(state.freeze).toBe(850)
  })

  test('clearing the last dot wins the game', () => {
    const state = pacman.create(() => 0)
    keepAway(state)
    state.cells = state.cells.map(row => row.map(cell => (cell === '.' || cell === 'o' ? ' ' : cell)))
    state.cells[state.player.y][state.player.x - 1] = '.'
    state.dots = 1
    pacman.step(state, press('left'), PLAYER_MS)
    expect(state.won).toBe(true)
    expect(pacman.isOver(state)).toBe(true)
  })

  test('the player cannot walk through the ghost-house door', () => {
    const state = pacman.create(() => 0)
    keepAway(state)
    state.player.x = 8; state.player.y = 3; state.player.prev = { x: 8, y: 3 }
    state.player.dir = state.player.want = 'down'
    pacman.step(state, none, PLAYER_MS)
    expect(state.player.y).toBe(3)
  })

  test('ghosts start in the house and leave through the door one at a time', () => {
    const state = pacman.create(() => 0)
    const spot = (index: number) => ({ x: state.ghosts[index].x, y: state.ghosts[index].y })
    expect(state.ghosts.map((_, index) => spot(index).y)).toEqual([5, 5, 5])
    const center = { x: 8, y: 5 }
    const door = { x: 8, y: 4 }
    pacman.step(state, none, 290)
    expect(spot(0)).toEqual(center) // 第一隻先走到屋子正中間
    pacman.step(state, none, 290)
    expect(spot(0)).toEqual(door)
    pacman.step(state, none, 290)
    expect(spot(0)).toEqual({ x: 8, y: 3 }) // 出了門
    expect(spot(1)).toEqual(center) // 第二隻還在屋裡等
    expect(state.ghosts[1].delay).toBeGreaterThan(0)
  })

  test('counts every dot and pellet at the start', () => {
    const state = pacman.create(() => 0)
    expect(state.dots).toBe(MAZE.join('').split('').filter(char => char === '.' || char === 'o').length)
  })
})

const ME = 'account-1'

describe('finishing a game', () => {
  test('remembers only the best score per game', () => {
    expect(readBest(ME, 'snake')).toBe(0)
    expect(finishGame(ME, 'snake', 3, () => 0.9)).toMatchObject({ best: 3, isNewBest: true })
    expect(finishGame(ME, 'snake', 2, () => 0.9)).toMatchObject({ best: 3, isNewBest: false })
    expect(finishGame(ME, 'snake', 7, () => 0.9)).toMatchObject({ best: 7, isNewBest: true })
    expect(readBest(ME, 'snake')).toBe(7)
    expect(readBest(ME, 'runner')).toBe(0)
  })

  test('a low score never rolls for affection', () => {
    const random = jest.fn(() => 0)
    expect(finishGame(ME, 'snake', GAMES.snake.rewardScore - 1, random).gained).toBe(false)
    expect(random).not.toHaveBeenCalled()
  })

  test('a high enough score rolls the usual affection chance', () => {
    expect(finishGame(ME, 'snake', GAMES.snake.rewardScore, () => 0.9).gained).toBe(false)
    expect(finishGame(ME, 'snake', GAMES.snake.rewardScore, () => 0).gained).toBe(true)
    expect(rollAffection(ME, () => 1)).toBe(false)
    expect(AFFECTION_MIN).toBe(1)
  })

  test('keeps the best score and the affection per account', () => {
    finishGame(ME, 'snake', 9, () => 0)
    expect(readBest('account-2', 'snake')).toBe(0)
    expect(readBest(ME, 'snake')).toBe(9)
    expect(rollAffection('account-2', () => 1)).toBe(false)
  })

  test('ignores a damaged saved value', () => {
    localStorage.setItem('socrates.desktopPet.gameBest:account-1', '{"snake":"lots","runner":12,"ghost":5}')
    expect(readBest(ME, 'snake')).toBe(0)
    expect(readBest(ME, 'runner')).toBe(12)
    localStorage.setItem('socrates.desktopPet.gameBest:account-1', 'not json')
    expect(readBest(ME, 'runner')).toBe(0)
  })
})
