import { describe, expect, it } from 'vitest'
import { createLinearSourceField, createRasterField } from './rasterField'
import { resolvePenPhysics } from './penModel'
import { evaluatePrintScore, printToneError, rasterizePrint } from './printScore'
import { renderRasterZigZag } from './zigzag'
import type { RequestTypes } from './types'

const TONE = { brightness: 0, contrast: 0, blackPoint: 0, whitePoint: 1, gamma: 1 }

/** An opaque image of w x h px. `luma(x, y)` gives 0 (black) to 255 (white). */
function image(w: number, h: number, luma: (x: number, y: number) => number): ImageData {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      data[i] = data[i + 1] = data[i + 2] = luma(x, y)
      data[i + 3] = 255
    }
  }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData
}

const SIZE = 120 // [mm] and [px]
const BOUNDS = { left: 0, top: 0, right: SIZE, bottom: SIZE }

function zigZag(imageData: ImageData, overrides: Partial<RequestTypes.RenderRasterZigZagRequest> = {}) {
  return renderRasterZigZag({
    type: 'renderRasterZigZag', imageData, widthMm: SIZE, heightMm: SIZE, homeX: 60, homeY: 0,
    lineSpacing: 5, amplitude: 2.5, ...TONE, angle: 0, continuousPath: true, liftOnBackground: false,
    modulation: 'amplitude', matchTones: true, penWidthMm: 1,
    imageLeft: 0, imageTop: 0, imageRight: SIZE, imageBottom: SIZE, ...overrides,
  }, () => {})
}

describe('rasterizePrint', () => {
  it('draws only the pen-down lines, with the width of the pen', () => {
    const ink = rasterizePrint(['d1', 'h10', 'p0', '0 5', 'p1', '10 5', 'p0', '10 9', '0 9'], 20, 20, 2, 1)
    const row = (y: number) => Array.from(ink.slice(y * 20, y * 20 + 20)).reduce((a, b) => a + b, 0)
    // The line at y = 5 mm covers the two rows next to grid row 10. The move at y = 9 mm is pen up.
    expect(row(9)).toBeCloseTo(20, 0)
    expect(row(10)).toBeCloseTo(20, 0)
    expect(row(7)).toBe(0)
    expect(row(18)).toBe(0)
  })
})

describe('printToneError', () => {
  it('is 0 for a white image with no ink and 1 for a black image with no ink', () => {
    const white = createRasterField(image(SIZE, SIZE, () => 255), SIZE, SIZE, TONE)
    const black = createRasterField(image(SIZE, SIZE, () => 0), SIZE, SIZE, TONE)
    expect(printToneError(['p0'], white, SIZE, SIZE, 1, BOUNDS)).toBeCloseTo(0, 3)
    expect(printToneError(['p0'], black, SIZE, SIZE, 1, BOUNDS)).toBeCloseTo(1, 3)
  })

  it('scores a zig-zag with matched tones better than the plain height rule', () => {
    const gradient = image(SIZE, SIZE, (x) => (255 * x) / (SIZE - 1))
    const matched = zigZag(gradient)
    const plain = zigZag(gradient, { matchTones: false })
    expect(matched.toneError).toBeGreaterThan(0)
    expect(matched.toneError!).toBeLessThan(plain.toneError!)
  })

  it('scores fine lines better than coarse lines', () => {
    const gradient = image(SIZE, SIZE, (x) => (255 * x) / (SIZE - 1))
    const fine = zigZag(gradient, { lineSpacing: 3, amplitude: 1.5 })
    const coarse = zigZag(gradient, { lineSpacing: 10, amplitude: 5 })
    expect(fine.toneError!).toBeLessThan(coarse.toneError!)
  })

  it('penalizes over-dark and too-light regions when user feedback constraints are given', () => {
    const midGray = createLinearSourceField(image(SIZE, SIZE, () => 180), SIZE, SIZE)
    const physics = resolvePenPhysics({ style: 'marker', tipWidthMm: 2.0, surface: 'paper' }, 2.0)

    // Heavy ink across the top-left quadrant (much darker than mid-gray 180)
    const heavyTopLeft: string[] = ['d1', `h${SIZE}`, 'p0']
    for (let y = 5; y <= 55; y += 1.5) {
      heavyTopLeft.push(`5 ${y}`, 'p1', `55 ${y}`, 'p0')
    }
    const empty: string[] = ['d0', `h${SIZE}`, 'p0']
    const region = { x0: 0, y0: 0, x1: 0.5, y1: 0.5 }

    const darkWithTooDark = evaluatePrintScore(heavyTopLeft, midGray, physics, {
      bounds: BOUNDS,
      feedback: { region, issues: ['tooDark'] },
    })
    const darkNoFeedback = evaluatePrintScore(heavyTopLeft, midGray, physics, {
      bounds: BOUNDS,
    })
    expect(darkWithTooDark.total).toBeGreaterThan(darkNoFeedback.total)

    const emptyWithTooLight = evaluatePrintScore(empty, midGray, physics, {
      bounds: BOUNDS,
      feedback: { region, issues: ['tooLight'] },
    })
    const emptyNoFeedback = evaluatePrintScore(empty, midGray, physics, {
      bounds: BOUNDS,
    })
    expect(emptyWithTooLight.total).toBeGreaterThan(emptyNoFeedback.total)
  })
})
