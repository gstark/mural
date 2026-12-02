import { describe, expect, it } from 'vitest'
import { createRasterField } from './rasterField'
import { orderStrokes, strokesToCommands } from './strokes'
import { marchingSquares } from './contours'
import { edgeStrokes } from './edges'
import { hatchLayers, hatchStrokes } from './hatch'
import { spiralStrokes } from './spiral'
import { fmWavelength } from './zigzag'

const TONE = { brightness: 0, contrast: 0, blackPoint: 0, whitePoint: 1, gamma: 1 }

/** A white, opaque image of size x size px with a black square from `from` to `to` px. */
function squareImage(size: number, from: number, to: number, alpha = 255): ImageData {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const ink = x >= from && x < to && y >= from && y < to
      data[i] = data[i + 1] = data[i + 2] = ink ? 0 : 255
      data[i + 3] = alpha
    }
  }
  return { data, width: size, height: size, colorSpace: 'srgb' } as ImageData
}

describe('strokesToCommands', () => {
  it('keeps the pen down over a short gap and lifts it over a long one', () => {
    const strokes = [
      [{ x: 0, y: 0 }, { x: 10, y: 0 }],
      [{ x: 12, y: 0 }, { x: 20, y: 0 }],
      [{ x: 50, y: 0 }, { x: 60, y: 0 }],
    ]
    const cmds = strokesToCommands(strokes, { x: 0, y: -5 }, 3)
    expect(cmds.filter((c) => c === 'p1')).toHaveLength(2)
    expect(cmds).toEqual([
      'p0', { x: 0, y: -5 },
      { x: 0, y: 0 }, 'p1', { x: 10, y: 0 }, { x: 12, y: 0 }, { x: 20, y: 0 },
      'p0', { x: 50, y: 0 }, 'p1', { x: 60, y: 0 },
      'p0',
    ])
  })

  it('lifts when canJoin refuses the gap', () => {
    const strokes = [[{ x: 0, y: 0 }, { x: 1, y: 0 }], [{ x: 2, y: 0 }, { x: 3, y: 0 }]]
    const cmds = strokesToCommands(strokes, { x: 0, y: 0 }, 5, () => false)
    expect(cmds.filter((c) => c === 'p1')).toHaveLength(2)
  })
})

describe('orderStrokes', () => {
  it('goes to the nearest end next and reverses the stroke to start there', () => {
    const far = [{ x: 100, y: 0 }, { x: 110, y: 0 }]
    const near = [{ x: 30, y: 0 }, { x: 11, y: 0 }]
    const ordered = orderStrokes([far, [{ x: 0, y: 0 }, { x: 10, y: 0 }], near], { x: 0, y: 0 })
    expect(ordered.map((s) => s[0])).toEqual([{ x: 0, y: 0 }, { x: 11, y: 0 }, { x: 100, y: 0 }])
  })
})

describe('fmWavelength', () => {
  it('is 30 mm on white and 2 mm on black', () => {
    expect(fmWavelength(0)).toBeCloseTo(30)
    expect(fmWavelength(1)).toBeCloseTo(2)
  })
})

describe('marchingSquares', () => {
  it('gives one closed ring around a disk, at the disk radius', () => {
    const w = 40, h = 40, r = 10
    const v = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) v[y * w + x] = Math.hypot(x - 20, y - 20) < r ? 1 : 0
    const chains = marchingSquares(v, w, h, 0.5)
    expect(chains).toHaveLength(1)
    const ring = chains[0]
    expect(ring[0]).toEqual(ring[ring.length - 1])
    for (const p of ring) expect(Math.abs(Math.hypot(p.x - 20, p.y - 20) - r)).toBeLessThan(1)
  })
})

describe('hatchStrokes', () => {
  it('draws only inside the dark square, and nothing on a white image', () => {
    const field = createRasterField(squareImage(100, 20, 80), 100, 100, TONE)
    const [layer] = hatchStrokes(field, 100, 100, 4, hatchLayers(1))
    expect(layer.length).toBeGreaterThan(10)
    for (const s of layer) for (const p of s) {
      expect(p.x).toBeGreaterThan(17)
      expect(p.x).toBeLessThan(83)
    }
    const white = createRasterField(squareImage(100, 0, 0), 100, 100, TONE)
    expect(hatchStrokes(white, 100, 100, 4, hatchLayers(4)).flat()).toHaveLength(0)
  })
})

describe('edgeStrokes', () => {
  it('outlines a black square', () => {
    const field = createRasterField(squareImage(100, 20, 80), 100, 100, TONE)
    const edges = edgeStrokes(field, 100, 100, { edgeThreshold: 0.05, edgeSmoothing: 1, minEdgeLength: 8 })
    expect(edges.length).toBeGreaterThan(0)
    for (const s of edges) for (const p of s) {
      const toBorder = Math.min(Math.abs(p.x - 20), Math.abs(p.x - 80), Math.abs(p.y - 20), Math.abs(p.y - 80))
      expect(toBorder).toBeLessThan(2)
    }
  })
})

describe('spiralStrokes', () => {
  const options = { style: 'spiral' as const, spacing: 5, amplitude: 2, autoCenter: true, centerX: 0.5, centerY: 0.5 }

  it('draws nothing on a transparent image', () => {
    const field = createRasterField(squareImage(100, 20, 80, 0), 100, 100, TONE)
    expect(spiralStrokes(field, 100, 100, options)).toHaveLength(0)
  })

  it('stays on the square and inside the canvas', () => {
    const field = createRasterField(squareImage(100, 20, 80), 100, 100, TONE)
    const strokes = spiralStrokes(field, 100, 100, options)
    expect(strokes.length).toBeGreaterThan(0)
    for (const s of strokes) for (const p of s) {
      expect(p.x).toBeGreaterThan(16)
      expect(p.x).toBeLessThan(84)
    }
  })
})
