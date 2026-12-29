import { pacman } from './pacman'
import { runner } from './runner'
import { snake } from './snake'
import type { Game, GameId } from './types'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const GAMES: Record<GameId, Game<any>> = { snake, runner, pacman }
export const GAME_IDS = Object.keys(GAMES) as GameId[]

/** 按「遊戲」時隨機抽一款。`random` 讓測試可以指定結果。 */
export function pickGame(random: () => number = Math.random): GameId {
  return GAME_IDS[Math.min(GAME_IDS.length - 1, Math.floor(random() * GAME_IDS.length))]
}
