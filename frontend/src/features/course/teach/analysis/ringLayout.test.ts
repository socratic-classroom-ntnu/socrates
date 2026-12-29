import { GAP, ringLayout, ringSpots } from './ringLayout'

const CENTER = 100, BOX = 58

test.each([1, 2, 3, 4, 5, 6])('%i factors: the same gap above and below, and no room left over', count => {
  const spots = ringSpots(count)
  const layout = ringLayout(spots, CENTER, spots.map(() => BOX))
  const gaps = spots.map((spot, index) => Math.abs(layout.factors[index] - layout.center) - BOX / 2 - CENTER / 2)
  // 五、六個時正上、正下多推出去一點，其他的都剛好是 GAP
  spots.forEach((spot, index) => expect(gaps[index]).toBeCloseTo(count >= 5 && spot.upright ? GAP + 28 : GAP))
  const edges = layout.factors.flatMap(y => [y - BOX / 2, y + BOX / 2]).concat(layout.center - CENTER / 2, layout.center + CENTER / 2)
  expect(Math.min(...edges)).toBeCloseTo(0)
  expect(Math.max(...edges)).toBeCloseTo(layout.height)
})

test.each([2, 3, 4, 5, 6])('%i factors: none level with the middle, and boxes on one side do not collide', count => {
  const spots = ringSpots(count)
  for (const above of [true, false]) {
    const xs = spots.filter(spot => spot.above === above).map(spot => spot.x).sort((a, b) => a - b)
    expect(xs.length).toBeGreaterThan(0)
    // 方塊最寬是圖的 30%
    xs.slice(1).forEach((x, index) => expect(x - xs[index]).toBeGreaterThanOrEqual(30))
    xs.forEach(x => expect(Math.min(x, 100 - x)).toBeGreaterThanOrEqual(15))
  }
})

test('a taller middle or box grows the drawing instead of covering anything', () => {
  const spots = ringSpots(3)
  const short = ringLayout(spots, CENTER, [BOX, BOX, BOX]), tall = ringLayout(spots, CENTER + 30, [BOX, BOX + 20, BOX])
  expect(tall.height).toBeCloseTo(short.height + 30 + 20)
})
