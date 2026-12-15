/** What the browser heard: one entry per sentence, the last one may still be a guess. */
export type SpeechSegment = { transcript: string; isFinal: boolean }

/**
 * Where dictated words sit in the box, so the student can keep typing or move the cursor while
 * the microphone listens (review of #279):
 * - `next` is the first result that is not finished yet; earlier ones are fixed text.
 * - `consumed` is how many characters of that result are already fixed text in the box.
 * - `range` is where the rest of that result is shown now. Every update of the same result
 *   replaces exactly this range, so a guess that keeps changing never piles up.
 * The words always go where the student's cursor is. When the cursor is not at the end of the
 * words shown (they clicked elsewhere, or typed), what is shown so far becomes fixed text and the
 * rest of the sentence carries on at the cursor: nothing is dropped, nothing is added twice.
 */
export type Dictation = {
  next: number
  consumed: number
  range: { start: number; end: number } | null
}

export const newDictation = (): Dictation => ({ next: 0, consumed: 0, range: null })

// Chinese, Japanese and their punctuation: written without spaces between words.
const CJK = /[\u2e80-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/

/** A space belongs between two neighbours only when both are letters of a spaced script. */
function needsSpace(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false
  return !/\s/.test(left) && !/\s/.test(right) && !CJK.test(left) && !CJK.test(right)
}

export type Placed = { text: string; caret: number; state: Dictation }

/**
 * Put what was heard into the box. `caret` is where the student's cursor is now; the returned
 * caret is where it should be afterwards: after the words just placed, unless the student had
 * moved it elsewhere, in which case it stays with the text it was next to.
 */
export function applyResults(state: Dictation, text: string, caret: number, segments: SpeechSegment[]): Placed {
  let { next, consumed, range } = state
  for (let index = next; index < segments.length; index++) {
    let words = segments[index].transcript.trim()
    if (index === next) {
      // The cursor is not where the words end: the student moved on. Keep what is shown and let
      // the rest of the sentence start afresh at the cursor.
      if (range && caret !== range.end) {
        consumed += range.end - range.start
        range = null
      }
      const rest = continuation(words, consumed)
      consumed += rest.skipped
      words = rest.words
    }
    if (range) {
      text = text.slice(0, range.start) + words + text.slice(range.end)
      range = { start: range.start, end: range.start + words.length }
      caret = range.end
    } else if (words) {
      const lead = needsSpace(text[caret - 1], words[0]) ? ' ' : ''
      const trail = needsSpace(words[words.length - 1], text[caret]) ? ' ' : ''
      text = text.slice(0, caret) + lead + words + trail + text.slice(caret)
      range = { start: caret + lead.length, end: caret + lead.length + words.length }
      caret = range.end
    }
    // A sentence is finished when the browser says so, or when a later one has started.
    if (segments[index].isFinal || index < segments.length - 1) {
      next = index + 1
      consumed = 0
      range = null
    }
  }
  return { text, caret, state: { next, consumed, range } }
}

const LEADING_PUNCTUATION = /^[\s\p{P}]+/u

/**
 * What is left of a sentence once its first `consumed` characters are already in the box (or were
 * sent). The browser often adds punctuation when it settles a sentence that was cut there, so the
 * rest does not start with punctuation or spaces: `skipped` counts those, so that they are not
 * looked at again.
 */
export function continuation(transcript: string, consumed: number): { words: string; skipped: number } {
  const rest = transcript.trim().slice(consumed)
  if (consumed === 0) return { words: rest, skipped: 0 }
  const skipped = LEADING_PUNCTUATION.exec(rest)?.[0].length ?? 0
  return { words: rest.slice(skipped), skipped }
}

/** The student typed: keep the words that are still being filled in where they now are. */
export function afterEdit(state: Dictation, before: string, after: string): Dictation {
  if (!state.range) return state
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (
    suffix < before.length - prefix && suffix < after.length - prefix
    && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) suffix++
  const changedEnd = before.length - suffix // the changed part of the old text is [prefix, changedEnd)
  const { start, end } = state.range
  if (changedEnd <= start) {
    const shift = after.length - before.length
    return { ...state, range: { start: start + shift, end: end + shift } }
  }
  if (prefix >= end) return state
  // Inside the words shown: they are the student's now, the rest of the sentence starts afresh.
  return { ...state, consumed: state.consumed + (end - start), range: null }
}

/**
 * A message was sent while the microphone stays open (an iPhone, which cannot restart it soon
 * after): everything heard so far belongs to that message. The next words go to the next one, so
 * the box starts after the last sentence heard; a sentence still being spoken at the moment of the
 * send is cut there, and only what comes after it is kept if it goes on.
 */
export function afterSend(segments: SpeechSegment[]): Dictation {
  const last = segments.length - 1
  if (last < 0) return newDictation()
  if (segments[last].isFinal) return { next: segments.length, consumed: 0, range: null }
  return { next: last, consumed: segments[last].transcript.trim().length, range: null }
}
