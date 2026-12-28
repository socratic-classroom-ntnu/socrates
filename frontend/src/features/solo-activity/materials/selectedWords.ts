/** Text a student can select to look up: what Socrates says, the scenario, and the teacher's
 * material shown as text. Spread it on the element that holds the words. */
export const lookupText = { 'data-lookup': '' } as const

export type SelectedWords = {
  words: string
  /** The selected part of `region`; live, so it empties when the text it was in goes away */
  range: Range
  region: HTMLElement
}

const bare = (text: string) => text.replace(/\s+/g, '')

function clipped(range: Range, region: HTMLElement): Range {
  const inside = document.createRange()
  inside.selectNodeContents(region)
  if (range.compareBoundaryPoints(Range.START_TO_START, inside) > 0) inside.setStart(range.startContainer, range.startOffset)
  if (range.compareBoundaryPoints(Range.END_TO_END, inside) < 0) inside.setEnd(range.endContainer, range.endOffset)
  return inside
}

/** Whether the words hold the student's own name (or are part of it): it is not sent to a search. */
function holdsName(words: string, name: string): boolean {
  if (!name) return false
  if (name.includes(words)) return true
  if (name.length < 2) return false
  // A Latin name counts as a whole word only: Al is not in Although.
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?<!\\p{Script=Latin})${escaped}(?!\\p{Script=Latin})`, 'u').test(words)
}

/** The selection now, when it can be looked up whole: inside one piece of text marked with
 * lookupText, with a letter or digit in it, and no longer than a search takes (never cut short).
 * A selection across two messages, or running into a label or a button, is none. */
export function selectedWords(limit: number, studentName = ''): SelectedWords | null {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  // A triple click ends at the start of the next block: only text counts, not where the ends sit.
  const parts = [...document.querySelectorAll<HTMLElement>('[data-lookup]')]
    .filter(region => range.intersectsNode(region))
    .map(region => ({ region, range: clipped(range, region) }))
    .filter(part => bare(part.range.toString()))
  if (parts.length !== 1 || bare(parts[0].range.toString()) !== bare(range.toString())) return null
  const words = selection.toString().replace(/\s+/g, ' ').trim()
  if (words.length > limit || !/[\p{L}\p{N}]/u.test(words) || holdsName(words, studentName.trim())) return null
  return { words, ...parts[0] }
}

/** Whether the text it was selected from is still there, unchanged. */
export function stillThere(found: SelectedWords): boolean {
  return found.region.isConnected && bare(found.range.toString()) === bare(found.words)
}

const SHOWN_WIDTH = 20

/** The words as the button shows them: a Chinese character takes the room of two Latin letters. */
export function shortWords(words: string): string {
  let width = 0
  let shown = ''
  for (const character of words) {
    width += character > '\u2e7f' ? 2 : 1
    if (width > SHOWN_WIDTH) return `${shown.trimEnd()}…`
    shown += character
  }
  return words
}

export type Spot = { left: number; top: number }

const EDGE = 8

/** The part of the window where the region's text can be seen (inside every box that scrolls it). */
function seen(region: HTMLElement) {
  const box = { top: 0, bottom: window.innerHeight }
  for (let element = region.parentElement; element && element !== document.body; element = element.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(element).overflowY)) continue
    const rect = element.getBoundingClientRect()
    box.top = Math.max(box.top, rect.top)
    box.bottom = Math.min(box.bottom, rect.bottom)
  }
  return box
}

/** Where the button goes: over the selection, or under it when it ends the text (nothing below to
 * cover). Under it by touch, clear of the handles: the phone's own copy menu sits above. Never on
 * the selected words. None while they are scrolled out of view. */
export function spotFor({ range, region }: SelectedWords, size: { width: number; height: number }, touch: boolean): Spot | null {
  const lines = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
  if (!lines.length) return null
  const first = lines.reduce((a, b) => b.top < a.top ? b : a)
  const last = lines.reduce((a, b) => b.bottom > a.bottom ? b : a)
  const view = seen(region)
  const gap = touch ? { above: 60, below: 32 } : { above: 6, below: 6 }
  const above = { line: first, top: first.top - gap.above - size.height, shown: first.top >= view.top - 1 && first.top < view.bottom }
  const below = { line: last, top: last.bottom + gap.below, shown: last.bottom > view.top && last.bottom <= view.bottom + 1 }
  const endsText = last.bottom > region.getBoundingClientRect().bottom - last.height / 2
  const sides = (touch || endsText ? [below, above] : [above, below]).filter(side => side.shown)
  const fits = (top: number) => top >= EDGE && top + size.height <= window.innerHeight - EDGE
  const side = sides.find(({ top }) => fits(top))
  if (!side) return null
  const middle = side.line.left + side.line.width / 2
  return {
    left: Math.max(EDGE, Math.min(middle - size.width / 2, window.innerWidth - size.width - EDGE)),
    top: side.top,
  }
}
