export const PET_WIDTH = 128
export const PET_HEIGHT = 150
/** 角色表的寬度與（含間隙的）高度，用來判斷往哪個方向展開才不會超出視窗。 */
const PANEL_WIDTH = 288
const PANEL_ROOM = 270
const BUBBLE_ROOM = 232

/** 小人右下角離視窗右下角的距離（px）。 */
export type PetPosition = { right: number; bottom: number }

/** 預設在右下角，「意見回饋」圓鈕的左邊。 */
export const DEFAULT_POSITION: PetPosition = { right: 104, bottom: 0 }

const KEY = 'socrates.desktopPet.position'

export function clampPosition(position: PetPosition, viewportWidth: number, viewportHeight: number): PetPosition {
  return {
    right: Math.round(Math.min(Math.max(0, position.right), Math.max(0, viewportWidth - PET_WIDTH))),
    bottom: Math.round(Math.min(Math.max(0, position.bottom), Math.max(0, viewportHeight - PET_HEIGHT))),
  }
}

export function readPosition(): PetPosition {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (stored && typeof stored === 'object') {
      const { right, bottom } = stored as Record<string, unknown>
      if (typeof right === 'number' && typeof bottom === 'number' && Number.isFinite(right) && Number.isFinite(bottom)) return { right, bottom }
    }
  } catch { /* 壞掉的值就當作沒存過 */ }
  return DEFAULT_POSITION
}

export function savePosition(position: PetPosition): void {
  try { localStorage.setItem(KEY, JSON.stringify(position)) } catch { /* 沒存成功就只在這次分頁有效 */ }
}

export type Placement = {
  /** 小人太靠上，角色表改往下展開 */
  panelBelow: boolean
  /** 小人太靠左，角色表改往右展開 */
  panelToRight: boolean
  /** 小人左邊放不下泡泡，改放右邊 */
  bubbleToRight: boolean
}

export function placementFor(position: PetPosition, viewportWidth: number, viewportHeight: number): Placement {
  const top = viewportHeight - position.bottom - PET_HEIGHT
  const left = viewportWidth - position.right - PET_WIDTH
  return {
    panelBelow: top < PANEL_ROOM,
    panelToRight: left + PET_WIDTH < PANEL_WIDTH + 8,
    bubbleToRight: left < BUBBLE_ROOM,
  }
}
