/** 決策因素那一圈的位置。因素只放在中間框的上面或下面（不放左右兩側），間隔才能固定。 */
export type RingSpot = { x: number; y: number; above: boolean; upright: boolean }

/** 中間框和因素之間留白的高度（連線看得到的那一段） */
export const GAP = 40
/** 五、六個因素時，正上、正下那格再往外推，看起來還是一圈 */
const BULGE = 28

/** 水平位置與上下哪一邊，照原本的圓；x、y 是百分比，y 只在量到高度前用。四個用斜角，其他從正上方開始，沒有因素落在左右正側邊。 */
export const ringSpots = (count: number): RingSpot[] => Array.from({ length: count }, (_, index) => {
  const angle = -Math.PI / 2 + ((index + (count === 4 ? 0.5 : 0)) / count) * Math.PI * 2
  const cos = Math.cos(angle), sin = Math.sin(angle)
  return { x: 50 + cos * 35, y: 50 + sin * 37, above: sin < 0, upright: Math.abs(cos) < 0.01 }
})

export type RingLayout = { height: number; center: number; factors: number[] }

/** 每個因素靠中間那一側的邊，離中間框固定 GAP；圖的高度剛好包住。回傳的是各方塊中心的 y（px）。 */
export function ringLayout(spots: RingSpot[], centerHeight: number, heights: number[]): RingLayout {
  const offsets = spots.map((spot, index) => centerHeight / 2 + GAP + heights[index] / 2 + (spots.length >= 5 && spot.upright ? BULGE : 0))
  const reach = (above: boolean) => Math.max(centerHeight / 2, ...spots.flatMap((spot, index) => spot.above === above ? [offsets[index] + heights[index] / 2] : []))
  const center = reach(true)
  return { center, height: center + reach(false), factors: spots.map((spot, index) => center + (spot.above ? -offsets[index] : offsets[index])) }
}
