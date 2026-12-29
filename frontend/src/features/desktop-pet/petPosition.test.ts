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
  // 角色表放在小人上方時，上緣在小人頭頂上方 (高度 + 10) px
  test('opens upward and to the left when there is room', () => {
    expect(placementFor({ right: 104, bottom: 0 }, 1280, 800, 300)).toEqual({ panelTop: -310, panelMaxHeight: 784, panelToRight: false, bubbleToRight: false })
  })

  test('opens downward when the pet is near the top and there is room below', () => {
    const placement = placementFor({ right: 104, bottom: 400 }, 1280, 800, 300)
    // 小人頭頂離視窗上緣 250 px，放不下 300 px 的角色表；下方有 400 px
    expect(placement.panelTop).toBe(150 + 10)
  })

  test('uses the real panel height: a taller panel (Spanish) needs more room above', () => {
    // 小人頭頂離上緣 320 px：300 px 的表放得下，333 px 的放不下
    const position = { right: 104, bottom: 800 - 150 - 320 }
    expect(placementFor(position, 1280, 800, 300).panelTop).toBe(-310)
    expect(placementFor(position, 1280, 800, 333).panelTop).toBeGreaterThan(0)
  })

  test('on the default position in a short viewport the panel stays inside the viewport', () => {
    // 1366×768、瀏覽器縮放 125% → 視窗高 614；預設位置 bottom 112，上方有 352 px
    const placement = placementFor({ right: 0, bottom: 112 }, 1093, 614, 333)
    const figureTop = 614 - 112 - 150
    expect(figureTop + placement.panelTop).toBeGreaterThanOrEqual(8)
    expect(figureTop + placement.panelTop + 333).toBeLessThanOrEqual(614 - 8)
  })

  test('when neither side fits, it is clamped into the viewport and capped in height', () => {
    // 視窗只有 300 px 高：表比視窗還高，上緣貼著視窗上緣留 8 px、高度上限 284 px，表內捲動
    const placement = placementFor({ right: 104, bottom: 100 }, 1280, 300, 333)
    const figureTop = 300 - 100 - 150
    expect(placement.panelMaxHeight).toBe(284)
    expect(figureTop + placement.panelTop).toBe(8)
  })

  test('when neither side fits it picks the side with more room, then clamps inside the viewport', () => {
    // 視窗高 480、bottom 112：上方 200 px、下方 94 px，都放不下 300 px → 選上方，再夾進視窗
    const placement = placementFor({ right: 104, bottom: 112 }, 1280, 480, 300)
    const figureTop = 480 - 112 - 150
    expect(figureTop + placement.panelTop).toBeGreaterThanOrEqual(8)
    expect(figureTop + placement.panelTop + 300).toBeLessThanOrEqual(480 - 8)
  })

  test('opens rightward and puts the bubble on the right when the pet is near the left edge', () => {
    const placement = placementFor({ right: 1280 - 128, bottom: 0 }, 1280, 800)
    expect(placement.panelToRight).toBe(true)
    expect(placement.bubbleToRight).toBe(true)
  })
})
