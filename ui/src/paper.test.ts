import { describe, expect, it } from 'vitest'
import {
  applyPaperCanvasToCommands,
  computePaperLayout,
  DEFAULT_PAPER,
  fitTransformToCanvas,
  formatPaperSize,
  MM_PER_INCH,
} from './paper'

describe('computePaperLayout', () => {
  it('centers 22x28 poster board on a 1219 mm wall with exact nail measurements', () => {
    const layout = computePaperLayout(DEFAULT_PAPER, 1219, 731.4, 0.2, 0.25)
    expect(layout.fitsSafeWidth).toBe(true)
    // Centered between nails: (1219 - 558.8) / 2 = 330.1 mm from each nail
    expect(layout.wallLeftFromLeftNailMm).toBeCloseTo(330.1, 1)
    expect(layout.wallTopBelowNailsMm).toBeCloseTo(304.75, 1)
    expect(layout.wallDiagonalToTopCornerMm).toBeCloseTo(Math.hypot(330.1, 304.75), 1)
    // Safe-zone paper left: (731.4 - 558.8) / 2 = 86.3 mm
    expect(layout.paperLeft).toBeCloseTo(86.3, 1)
    // Printable canvas inset by 15 mm on all sides
    expect(layout.canvasLeft).toBeCloseTo(101.3, 1)
    expect(layout.canvasTop).toBeCloseTo(15, 1)
    expect(layout.canvasWidth).toBeCloseTo(528.8, 1)
    expect(layout.canvasHeight).toBeCloseTo(681.2, 1)
    expect(layout.paperCorners.tl).toEqual({ x: layout.paperLeft, y: 0 })
    expect(layout.paperCorners.br).toEqual({ x: layout.paperLeft + layout.paperWidth, y: layout.paperHeight })
  })

  it('clamps canvas to safeWidth when paper is wider than safeWidth', () => {
    const wide = { widthMm: 900, heightMm: 600, marginMm: 10, topOffsetMm: 0 }
    const layout = computePaperLayout(wide, 1219, 731.4, 0.2, 0.25)
    expect(layout.fitsSafeWidth).toBe(false)
    expect(layout.canvasLeft).toBe(0)
    expect(layout.canvasWidth).toBeCloseTo(731.4, 1)
    expect(layout.paperCorners.tl.x).toBe(0)
    expect(layout.paperCorners.tr.x).toBeCloseTo(731.4, 1)
  })
})

describe('fitTransformToCanvas', () => {
  it('shrinks and centers horizontally when artwork is taller than canvas', () => {
    const t = fitTransformToCanvas(100, 300, 500, 600)
    // At scale 1, height would be 1500; scale = 600 / 1500 = 0.4, offsetX = 0.3
    expect(t[0]).toBeCloseTo(0.4, 6)
    expect(t[3]).toBeCloseTo(0.4, 6)
    expect(t[4]).toBeCloseTo(0.3, 6)
    expect(t[5]).toBeCloseTo(0, 6)
  })

  it('keeps full width and centers vertically when artwork is shorter than canvas', () => {
    const t = fitTransformToCanvas(200, 100, 500, 500)
    // baseH = 250; centered vertically inside 500 -> offsetY = 125 / 250 = 0.5
    expect(t[0]).toBe(1)
    expect(t[4]).toBe(0)
    expect(t[5]).toBeCloseTo(0.5, 6)
  })
})

describe('applyPaperCanvasToCommands', () => {
  it('shifts coordinates by canvas offset and strictly clips segments outside the paper box', () => {
    const layout = computePaperLayout(
      { widthMm: 500, heightMm: 600, marginMm: 20, topOffsetMm: 10 },
      1219,
      731.4,
    )
    // canvasLeft = (731.4 - 500)/2 + 20 = 135.7, canvasTop = 30, canvasWidth = 460, canvasHeight = 560
    const raw = [
      'd500',
      'h800',
      'p0',
      '0 0',
      'p1',
      '100 100',
      '100 700', // extends 140 mm past canvasHeight (560)
      'p0',
      '-50 200', // starts outside left edge
      'p1',
      '50 200',
      'p0',
    ].join('\n')

    const out = applyPaperCanvasToCommands(raw, layout)
    const lines = out.split('\n')
    expect(lines[0]).toMatch(/^d\d/)
    expect(lines[1]).toBe(`h${+(layout.canvasTop + layout.canvasHeight).toFixed(1)}`)

    // Every emitted coordinate must lie strictly inside [canvasLeft, canvasLeft+canvasWidth] × [canvasTop, canvasTop+canvasHeight]
    const coords = lines
      .slice(2)
      .filter((l) => l !== 'p0' && l !== 'p1')
      .map((l) => l.split(' ').map(Number))

    expect(coords.length).toBeGreaterThanOrEqual(4)
    for (const [x, y] of coords) {
      expect(x).toBeGreaterThanOrEqual(layout.canvasLeft - 0.1)
      expect(x).toBeLessThanOrEqual(layout.canvasLeft + layout.canvasWidth + 0.1)
      expect(y).toBeGreaterThanOrEqual(layout.canvasTop - 0.1)
      expect(y).toBeLessThanOrEqual(layout.canvasTop + layout.canvasHeight + 0.1)
    }
    expect(lines[lines.length - 1]).toBe('p0')
  })
})

describe('formatPaperSize', () => {
  it('formats imperial and metric sizes cleanly', () => {
    expect(formatPaperSize({ widthMm: 22 * MM_PER_INCH, heightMm: 28 * MM_PER_INCH, marginMm: 15, topOffsetMm: 0 })).toBe(
      '22" × 28"',
    )
    expect(formatPaperSize({ widthMm: 420, heightMm: 594, marginMm: 15, topOffsetMm: 0 })).toBe('420 × 594 mm')
  })
})
