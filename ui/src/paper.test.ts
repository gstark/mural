import { describe, expect, it } from 'vitest'
import {
  applyPaperCanvasToCommands,
  computePaperLayout,
  DEFAULT_PAPER,
  DEFAULT_REGISTRATION_MARK_MM,
  fitTransformToCanvas,
  formatPaperSize,
  generateRegistrationMarksCommands,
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

describe('generateRegistrationMarksCommands', () => {
  it('generates 4 corner L-brackets and 4 side center T-marks within safe bounds', () => {
    const layout = computePaperLayout(DEFAULT_PAPER, 1219, 731.4, 0.2, 0.25)
    const out = generateRegistrationMarksCommands(layout)
    const lines = out.split('\n')

    expect(lines[0]).toMatch(/^d\d+(\.\d+)?$/)
    expect(lines[1]).toBe(`h${+layout.paperCorners.bl.y.toFixed(1)}`)
    expect(lines[2]).toBe('p0')
    expect(lines[lines.length - 1]).toBe('p0')

    // 4 corner L-brackets + 4 side center T-marks (2 strokes each) = 12 pen-down strokes
    expect(lines.filter((l) => l === 'p1')).toHaveLength(12)

    const coords = lines
      .slice(2)
      .filter((l) => l !== 'p0' && l !== 'p1')
      .map((l) => l.split(' ').map(Number))

    // 4 corners * 3 pts + 4 center T-marks * (2 + 2) pts = 28 points
    expect(coords).toHaveLength(28)

    const minX = layout.paperCorners.tl.x
    const maxX = layout.paperCorners.tr.x
    const minY = layout.paperCorners.tl.y
    const maxY = layout.paperCorners.bl.y
    const midX = (minX + maxX) / 2
    const midY = (minY + maxY) / 2
    const barHalf = DEFAULT_REGISTRATION_MARK_MM * 0.5
    const stem = DEFAULT_REGISTRATION_MARK_MM * 0.6

    for (const [x, y] of coords) {
      expect(x).toBeGreaterThanOrEqual(minX - 0.1)
      expect(x).toBeLessThanOrEqual(maxX + 0.1)
      expect(y).toBeGreaterThanOrEqual(minY - 0.1)
      expect(y).toBeLessThanOrEqual(maxY + 0.1)
    }

    // 1. Top-left corner: (minX, minY + arm) -> (minX, minY) -> (minX + arm, minY)
    expect(coords[0][0]).toBeCloseTo(minX, 1)
    expect(coords[0][1]).toBeCloseTo(minY + DEFAULT_REGISTRATION_MARK_MM, 1)
    expect(coords[1][0]).toBeCloseTo(minX, 1)
    expect(coords[1][1]).toBeCloseTo(minY, 1)
    expect(coords[2][0]).toBeCloseTo(minX + DEFAULT_REGISTRATION_MARK_MM, 1)
    expect(coords[2][1]).toBeCloseTo(minY, 1)

    // 2. Top center T-mark: bar along top edge + inward stem at midX
    expect(coords[3][0]).toBeCloseTo(midX - barHalf, 1)
    expect(coords[3][1]).toBeCloseTo(minY, 1)
    expect(coords[4][0]).toBeCloseTo(midX + barHalf, 1)
    expect(coords[4][1]).toBeCloseTo(minY, 1)
    expect(coords[5][0]).toBeCloseTo(midX, 1)
    expect(coords[5][1]).toBeCloseTo(minY + stem, 1)
    expect(coords[6][0]).toBeCloseTo(midX, 1)
    expect(coords[6][1]).toBeCloseTo(minY, 1)

    // 8. Left center T-mark (last 4 points): bar along left edge + inward stem at midY
    expect(coords[24][0]).toBeCloseTo(minX, 1)
    expect(coords[24][1]).toBeCloseTo(midY + barHalf, 1)
    expect(coords[25][0]).toBeCloseTo(minX, 1)
    expect(coords[25][1]).toBeCloseTo(midY - barHalf, 1)
    expect(coords[26][0]).toBeCloseTo(minX + stem, 1)
    expect(coords[26][1]).toBeCloseTo(midY, 1)
    expect(coords[27][0]).toBeCloseTo(minX, 1)
    expect(coords[27][1]).toBeCloseTo(midY, 1)
  })

  it('clamps arm length for small sheets and clamps width to safeWidth for oversized sheets', () => {
    const wide = { widthMm: 900, heightMm: 60, marginMm: 5, topOffsetMm: 0 }
    const layout = computePaperLayout(wide, 1219, 731.4, 0.2, 0.25)
    const out = generateRegistrationMarksCommands(layout, 40)
    const coords = out
      .split('\n')
      .slice(2)
      .filter((l) => l !== 'p0' && l !== 'p1')
      .map((l) => l.split(' ').map(Number))

    // Max arm is 60 / 4 = 15 mm; x is clamped to [0, 731.4]
    expect(coords[0][0]).toBe(0)
    expect(coords[0][1]).toBeCloseTo(15, 1)
    for (const [x, y] of coords) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(731.4 + 0.1)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(60 + 0.1)
    }
  })
})
