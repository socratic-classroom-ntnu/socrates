import { render, screen, waitFor } from '@testing-library/react'
import { PetLayer } from './PetLayer'
import { setPetEnabled } from './petPreference'

const ME = 'account-1'

function mockMedia(desktop: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: desktop && query.includes('pointer: fine'),
      media: query, onchange: null, addListener() {}, removeListener() {},
      addEventListener() {}, removeEventListener() {}, dispatchEvent: () => true,
    }),
  })
}

const mascot = () => screen.queryByRole('button', { name: /^桌寵/ })

beforeEach(() => mockMedia(true))

// 桌寵的程式碼下載失敗（404、離線）：載入那一步直接丟錯
jest.mock('./DesktopPet', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

test('a pet that fails to load just does not show: the rest of the page stays', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined) // React 會把被邊界接住的錯誤也印出來
  setPetEnabled(ME, true)
  render(<><p>側欄與內容</p><PetLayer accountId={ME} /></>)
  await waitFor(() => expect(warn).toHaveBeenCalled())
  expect(screen.getByText('側欄與內容')).toBeInTheDocument()
  expect(mascot()).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
