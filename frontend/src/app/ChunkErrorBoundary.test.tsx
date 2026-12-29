import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { api } from '../contract/classroomClient'
import { AuthProvider } from '../features/auth/AuthContext'
import { signedIn, Where } from '../testing/pageHarness'
import { ChunkErrorBoundary } from './ChunkErrorBoundary'
import { fullPage } from './chunkLoad'
import { AppRoutes } from './routes'

jest.mock('../contract/classroomClient', () => {
  const actual = jest.requireActual<typeof import('../contract/classroomClient')>('../contract/classroomClient')
  return { ApiError: actual.ApiError, api: jest.fn(), command: jest.fn(), setCSRF: jest.fn() }
})
jest.mock('./legacyRoutes', () => ({ LegacyClassroomRoute: () => null, LegacyTeacherCourseRoute: () => null, LegacyTeacherRoute: () => null }))
// 部署換掉了舊的 chunk：按需載入的頁面 import 失敗（一個在外框裡、一個是全螢幕頁）
jest.mock('../features/notifications/NotificationsPage', () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/NotificationsPage-OLD.js') })
jest.mock('../features/course/scan/ScanPage', () => { throw new TypeError('Failed to fetch dynamically imported module: /assets/ScanPage-OLD.js') })

let go: (to: string) => void = () => {}
function Nav() { go = useNavigate(); return null }

function renderAt(url: string) {
  jest.mocked(api).mockImplementation(async (path: string) => {
    if (path === '/auth/me') return signedIn
    return []
  })
  return render(<MemoryRouter initialEntries={[url]}><AuthProvider><AppRoutes /><Nav /><Where /></AuthProvider></MemoryRouter>)
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})

test('a page inside the shell whose code fails to load asks for a reload, and the shell stays', async () => {
  const reload = jest.spyOn(fullPage, 'reload').mockImplementation(() => {})
  const { container } = renderAt('/notifications')

  expect(await screen.findByRole('heading', { name: '頁面已更新，請重新整理' })).toBeInTheDocument()
  expect(container.querySelector('.app-shell')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '重新整理' }))
  expect(reload).toHaveBeenCalledTimes(1)
})

test('leaving the failed page from the shell shows the other page again', async () => {
  renderAt('/notifications')
  await screen.findByRole('heading', { name: '頁面已更新，請重新整理' })
  await act(async () => { go('/teach/no-such-page') })
  expect(screen.queryByRole('heading', { name: '頁面已更新，請重新整理' })).toBeNull()
  expect(screen.getByTestId('where')).toHaveTextContent('/teach/no-such-page')
})

test('a full-screen page whose code fails to load asks for a reload instead of a blank screen', async () => {
  const { container } = renderAt('/scan')
  expect(await screen.findByRole('heading', { name: '頁面已更新，請重新整理' })).toBeInTheDocument()
  expect(container.innerHTML).not.toBe('')
})

test('other errors are not swallowed', () => {
  function Broken(): never { throw new Error('a real bug') }
  jest.spyOn(console, 'error').mockImplementation(() => {})
  expect(() => render(<ChunkErrorBoundary resetKey="/"><Broken /></ChunkErrorBoundary>)).toThrow('a real bug')
})
