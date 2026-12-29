import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

// 回饋按鈕浮在頁面底部固定的東西上方（手機的底部導覽、對話頁的輸入區，spec P2）。
// 那些元素只要加 data-feedback-avoid，不必 import 這個模組；這裡找出佔住右下角的那幾個，取最高的頂端
const SELECTOR = '[data-feedback-avoid]'
export const GAP = 12

/**
 * 圓鈕的大小與位置（px）：base 是離視窗底部、right 是離右邊。
 * 電腦版外框的 --app-floating-clearance（styles/app-shell.css）= base + size + GAP，改這裡要一起改那裡（placement.test.ts 會擋）。
 */
export const FAB_DESKTOP = { size: 56, right: 28, base: 28 } as const
export const FAB_PHONE = { size: 44, right: 16, base: 16 } as const
const NEAR_BOTTOM = 160

export function bottomOffset(base: number, buttonWidth: number, right: number): number {
  // iPhone 鍵盤打開時 innerHeight 會跟著變矮，固定在底部的東西仍照整個版面高度排
  const height = Math.max(window.innerHeight, document.documentElement.clientHeight)
  const width = window.innerWidth
  let offset = base
  const rects = Array.from(document.querySelectorAll<HTMLElement>(SELECTOR), element => element.getBoundingClientRect())
    .filter(rect => rect.width > 0 && rect.height > 0 && rect.top < height
      && rect.right > width - right - buttonWidth && rect.left < width - right)
    // 由下往上：讓開輸入區之後，圓鈕（高度同寬度）可能正好壓到它上面那一則提示，要再往上讓
    .sort((a, b) => b.bottom - a.bottom)
  for (const rect of rects) {
    const covered = rect.bottom > height - offset - buttonWidth
    if (rect.bottom >= height - NEAR_BOTTOM || covered) offset = Math.max(offset, height - rect.top + GAP)
  }
  return offset
}

/** 按鈕的 bottom（px）：頁面變動、捲動、視窗大小改變時重算。 */
export function useFloatingBottom(base: number, buttonWidth: number, right: number, enabled: boolean): number {
  const [bottom, setBottom] = useState(base)
  const placed = useRef(base)
  useLayoutEffect(() => {
    if (!enabled) return
    let frame = 0
    // 位置沒變就不碰 React：頁面一直在變（例如對話逐字出現）時，每次只多量一下
    const place = (now = false) => {
      const next = bottomOffset(base, buttonWidth, right)
      if (next === placed.current) return
      placed.current = next
      if (now) flushSync(() => setBottom(next))
      else setBottom(next)
    }
    const update = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => place())
    }
    place()
    // 頁面剛換上底部導覽或輸入區：在瀏覽器畫出來之前就讓開。等下一個影格再量，那一格會先畫出疊在一起的樣子，
    // 手機忙著載入時一格可能很久
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => place(true)) : null
    observer?.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] })
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    // iPhone 收起鍵盤可能只通知 visualViewport
    const viewport = window.visualViewport
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      viewport?.removeEventListener('resize', update)
      viewport?.removeEventListener('scroll', update)
    }
  }, [base, buttonWidth, right, enabled])
  return enabled ? bottom : base
}
