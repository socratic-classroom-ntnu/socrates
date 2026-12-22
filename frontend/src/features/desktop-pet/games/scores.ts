import { rollAffection } from '../petAffection'
import { GAMES } from './registry'
import type { GameId } from './types'

const KEY = 'socrates.desktopPet.gameBest'

function readAll(): Partial<Record<GameId, number>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (typeof parsed !== 'object' || parsed === null) return {}
    const result: Partial<Record<GameId, number>> = {}
    for (const [id, value] of Object.entries(parsed)) if (id in GAMES && typeof value === 'number' && Number.isFinite(value)) result[id as GameId] = value
    return result
  } catch { return {} }
}

export const readBest = (id: GameId): number => readAll()[id] ?? 0

export type GameResult = { best: number; isNewBest: boolean; gained: boolean }

/** 一場遊戲結束：記最高分；分數夠高才擲一次好感度（和跳舞、互動同一個機率）。 */
export function finishGame(id: GameId, score: number, random: () => number = Math.random): GameResult {
  const previous = readBest(id)
  const isNewBest = score > previous
  const best = isNewBest ? score : previous
  if (isNewBest) {
    try { localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [id]: best })) } catch { /* 沒存成功就只在這次分頁有效 */ }
  }
  const gained = score >= GAMES[id].rewardScore && rollAffection(random)
  return { best, isNewBest, gained }
}
