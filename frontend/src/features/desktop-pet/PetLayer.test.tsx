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

beforeEach(() => {
  mockMedia(true)
  // jsdom 沒實作影片播放
  Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: jest.fn(() => Promise.resolve()) })
  Object.defineProperty(HTMLMediaElement.prototype, 'pause', { configurable: true, value: jest.fn() })
})

// 桌寵的程式碼是按需載入的：要被載入時才會 require 這個模組，用計數器看有沒有人去載
const mockLoads = jest.fn()
jest.mock('./DesktopPet', () => {
  mockLoads()
  return jest.requireActual('./DesktopPet')
})

// 沒有人打開桌寵的測試要先跑：載入過一次之後 React.lazy 就快取了，後面看不出「有沒有去載」
describe('PetLayer', () => {
  test('does not even ask for the pet code when this person has not turned the pet on', () => {
    render(<PetLayer accountId={ME} />)
    expect(mockLoads).not.toHaveBeenCalled()
    expect(mascot()).not.toBeInTheDocument()
  })

  test('does not load the pet code on a phone or touch device, even when turned on', () => {
    mockMedia(false)
    setPetEnabled(ME, true)
    render(<PetLayer accountId={ME} />)
    expect(mockLoads).not.toHaveBeenCalled()
    expect(mascot()).not.toBeInTheDocument()
  })

  test('another account on the same browser that has not turned it on loads nothing', () => {
    setPetEnabled('account-2', true)
    render(<PetLayer accountId={ME} />)
    expect(mockLoads).not.toHaveBeenCalled()
  })

  test('shows the pet once it is turned on, on desktop', async () => {
    setPetEnabled(ME, true)
    render(<PetLayer accountId={ME} />)
    await waitFor(() => expect(mascot()).toBeInTheDocument())
    expect(mockLoads).toHaveBeenCalledTimes(1)
  })
})
