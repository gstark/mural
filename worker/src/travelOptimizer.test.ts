import { describe, expect, it } from 'vitest'
import { mergeJoinableStrokes, optimizeOrientedOrder, type OrientedItem } from './travelOptimizer'

function totalTravel(items: OrientedItem[], order: Int32Array, flipped: Uint8Array, hx: number, hy: number, returnToHome: boolean): number {
  let cx = hx
  let cy = hy
  let dist = 0
  for (let k = 0; k < order.length; k++) {
    const it = items[order[k]]
    const sx = flipped[k] ? it.ex : it.sx
    const sy = flipped[k] ? it.ey : it.sy
    const ex = flipped[k] ? it.sx : it.ex
    const ey = flipped[k] ? it.sy : it.ey
    dist += Math.hypot(sx - cx, sy - cy)
    cx = ex
    cy = ey
  }
  if (returnToHome) dist += Math.hypot(hx - cx, hy - cy)
  return dist
}

describe('travelOptimizer', () => {
  it('eliminates cross-canvas flybacks via global 2-opt and Or-opt relocation', () => {
    // 20 parallel horizontal bars in 2 columns, deliberately shuffled with stranded islands.
    const items: OrientedItem[] = []
    for (let row = 0; row < 12; row++) {
      items.push({ sx: 10, sy: row * 10, ex: 40, ey: row * 10 })
      items.push({ sx: 160, sy: row * 10, ex: 190, ey: row * 10 })
    }
    const rawOrder = Int32Array.from(items.map((_, i) => i))
    const rawFlipped = new Uint8Array(items.length)
    const rawDist = totalTravel(items, rawOrder, rawFlipped, 0, 0, true)

    const { order, flipped } = optimizeOrientedOrder(items, 0, 0, { returnToHome: true })
    const optDist = totalTravel(items, order, flipped, 0, 0, true)

    expect(order).toHaveLength(items.length)
    expect(new Set(order).size).toBe(items.length)
    // Optimal tour snakes up one column and down the other (~460 mm vs >3000 mm alternating).
    expect(optDist).toBeLessThan(rawDist * 0.25)
    expect(optDist).toBeLessThan(650)
  })

  it('merges joinable strokes greedily from shortest bridge upward without cycles', () => {
    const strokes = [
      [{ x: 0, y: 0 }, { x: 10, y: 0 }],
      [{ x: 11, y: 0 }, { x: 20, y: 0 }],
      [{ x: 30, y: 0 }, { x: 21, y: 0 }], // reversed end connects to (20, 0)
      [{ x: 80, y: 80 }, { x: 90, y: 80 }], // isolated stroke
    ]
    const chains = mergeJoinableStrokes(strokes, () => true, 2.5)
    expect(chains).toHaveLength(2)
    const big = chains.find((c) => c.length === 3)!
    expect(big).toBeDefined()
    // Verify consecutive strokes in the merged chain have endpoints within 1.5 mm.
    for (let i = 0; i < big.length - 1; i++) {
      const a = big[i][big[i].length - 1]
      const b = big[i + 1][0]
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeLessThanOrEqual(1.5)
    }
  })

  it('preserves closed-loop items without flipping and respects returnToHome=false', () => {
    const items: OrientedItem[] = [
      { sx: 100, sy: 0, ex: 100, ey: 0, closed: true },
      { sx: 10, sy: 0, ex: 10, ey: 0, closed: true },
      { sx: 50, sy: 0, ex: 50, ey: 0, closed: true },
    ]
    const { order, flipped } = optimizeOrientedOrder(items, 0, 0, { returnToHome: false })
    expect(Array.from(order)).toEqual([1, 2, 0])
    expect(Array.from(flipped)).toEqual([0, 0, 0])
  })
})
