import { afterEdit, afterSend, applyResults, newDictation, type Dictation } from './dictationPlacement'

const guess = (transcript: string) => ({ transcript, isFinal: false })
const done = (transcript: string) => ({ transcript, isFinal: true })

describe('applyResults: where the spoken words go', () => {
  test('the first words go at the cursor and the cursor ends up after them', () => {
    const placed = applyResults(newDictation(), '前面後面', 2, [guess('中間')])
    expect(placed.text).toBe('前面中間後面')
    expect(placed.caret).toBe(4)
  })

  test('a guess that is still changing is replaced in place; the cursor stays after it', () => {
    const first = applyResults(newDictation(), '', 0, [guess('我覺')])
    const second = applyResults(first.state, first.text, first.caret, [guess('我覺得要看')])
    expect(second.text).toBe('我覺得要看')
    expect(second.caret).toBe(5)
  })

  test('once a sentence is final, the next one is placed at the cursor as it is then', () => {
    const first = applyResults(newDictation(), '', 0, [done('第一句。')])
    // the student clicked at the very start of the box
    const second = applyResults(first.state, first.text, 0, [done('第一句。'), guess('第二句。')])
    expect(second.text).toBe('第二句。第一句。')
    expect(second.caret).toBe(4)
  })

  test('the words always go where the cursor is: if it left them, the rest of the sentence follows it', () => {
    const first = applyResults(newDictation(), '前後', 1, [guess('中')])
    expect(first.text).toBe('前中後')
    // cursor clicked before 前 (0) while the same sentence goes on: only the new part moves there
    const second = applyResults(first.state, first.text, 0, [guess('中間')])
    expect(second.text).toBe('間前中後')
    expect(second.caret).toBe(1)
    // and the guess goes on growing at its new place
    const third = applyResults(second.state, second.text, second.caret, [guess('中間要看')])
    expect(third.text).toBe('間要看前中後')
  })

  test('a cursor in the middle of the words shown is also a cursor that left them', () => {
    const first = applyResults(newDictation(), '', 0, [guess('我覺得')])
    const second = applyResults(first.state, first.text, 1, [guess('我覺得要看')])
    expect(second.text).toBe('我要看覺得')
  })

  test('after the student typed inside the words, the rest of that sentence still arrives', () => {
    const first = applyResults(newDictation(), '', 0, [guess('我覺得')])
    // typed 的 over 得: the edit lands inside the shown words
    const typed = afterEdit(first.state, '我覺得', '我覺的')
    const second = applyResults(typed, '我覺的', 3, [guess('我覺得要看')])
    expect(second.text).toBe('我覺的要看')
    expect(second.caret).toBe(5)
  })

  test('nothing is placed for an empty guess, and a later one is', () => {
    const first = applyResults(newDictation(), '', 0, [guess('  ')])
    expect(first.text).toBe('')
    const second = applyResults(first.state, first.text, 0, [guess('你好')])
    expect(second.text).toBe('你好')
  })

  describe('spaces', () => {
    test('no space between Chinese and Chinese, on either side', () => {
      expect(applyResults(newDictation(), '先打。後面', 3, [guess('再說。')]).text).toBe('先打。再說。後面')
    })
    test('words from an alphabetic language are separated from their neighbours', () => {
      expect(applyResults(newDictation(), 'hello', 5, [guess('world')]).text).toBe('hello world')
      expect(applyResults(newDictation(), 'helloworld', 5, [guess('big')]).text).toBe('hello big world')
    })
    test('no space is added next to a space that is already there, or at either end of the box', () => {
      expect(applyResults(newDictation(), 'hello ', 6, [guess('world')]).text).toBe('hello world')
      expect(applyResults(newDictation(), '', 0, [guess('world')]).text).toBe('world')
    })
  })
})

describe('afterEdit: typing while the words are being placed', () => {
  const tracking = (start: number, end: number): Dictation => ({ next: 0, consumed: 0, range: { start, end } })

  test('typing before the guess moves it along', () => {
    expect(afterEdit(tracking(2, 4), 'ab中間', 'abXY中間').range).toEqual({ start: 4, end: 6 })
  })
  test('typing after the guess leaves it where it was', () => {
    expect(afterEdit(tracking(2, 4), 'ab中間', 'ab中間XY').range).toEqual({ start: 2, end: 4 })
  })
  test('typing right at the end of the guess counts as after it', () => {
    expect(afterEdit(tracking(0, 2), '中間', '中間X').range).toEqual({ start: 0, end: 2 })
  })
  test('deleting before the guess moves it back', () => {
    expect(afterEdit(tracking(3, 5), 'abc中間', 'a中間').range).toEqual({ start: 1, end: 3 })
  })
  test('changing the guess itself fixes the words so far: the rest of the sentence is placed afresh', () => {
    const edited = afterEdit(tracking(2, 4), 'ab中間', 'ab中X')
    expect(edited.range).toBeNull()
    expect(edited.consumed).toBe(2)
  })
  test('without a guess on screen there is nothing to keep track of', () => {
    const idle = newDictation()
    expect(afterEdit(idle, 'abc', 'abcd')).toEqual(idle)
  })
})

describe('afterSend: the microphone stays open after a message was sent', () => {
  test('nothing heard yet: nothing to skip', () => {
    expect(afterSend([])).toEqual(newDictation())
  })
  test('finished sentences are all part of the message: the next words start after them', () => {
    const state = afterSend([done('第一句。'), done('第二句。')])
    expect(state.next).toBe(2)
    const placed = applyResults(state, '', 0, [done('第一句。'), done('第二句。'), guess('第三句')])
    expect(placed.text).toBe('第三句')
  })
  test('a sentence still being spoken is cut at the send, and only its continuation is kept', () => {
    const state = afterSend([done('第一句。'), guess('我覺得')])
    const placed = applyResults(state, '', 0, [done('第一句。'), guess('我覺得要看情況')])
    expect(placed.text).toBe('要看情況')
  })
  test('the cut sentence, once finished with only punctuation added, adds nothing', () => {
    const state = afterSend([guess('我覺得可以')])
    const placed = applyResults(state, '', 0, [done('我覺得可以。')])
    expect(placed.text).toBe('')
    expect(placed.state.next).toBe(1)
  })
  test('the continuation of a cut sentence does not start with its punctuation', () => {
    const state = afterSend([guess('我覺得')])
    const first = applyResults(state, '', 0, [guess('我覺得，要看')])
    expect(first.text).toBe('要看')
    // typing inside it later still counts the right characters: nothing comes back twice
    const typed = afterEdit(first.state, '要看', '要X看')
    expect(applyResults(typed, '要X看', 3, [guess('我覺得，要看情況')]).text).toBe('要X看情況')
  })
  test('the cut sentence, once finished without more words, adds nothing', () => {
    const state = afterSend([guess('我覺得')])
    const placed = applyResults(state, '', 0, [done('我覺得')])
    expect(placed.text).toBe('')
    expect(placed.state.next).toBe(1)
  })
})
