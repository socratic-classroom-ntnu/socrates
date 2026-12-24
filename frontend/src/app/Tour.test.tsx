import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { api } from '../contract/classroomClient'
import { useAuth } from '../features/auth/AuthContext'
import { Tour } from './Tour'

jest.mock('../contract/classroomClient', () => ({ api: jest.fn() }))
jest.mock('../features/auth/AuthContext', () => ({ useAuth: jest.fn() }))

const replaceAccount = jest.fn()
const account = {
  id: 'student-1', account_role: 'student', kind: 'registered', student_tour_completed: false,
  teacher_tour_completed: false, csrf_token: 'token', username: 'student', email: '', verified: true,
  authority_state: 'FULL_PRODUCT', points: 0, achievements: [],
}
const steps = [
  { key: 'student.1', path: /^\/$/ },
  { key: 'student.2', path: /^\/$/ },
]

beforeEach(() => {
  jest.mocked(useAuth).mockReturnValue({ account, replaceAccount } as never)
  jest.mocked(api).mockResolvedValue({ ...account, student_tour_completed: true } as never)
  replaceAccount.mockClear()
})

function openTour() {
  return render(<MemoryRouter initialEntries={['/']}><Tour audience="student" variant="desktop" steps={steps} /></MemoryRouter>)
}

test('skip records completion on the account and closes the whole tour', async () => {
  openTour()
  fireEvent.click(await screen.findByRole('button', { name: '略過' }))
  await waitFor(() => expect(api).toHaveBeenCalledWith('/account/onboarding', 'PATCH', { audience: 'student' }))
  expect(replaceAccount).toHaveBeenCalledWith(expect.objectContaining({ student_tour_completed: true }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

test('Escape skips and persists completion', async () => {
  openTour()
  await screen.findByRole('dialog')
  fireEvent.keyDown(window, { key: 'Escape' })
  await waitFor(() => expect(api).toHaveBeenCalledWith('/account/onboarding', 'PATCH', { audience: 'student' }))
})

test('Next advances without requiring interaction with a page target', async () => {
  openTour()
  fireEvent.click(await screen.findByRole('button', { name: '開始' }))
  expect(await screen.findByText('這裡可以輸入課程代碼，加入課程')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '略過' })).toBeInTheDocument()
})
