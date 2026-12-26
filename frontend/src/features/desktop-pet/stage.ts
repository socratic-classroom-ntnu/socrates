import stageClip from './assets/stage.webm'

/** 好感度升到這幾級時，自動打開舞台、放影片；每一級只會在「升上去」的那一刻演一次。 */
export const STAGE_LEVELS: readonly number[] = [5, 10]

/** 舞台上跳舞的去背 Mr.Ji 影片（含音樂），依觸發的好感度。想換影片：把檔案放進 `assets/` 再改這裡。 */
export const STAGE_VIDEOS: Record<number, string> = {
  5: stageClip,
  10: stageClip,
}

/** 好感度從 `before` 變成 `after` 時，這次跨過的舞台等級（沒跨過回 null）。 */
export function stageReached(before: number, after: number): number | null {
  if (after <= before) return null
  const reached = STAGE_LEVELS.filter(level => before < level && level <= after)
  return reached.length > 0 ? Math.max(...reached) : null
}
