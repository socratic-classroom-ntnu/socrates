export const PET_WIDTH = 128
export const PET_HEIGHT = 150
/** 角色表的寬度，用來判斷往左還是往右展開。 */
const PANEL_WIDTH = 288
const BUBBLE_ROOM = 232
/** 還沒量到角色表真正高度時的估計值（英文、中文約 295 px，西班牙文 333 px）。 */
export const PANEL_HEIGHT_ESTIMATE = 300
/** 角色表跟小人之間的空隙、跟視窗邊緣至少留的距離。 */
const PANEL_GAP = 10
const VIEWPORT_MARGIN = 8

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
  /** 角色表的上緣離小人頭頂的距離（px，負的代表在小人上方）：用角色表實際高度算，上下放得下的那邊優先，都放不下就夾在視窗內 */
  panelTop: number
  /** 角色表最高多少 px：視窗再矮也不超出畫面，超過的部分在表內捲動 */
  panelMaxHeight: number
  /** 小人太靠左，角色表改往右展開 */
  panelToRight: boolean
  /** 小人左邊放不下泡泡，改放右邊 */
  bubbleToRight: boolean
}

/**
 * 角色表放在小人上方；上方放不下改放下方；兩邊都放不下（矮視窗）就選空間大的那邊，再整個夾進視窗，
 * 角色表比視窗還高時用 panelMaxHeight 限制高度、表內捲動，保證每個按鈕都按得到。
 */
export function placementFor(position: PetPosition, viewportWidth: number, viewportHeight: number, panelHeight = PANEL_HEIGHT_ESTIMATE): Placement {
  const panelMaxHeight = Math.max(0, viewportHeight - VIEWPORT_MARGIN * 2)
  const height = Math.min(panelHeight, panelMaxHeight)
  const figureTop = viewportHeight - position.bottom - PET_HEIGHT
  const figureBottom = viewportHeight - position.bottom
  const roomAbove = figureTop - PANEL_GAP - VIEWPORT_MARGIN
  const roomBelow = viewportHeight - figureBottom - PANEL_GAP - VIEWPORT_MARGIN
  const above = roomAbove >= height || (roomBelow < height && roomAbove >= roomBelow)
  const wanted = above ? figureTop - PANEL_GAP - height : figureBottom + PANEL_GAP
  const absoluteTop = Math.min(Math.max(wanted, VIEWPORT_MARGIN), Math.max(VIEWPORT_MARGIN, viewportHeight - VIEWPORT_MARGIN - height))
  const left = viewportWidth - position.right - PET_WIDTH
  return {
    panelTop: Math.round(absoluteTop - figureTop),
    panelMaxHeight,
    panelToRight: left + PET_WIDTH < PANEL_WIDTH + 8,
    bubbleToRight: left < BUBBLE_ROOM,
  }
}
