import { clipQuestion, isApplied, matchesSearch, pyStrip, sameQuestion } from './sameQuestion'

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
  it('compares with the question as the editor took it, cut to the activity limits', () => {
    const long = { title: 'T'.repeat(45), scenario: 'S'.repeat(310) }
    expect(clipQuestion(long)).toEqual({ title: 'T'.repeat(40), scenario: 'S'.repeat(300) })
    expect(isApplied(clipQuestion(long), long)).toBe(true)
    expect(isApplied({ title: 'T'.repeat(39), scenario: 'S'.repeat(300) }, long)).toBe(false)
  })
})
