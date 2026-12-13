import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import { ROUTER_FUTURE } from './routerFuture'
import { DocumentTitle, pageTitleKey } from './documentTitle'

test.each([
  ['/', '', 'nav.home'],
  ['/my-dialogues', '', 'nav.dialogues'],
  ['/my-dialogues/', '', 'nav.dialogues'],
  ['/learn/activities/a1/dialogue', '', 'pageTitle.dialogue'],
  ['/learn/activities/a1', '', 'pageTitle.activity'],
  ['/teach/activities/a1/students/e1', '', 'pageTitle.transcript'],
  ['/teach/bank', '', 'nav.bank'],
  ['/teach/bank/mine', '', 'nav.bank'],
  ['/teach/bank/store/', '', 'nav.bank'],
  ['/teach/trials/t-1', '?returnTo=%2Fteach%2Fbank%2Fstore', 'pageTitle.trial'],
  ['/teacher/home', '', 'nav.groups'],
  ['/admin/feedback', '', 'nav.admin'],
  ['/no-such-page', '', 'pageTitle.notFound'],
  ['/learn/activities/a1/dialogue/extra', '', 'pageTitle.notFound'],
])('%s%s is titled %s', (pathname, search, key) => {
  expect(pageTitleKey(pathname, search)).toBe(key)
})

// 每一條路由都要有自己的頁名；新增路由忘了補，這裡會說是哪一條
test('every route in routes.tsx has a page title other than not-found', () => {
  const source = readFileSync(join(__dirname, 'routes.tsx'), 'utf8')
  const paths = [...source.matchAll(/<Route path="([^"]+)"/g)].map(match => match[1]).filter(path => path !== '*')
  expect(paths.length).toBeGreaterThan(30)
  const missing = paths.filter(path => pageTitleKey(path.replace(/:[^/]+/g, 'x'), '') === 'pageTitle.notFound')
  expect(missing).toEqual([])
})

test('the tab title follows the page as the student moves around', () => {
  render(<MemoryRouter future={ROUTER_FUTURE} initialEntries={['/']}>
    <DocumentTitle />
    <Routes>
      <Route path="/" element={<Link to="/my-dialogues">去我的練習</Link>} />
      <Route path="/my-dialogues" element={<Link to="/somewhere-else">壞掉的連結</Link>} />
      <Route path="*" element={<p>找不到</p>} />
    </Routes>
  </MemoryRouter>)
  expect(document.title).toBe('首頁 · Socrates Classroom')
  act(() => { fireEvent.click(document.querySelector('a') as HTMLAnchorElement) })
  expect(document.title).toBe('我的練習 · Socrates Classroom')
  act(() => { fireEvent.click(document.querySelector('a') as HTMLAnchorElement) })
  expect(document.title).toBe('找不到頁面 · Socrates Classroom')
})
