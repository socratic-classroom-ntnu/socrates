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

const HAN = '\\p{Script=Han}'
const LATIN = '[\\p{Script=Latin}\\p{M}]'
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Where a text names the student, as the patterns to look for. What counts:
 * - the whole name, in any case and spacing;
 * - a word of it on its own (John, Smith), never letters inside another word (it, blacksmith). A
 *   word the name capitalizes does not count in small letters: Will is not in "you will";
 * - two characters of a Chinese name side by side (小明 of 王小明), an everyday word or not: a name
 *   kept back matters more than a word that cannot be looked up;
 * - its surname (either character of a two-character name) only where it stands alone or before
 *   同學, 先生…: 王 is not in 國王. */
function namePatterns(name: string): RegExp[] {
  const patterns: RegExp[] = []
  const words = name.match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{M}])+/gu) ?? []
  const whole = [...bare(name)]
  if (whole.length > 1 && words[0] !== name) {
    patterns.push(new RegExp(`(?<!${LATIN})${whole.map(literal).join('\\s*')}(?!${LATIN})`, 'giu'))
  }
  for (const word of words) {
    const characters = [...word]
    if (!/\p{Script=Han}/u.test(word)) {
      // One letter (an initial) names nobody.
      if (characters.length < 2) continue
      const forms = new Set([word, word.toUpperCase(), word[0].toUpperCase() + word.slice(1).toLowerCase()])
      patterns.push(new RegExp(`(?<!${LATIN})(?:${[...forms].join('|')})(?!${LATIN})`, 'gu'))
      continue
    }
    characters.slice(1).forEach((character, index) => patterns.push(new RegExp(characters[index] + character, 'gu')))
    const alone = characters.length === 2 ? word : characters[0]
    patterns.push(new RegExp(`(?<!${HAN})[${alone}](?!${HAN})|[${alone}](?=同學|同学|先生|小姐|女士)`, 'gu'))
  }
  return patterns
}

/** Whether looking the words up would send any part of the student's name: the words name the
 * student themselves, or they were cut out of a place in the text that does. */
function holdsName({ words, range, region }: SelectedWords, studentName: string): boolean {
  const name = studentName.normalize('NFC').trim()
  if (!name) return false
  const letters = words.replace(/[^\p{L}\p{N}]/gu, '')
  if (/^\p{Script=Han}+$/u.test(letters) && name.includes(letters)) return true
  const lead = document.createRange()
  lead.selectNodeContents(region)
  const text = lead.toString().normalize('NFC')
  lead.setEnd(range.startContainer, range.startOffset)
  const start = lead.toString().normalize('NFC').length
  const end = start + range.toString().normalize('NFC').length
  return namePatterns(name).some(pattern => words.normalize('NFC').search(pattern) >= 0
    || [...text.matchAll(pattern)].some(({ index, 0: match }) => index < end && index + match.length > start))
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
  if (words.length > limit || !/[\p{L}\p{N}]/u.test(words)) return null
  const found = { words, ...parts[0] }
  return holdsName(found, studentName) ? null : found
}

/** Whether it can still be looked up: the text it was selected from is there, unchanged, and it
 * holds nothing of the student's name (asked again before anything is sent). */
export function stillGood(found: SelectedWords, studentName = ''): boolean {
  return found.region.isConnected && bare(found.range.toString()) === bare(found.words) && !holdsName(found, studentName)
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
