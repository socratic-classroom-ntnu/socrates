import { render } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import App from './App'

jest.mock('react-router-dom', () => ({
  ...jest.requireActual<typeof import('react-router-dom')>('react-router-dom'),
  BrowserRouter: jest.fn(() => null),
}))
jest.mock('./app/routes', () => ({ AppRoutes: () => null }))

// setupTests.ts 會幫其他測試的路由器補上同一組設定，所以 App 自己漏帶時，只有這裡抓得到
test('the app router keeps navigation out of React transitions (app/routerOptions.ts)', () => {
  render(<App />)
  expect(jest.mocked(BrowserRouter).mock.calls[0][0]).toMatchObject({ useTransitions: false })
})
