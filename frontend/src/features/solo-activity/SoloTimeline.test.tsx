import { render, screen, within } from '@testing-library/react'
import { applyLocale } from '../../i18n'
import type { SoloAttemptView } from './soloView'
import { SoloTimeline } from './SoloTimeline'

const view = {
  id: 'attempt-1', activity_id: 'a-1', activity_title: '第三週倫理討論', course_id: 'c-1', course_name: '哲學導論',
  display_name: '小華', state: 'in_dialogue', scenario_index: 0,
  scenarios: [{ index: 0, id: 's1', text: '電車', answer: '主動介入和不介入不一樣。', status: 'in_progress', confirmed_summary: null }],
  messages: [
    { id: 'm-1', scenario_index: 0, role: 'student', text: '主動介入和不介入不一樣。', created_at: 1 },
    { id: 'm-2', scenario_index: 0, role: 'tutor', text: '站在旁邊不行動，也是一種選擇嗎？', created_at: 2 },
  ],
  candidate_summary: null, summary_digest: null, principle_hint: null, revising: false, rejected_summary: null,
  notice: null, available_actions: ['send_message'],
} as unknown as SoloAttemptView

beforeEach(async () => { await applyLocale('zh-Hant') })

test('in voice mode what was said shows after the stored messages, like any message, before it is stored', () => {
  render(<SoloTimeline view={view} pendingVoice={[
    { role: 'student', text: '不行動也算選擇。' },
    { role: 'tutor', text: '那選擇不行動的人要負責嗎？' },
  ]} />)
  const log = screen.getByRole('region', { name: '對話紀錄' })
  const articles = within(log).getAllByRole('article')
  const last = articles.slice(-2)
  expect(last[0]).toHaveClass('solo-message--student')
  expect(last[0]).toHaveTextContent('我')
  expect(last[0]).toHaveTextContent('不行動也算選擇。')
  expect(last[1]).toHaveClass('solo-message--tutor')
  expect(last[1]).toHaveTextContent('蘇格拉底')
  expect(last[1]).toHaveTextContent('那選擇不行動的人要負責嗎？')
  expect(articles.at(-3)).toHaveTextContent('站在旁邊不行動，也是一種選擇嗎？')
})

test('an empty list adds nothing', () => {
  render(<SoloTimeline view={view} pendingVoice={[]} />)
  expect(within(screen.getByRole('region', { name: '對話紀錄' })).getAllByRole('article')).toHaveLength(3)
})

test('spoken as the first answer of a scenario, it is labelled as the first answer, as it will be once stored', () => {
  const fresh = { ...view, state: 'answering', messages: [], scenarios: [{ ...view.scenarios[0], answer: null }] } as unknown as SoloAttemptView
  render(<SoloTimeline view={fresh} pendingVoice={[{ role: 'student', text: '我不拉。' }, { role: 'tutor', text: '為什麼？' }, { role: 'student', text: '因為主動。' }]} />)
  const students = within(screen.getByRole('region', { name: '對話紀錄' })).getAllByRole('article').filter(article => article.classList.contains('solo-message--student'))
  expect(students.map(article => article.querySelector('.solo-message__label')?.textContent)).toEqual(['我・第一個回答', '我'])
})

test('while a reply begun in voice is being finished, keep the partial words and show progress', () => {
  const owed = { ...view, state: 'awaiting_tutor', available_actions: [] } as unknown as SoloAttemptView
  const { rerender } = render(<SoloTimeline view={owed} waiting pendingVoice={[{ role: 'tutor', text: '那選擇不行動的人' }]} />)
  const log = screen.getByRole('region', { name: '對話紀錄' })
  expect(within(log).getByText('那選擇不行動的人')).toBeInTheDocument()
  expect(within(log).getByRole('status')).toHaveTextContent('正在完成回覆…')
  expect(within(log).queryByText('正在想你說的話…')).toBeNull()
  // Nothing of the reply was heard yet: the thinking line, as after a typed message.
  rerender(<SoloTimeline view={owed} waiting pendingVoice={[]} />)
  expect(within(log).getByText('正在想你說的話…')).toBeInTheDocument()
})
