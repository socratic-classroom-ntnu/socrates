import { act, render } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { api } from '../contract/classroomClient'
import { AuthProvider } from '../features/auth/AuthContext'
import { signedIn } from '../testing/pageHarness'
import { AppRoutes } from './routes'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('./legacyRoutes', () => ({ LegacyClassroomRoute: () => null, LegacyTeacherCourseRoute: () => null, LegacyTeacherRoute: () => null }))

let go: (to: string) => void = () => {}
function Nav() { go = useNavigate(); return null }

// v7_startTransition 沒開（routerFuture.ts）：外層的 Suspense 會把整個外框藏起來，所以外框要自己包內容區
test('switching to a page that is not loaded yet keeps the shell on screen; only the content area waits', async () => {
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/auth/me') return signedIn
    return []
  })
  const { container } = render(<MemoryRouter initialEntries={['/notifications']}><AuthProvider><AppRoutes /><Nav /></AuthProvider></MemoryRouter>)
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 100)) })
  expect(container.querySelector('.app-shell')).not.toBeNull()

  const seen = new Set<string>()
  const look = () => {
    const shell = container.querySelector<HTMLElement>('.app-shell')
    if (!shell) seen.add('no shell')
    else if (shell.style.display === 'none') seen.add('shell hidden')
    if (container.querySelector('main.auth-loading')) seen.add('full-screen loading')
    if (container.querySelector('.app-shell .app-shell__loading')) seen.add('content loading')
  }
  const observer = new MutationObserver(look)
  observer.observe(container, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] })
  await act(async () => { go('/account'); await new Promise(resolve => setTimeout(resolve, 100)) })
  observer.disconnect()
  look()

  expect([...seen].filter(item => item !== 'content loading')).toEqual([])
  expect(container.querySelector('.app-shell')).not.toBeNull()
})
