import { clampPosition, defaultPosition, placementFor, readPosition, savePosition } from './petPosition'

describe('clampPosition', () => {
  test('keeps the pet fully inside the window', () => {
    expect(clampPosition({ right: -40, bottom: -5 }, 1280, 800)).toEqual({ right: 0, bottom: 0 })
    expect(clampPosition({ right: 5000, bottom: 5000 }, 1280, 800)).toEqual({ right: 1280 - 128, bottom: 800 - 150 })
    expect(clampPosition({ right: 300.4, bottom: 120.6 }, 1280, 800)).toEqual({ right: 300, bottom: 121 })
  })

  test('a window smaller than the pet pins it to the corner', () => {
    expect(clampPosition({ right: 50, bottom: 50 }, 100, 100)).toEqual({ right: 0, bottom: 0 })
  })
})

describe('remembered position', () => {
  test('has no remembered position until the user drags the pet', () => {
    expect(readPosition()).toBeNull()
  })

  test('the default sits at the lower left, away from the page content and the feedback button on the right', () => {
    const { right, bottom } = defaultPosition(1280)
    expect(1280 - right - 128).toBeLessThan(120) // 離左邊不到 120px
    expect(bottom).toBeGreaterThan(0)
    expect(defaultPosition(100).right).toBe(0) // 視窗比小人還窄時不會是負數
  })

  test('round-trips through storage', () => {
    savePosition({ right: 240, bottom: 90 })
    expect(readPosition()).toEqual({ right: 240, bottom: 90 })
  })

  test('ignores broken stored values', () => {
    localStorage.setItem('socrates.desktopPet.position', '{"right":"far","bottom":null}')
    expect(readPosition()).toBeNull()
    localStorage.setItem('socrates.desktopPet.position', 'not json')
    expect(readPosition()).toBeNull()
  })
})

describe('placementFor', () => {
  test('opens upward and to the left when there is room', () => {
    expect(placementFor({ right: 104, bottom: 0 }, 1280, 800)).toEqual({ panelBelow: false, panelToRight: false, bubbleToRight: false })
  })

  test('opens downward when the pet is near the top', () => {
    expect(placementFor({ right: 104, bottom: 800 - 150 }, 1280, 800).panelBelow).toBe(true)
  })

  test('opens rightward and puts the bubble on the right when the pet is near the left edge', () => {
    const placement = placementFor({ right: 1280 - 128, bottom: 0 }, 1280, 800)
    expect(placement.panelToRight).toBe(true)
    expect(placement.bubbleToRight).toBe(true)
  })
})
