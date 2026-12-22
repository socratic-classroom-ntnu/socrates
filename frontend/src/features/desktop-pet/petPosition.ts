export const PET_WIDTH = 128
export const PET_HEIGHT = 150
/** 角色表的寬度與（含間隙的）高度，用來判斷往哪個方向展開才不會超出視窗。 */
const PANEL_WIDTH = 288
const PANEL_ROOM = 270
const BUBBLE_ROOM = 232

/** 小人右下角離視窗右下角的距離（px）。 */
export type PetPosition = { right: number; bottom: number }

/** 側欄的寬度（含邊距）：預設站在側欄下半部的空白處，不壓在頁面內容上；窗口太窄時由 clampPosition 拉回可見範圍。 */
const DEFAULT_LEFT = 56
const DEFAULT_BOTTOM = 112

/** 沒有存過位置時的預設：視窗左下、側欄導覽與底部按鈕之間的空白處。右下角常有頁面按鈕，所以不放那裡。 */
export function defaultPosition(viewportWidth: number): PetPosition {
  return { right: Math.max(0, viewportWidth - PET_WIDTH - DEFAULT_LEFT), bottom: DEFAULT_BOTTOM }
}

const KEY = 'socrates.desktopPet.position'

export function clampPosition(position: PetPosition, viewportWidth: number, viewportHeight: number): PetPosition {
  return {
    right: Math.round(Math.min(Math.max(0, position.right), Math.max(0, viewportWidth - PET_WIDTH))),
    bottom: Math.round(Math.min(Math.max(0, position.bottom), Math.max(0, viewportHeight - PET_HEIGHT))),
  }
}

/** 使用者拖曳過的位置；沒存過（或壞掉）回 null，由呼叫端用預設。 */
export function readPosition(): PetPosition | null {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (stored && typeof stored === 'object') {
      const { right, bottom } = stored as Record<string, unknown>
      if (typeof right === 'number' && typeof bottom === 'number' && Number.isFinite(right) && Number.isFinite(bottom)) return { right, bottom }
    }
  } catch { /* 壞掉的值就當作沒存過 */ }
  return null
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
