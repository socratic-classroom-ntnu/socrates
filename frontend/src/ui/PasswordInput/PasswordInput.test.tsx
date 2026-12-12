import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef } from 'react'
import { PasswordInput } from '..'

test('starts hidden and the eye button toggles between showing and hiding the password', async () => {
  render(<label>密碼<PasswordInput defaultValue="secret-1" /></label>)
  const field = screen.getByLabelText('密碼')
  expect(field).toHaveAttribute('type', 'password')

  const show = screen.getByRole('button', { name: '顯示密碼' })
  expect(show).toHaveAttribute('aria-pressed', 'false')
  await act(() => userEvent.click(show))
  expect(field).toHaveAttribute('type', 'text')
  const hide = screen.getByRole('button', { name: '隱藏密碼' })
  expect(hide).toHaveAttribute('aria-pressed', 'true')

  await act(() => userEvent.click(hide))
  expect(field).toHaveAttribute('type', 'password')
})

test('the eye button never submits the form, and Enter in the field still does', async () => {
  const onSubmit = jest.fn((event: { preventDefault: () => void }) => event.preventDefault())
  render(<form onSubmit={onSubmit}><label>密碼<PasswordInput /></label></form>)
  await act(() => userEvent.type(screen.getByLabelText('密碼'), 'abc'))
  await act(() => userEvent.click(screen.getByRole('button', { name: '顯示密碼' })))
  expect(onSubmit).not.toHaveBeenCalled()
  await act(() => userEvent.type(screen.getByLabelText('密碼'), '{Enter}'))
  expect(onSubmit).toHaveBeenCalledTimes(1)
})

// 欄位是空的就沒有東西可以顯示：眼睛停用，免得以為按了能看到已存的密碼或金鑰（Fizzy 12/06）。
test('an empty field has nothing to show, so the eye is off until something is typed', async () => {
  render(<label>密碼<PasswordInput placeholder="•••• •••• 7K2M" /></label>)
  const field = screen.getByLabelText('密碼')
  expect(screen.getByRole('button', { name: '顯示密碼' })).toBeDisabled()
  await act(() => userEvent.type(field, 'a'))
  await act(() => userEvent.click(screen.getByRole('button', { name: '顯示密碼' })))
  expect(field).toHaveAttribute('type', 'text')
  // 清空後回到遮住、停用
  await act(() => userEvent.clear(field))
  expect(field).toHaveAttribute('type', 'password')
  expect(screen.getByRole('button', { name: '顯示密碼' })).toBeDisabled()
})

test('a controlled field follows its value', () => {
  const { rerender } = render(<label>密碼<PasswordInput value="" onChange={() => {}} /></label>)
  expect(screen.getByRole('button', { name: '顯示密碼' })).toBeDisabled()
  rerender(<label>密碼<PasswordInput value="sk-or-key" onChange={() => {}} /></label>)
  expect(screen.getByRole('button', { name: '顯示密碼' })).toBeEnabled()
})

test('passes props and the ref through to the input', () => {
  const ref = createRef<HTMLInputElement>()
  render(<PasswordInput ref={ref} id="pw" maxLength={32} autoComplete="new-password" aria-invalid aria-describedby="rule" disabled />)
  const field = document.getElementById('pw')
  expect(ref.current).toBe(field)
  expect(field).toHaveAttribute('maxLength', '32')
  expect(field).toHaveAttribute('autoComplete', 'new-password')
  expect(field).toHaveAttribute('aria-invalid', 'true')
  expect(field).toHaveAttribute('aria-describedby', 'rule')
  expect(field).toBeDisabled()
  // 欄位停用時眼睛也停用，免得在送出中切換
  expect(screen.getByRole('button', { name: '顯示密碼' })).toBeDisabled()
})
