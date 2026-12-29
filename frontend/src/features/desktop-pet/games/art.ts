import playerUrl from './player.png'
import stepsUrl from './player-dance.png'
import { STEP_FRAMES, type Art } from './types'

const cache = new Map<string, Promise<HTMLImageElement | null>>()

function load(url: string): Promise<HTMLImageElement | null> {
  let loading = cache.get(url)
  if (!loading) {
    loading = new Promise(resolve => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => resolve(null)
      image.src = url
    })
    cache.set(url, loading)
  }
  return loading
}

/** 載入 Mr.Ji 的截圖；失敗的那張就是 null，遊戲改用程式畫的備用外觀。 */
export function loadArt(): Promise<Art> {
  return Promise.all([load(playerUrl), load(stepsUrl)]).then(([player, steps]) => ({ player, steps }))
}

/** 畫 Mr.Ji 的頭和肩膀（截圖上半部的正方形），給格子太小、放不下全身的遊戲用。 */
export function drawFace(ctx: CanvasRenderingContext2D, player: HTMLImageElement, x: number, y: number, size: number): void {
  const side = player.width * 0.6
  ctx.drawImage(player, player.width * 0.2, 0, side, side, x, y, size, size)
}

export function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

/** 把臉裁成圓形再畫上去（吃豆人的主角、蛇身都用）。 */
export function drawRoundFace(ctx: CanvasRenderingContext2D, player: HTMLImageElement, x: number, y: number, size: number): void {
  ctx.save()
  ctx.beginPath()
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2)
  ctx.clip()
  drawFace(ctx, player, x, y, size)
  ctx.restore()
}

/** 兩個 `#rrggbb` 顏色之間取一個比例（0 = a，1 = b）。 */
export function mixColor(a: string, b: string, t: number): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16)
  const part = (at: number) => Math.round(channel(a, at) + (channel(b, at) - channel(a, at)) * t)
  return `rgb(${part(0)},${part(1)},${part(2)})`
}

export type BodyPart = 'head' | 'body' | 'tail'

/** 跳舞圖第 3 格（雙手叉腰、最緊湊的一格）裡，頭／上半身／雙腿各自的範圍，單位是 150 像素高的原圖。 */
const PART_FRAME = 2
const PART_CROP: Record<BodyPart, { x: number; y: number; w: number; h: number }> = {
  head: { x: 48, y: 6, w: 32, h: 32 },
  body: { x: 33, y: 36, w: 64, h: 56 },
  tail: { x: 41, y: 92, w: 42, h: 58 },
}

/**
 * 把 Mr.Ji 切成頭、身體、腳三段，畫在以 (cx, cy) 為中心、邊長 `size` 的格子裡（蛇用）。
 * `angle` 是轉動的角度：0 表示「前方」朝上，頭朝前、腳朝後。
 */
export function drawBodyPart(
  ctx: CanvasRenderingContext2D, sheet: HTMLImageElement, part: BodyPart, cx: number, cy: number, size: number, angle: number,
): void {
  const unit = sheet.height / 150
  const crop = PART_CROP[part]
  const frameWidth = sheet.width / STEP_FRAMES
  const fit = Math.min(size / crop.w, size / crop.h)
  ctx.save()
  ctx.translate(cx, cy)
  ctx.rotate(angle)
  ctx.drawImage(
    sheet, PART_FRAME * frameWidth + crop.x * unit, crop.y * unit, crop.w * unit, crop.h * unit,
    (-crop.w * fit) / 2, (-crop.h * fit) / 2, crop.w * fit, crop.h * fit,
  )
  ctx.restore()
}

/** 頭加上半身（跳舞圖第 3 格的頭到腰，約 64×86）。 */
const UPPER_CROP = { x: 33, y: 6, w: 64, h: 86 }

/**
 * 吃豆人的主角：Mr.Ji 的頭和上半身，站在以 (cx, cy) 為中心、邊長 `size` 的格子上，比格子高一些。
 * `lean` 是身體往前進方向傾的角度（弧度），`squash` 是「咬」的那一下壓扁多少（1 = 沒壓）。
 */
export function drawUpperBody(
  ctx: CanvasRenderingContext2D, sheet: HTMLImageElement, cx: number, cy: number, size: number, lean: number, squash: number,
): void {
  const unit = sheet.height / 150
  const frameWidth = sheet.width / STEP_FRAMES
  const height = size * 1.55
  const width = (height * UPPER_CROP.w) / UPPER_CROP.h
  ctx.save()
  ctx.translate(cx, cy + size * 0.5) // 腳底（腰）貼著格子下緣
  ctx.rotate(lean)
  ctx.scale(1, squash)
  ctx.drawImage(
    sheet, PART_FRAME * frameWidth + UPPER_CROP.x * unit, UPPER_CROP.y * unit, UPPER_CROP.w * unit, UPPER_CROP.h * unit,
    -width / 2, -height, width, height,
  )
  ctx.restore()
}
