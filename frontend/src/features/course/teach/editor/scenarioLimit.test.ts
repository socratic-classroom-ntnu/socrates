import cases from './scenarioLimit.cases.json'
import { scenarioLimit, textLength, titleLimit } from './scenarioLimit'

// 後端的 tests/course_management/test_scenario_limit.py 讀同一份案例
test.each(cases)('$name → $limit, title $title_limit', ({ text, limit, title_limit }) => {
  expect(scenarioLimit(text)).toBe(limit)
  expect(titleLimit(text)).toBe(title_limit)
})

test('a character outside the BMP counts once, as on the server', () => {
  expect(textLength('𠮷a')).toBe(2)
})
