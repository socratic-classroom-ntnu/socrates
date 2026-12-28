import cases from './scenarioLimit.cases.json'
import { scenarioLimit, textLength } from './scenarioLimit'

// 後端的 tests/course_management/test_scenario_limit.py 讀同一份案例
test.each(cases)('$name → $limit', ({ text, limit }) => {
  expect(scenarioLimit(text)).toBe(limit)
})

test('a character outside the BMP counts once, as on the server', () => {
  expect(textLength('𠮷a')).toBe(2)
})
