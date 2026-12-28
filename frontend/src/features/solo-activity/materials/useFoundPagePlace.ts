import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { OpenedPage } from './useSoloSearch'

/** The box that scrolls `element`: the column on a computer, the sheet on a phone. */
function scrollerOf(element: HTMLElement | null): HTMLElement | null {
  for (let box = element?.parentElement ?? null; box; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) return box
  }
  return null
}

/** Opening a found page over the results moves focus to its 返回; going back puts the results where
 * they were, with focus on the result that opened it. A page still open after a switch of tabs takes
 * no focus. Returns where the results are scrolled now, to keep with the page. */
export function useFoundPagePlace(page: OpenedPage | null, results: RefObject<HTMLElement>, back: RefObject<HTMLButtonElement>): () => number {
  const before = useRef(page)
  useLayoutEffect(() => {
    const was = before.current
    before.current = page
    if (was === page) return
    if (page) {
      back.current?.focus()
      return
    }
    const card = results.current?.querySelector<HTMLElement>(`[data-found="${was?.position}"]`)
    if (!was || results.current?.dataset.shown !== was.searchId || !card) return
    const scroller = scrollerOf(results.current)
    if (scroller) scroller.scrollTop = was.scroll
    card.focus({ preventScroll: true })
  }, [page, results, back])
  return useCallback(() => scrollerOf(results.current)?.scrollTop ?? 0, [results])
}
