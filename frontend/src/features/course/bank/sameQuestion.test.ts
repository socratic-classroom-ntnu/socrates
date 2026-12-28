import { broughtIn, isApplied, matchesSearch, pyStrip, sameQuestion } from './sameQuestion'

describe('pyStrip', () => {
  it('drops the same leading and trailing whitespace as Python str.strip()', () => {
    expect(pyStrip(' \t\n　題目 \r\n')).toBe('題目')
    expect(pyStrip('\x1c\x1f\x85a b  ')).toBe('a b')
  })

  it('keeps what Python keeps: inner spaces and the byte-order mark', () => {
    expect(pyStrip('  a  b  ')).toBe('a  b')
    expect(pyStrip('﻿a')).toBe('﻿a')
  })
})

describe('sameQuestion', () => {
  it('is equal only when both fields match after stripping', () => {
    expect(sameQuestion({ title: ' 電車難題\n', scenario: '　情境' }, { title: '電車難題', scenario: '情境' })).toBe(true)
    expect(sameQuestion({ title: '電車難題', scenario: '情境' }, { title: '電車難題', scenario: '情境。' })).toBe(false)
    expect(sameQuestion({ title: 'Trolley', scenario: 's' }, { title: 'trolley', scenario: 's' })).toBe(false)
  })
})

describe('matchesSearch', () => {
  const item = { title: 'Trolley 難題', scenario: '一輛失控的電車' }
  it('looks in the title and the scenario, ignoring case and outer spaces', () => {
    expect(matchesSearch(item, ' trolley ')).toBe(true)
    expect(matchesSearch(item, '電車')).toBe(true)
    expect(matchesSearch(item, '')).toBe(true)
    expect(matchesSearch(item, '石虎')).toBe(false)
  })
})

describe('isApplied', () => {
  it('compares the whole question: nothing is cut when it is used', () => {
    const long = { title: 'A long question', scenario: 'word '.repeat(240) + 'end' }
    expect(isApplied({ ...long }, long)).toBe(true)
    expect(isApplied({ ...long, scenario: long.scenario.slice(0, 300) }, long)).toBe(false)
  })
})

describe('broughtIn', () => {
  const mine = { title: '電車難題', scenario: '一輛電車。', translated_title: 'The trolley', translated_scenario: 'A trolley.', text_lang: 'en' }
  const original = { title: mine.title, scenario: mine.scenario }

  test('is what the page shows, and then counts as applied', () => {
    const form = broughtIn(mine)
    expect(form).toEqual({ title: 'The trolley', scenario: 'A trolley.' })
    expect(isApplied(form, mine)).toBe(true)
    expect(isApplied(original, mine)).toBe(false)
  })

  test('never mixes two languages', () => {
    expect(broughtIn({ ...mine, translated_scenario: null })).toEqual(original)
    expect(broughtIn({ ...mine, translated_title: null })).toEqual(original)
    // 本來就是外文的名稱沒有譯文，照常搭配情境的譯文
    expect(broughtIn({ ...mine, title: 'AlphaProof', translated_title: null })).toEqual({ title: 'AlphaProof', scenario: 'A trolley.' })
  })

  test('a translation over the limit comes in whole', () => {
    const long = 'The trolley problem and everything it asks of us'
    expect(broughtIn({ ...mine, translated_title: long }).title).toBe(long)
  })
})
