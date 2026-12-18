import { describe, expect, it, vi } from 'vitest'
import {
  applyDrawAreaPreset,
  applyPaperCanvasToCommands,
  clampPaperDrawArea,
  cleanDecimal,
  computePaperLayout,
  createDrawAreaPreset,
  createPaperPreset,
  DEFAULT_DRAW_AREA_PRESETS,
  DEFAULT_PAPER,
  DEFAULT_REGISTRATION_MARK_MM,
  drawAreaPresetsForPaper,
  evaluatePaperKinematics,
  findPresetForPaper,
  fitTransformToCanvas,
  formatDimensions,
  formatDual,
  formatMeasurement,
  formatPaperSize,
  formatPaperSummary,
  formatUnitValue,
  generateRegistrationMarksCommands,
  isPaperConfig,
  loadDrawAreaPresets,
  loadPaperPresets,
  loadSavedPaperUnit,
  MM_PER_INCH,
  mmToUnit,
  optimalPinDistance,
  optimalTopOffsetMm,
  orientPaperConfig,
  PAPER_PRESETS,
  resolvePaperDrawBox,
  saveDrawAreaPresets,
  savePaperPresets,
  savePaperUnit,
  secondaryUnitFor,
  unitToMm,
  type PaperConfig,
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
  it('formats imperial and metric sizes cleanly when unit is omitted', () => {
    expect(formatPaperSize({ widthMm: 22 * MM_PER_INCH, heightMm: 28 * MM_PER_INCH, marginMm: 15, topOffsetMm: 0 })).toBe(
      '22" × 28"',
    )
    expect(formatPaperSize({ widthMm: 420, heightMm: 594, marginMm: 15, topOffsetMm: 0 })).toBe('420 × 594 mm')
  })

  it('formats in the explicitly requested unit (in, mm, cm) with decimals', () => {
    const poster = { widthMm: 22 * MM_PER_INCH, heightMm: 28 * MM_PER_INCH, marginMm: 15, topOffsetMm: 0 }
    expect(formatPaperSize(poster, 'in')).toBe('22" × 28"')
    expect(formatPaperSize(poster, 'mm')).toBe('558.8 × 711.2 mm')
    expect(formatPaperSize(poster, 'cm')).toBe('55.88 × 71.12 cm')

    const a2 = { widthMm: 420, heightMm: 594, marginMm: 15, topOffsetMm: 0 }
    expect(formatPaperSize(a2, 'in')).toBe('16.54" × 23.39"')
    expect(formatPaperSize(a2, 'mm')).toBe('420 × 594 mm')
    expect(formatPaperSize(a2, 'cm')).toBe('42 × 59.4 cm')
  })
})

describe('unit conversion and formatting (in, mm, cm)', () => {
  it('converts accurately between mm, cm, and inches', () => {
    expect(mmToUnit(254, 'in')).toBeCloseTo(10, 6)
    expect(mmToUnit(254, 'cm')).toBeCloseTo(25.4, 6)
    expect(mmToUnit(254, 'mm')).toBe(254)

    expect(unitToMm(10, 'in')).toBeCloseTo(254, 6)
    expect(unitToMm(25.4, 'cm')).toBeCloseTo(254, 6)
    expect(unitToMm(254, 'mm')).toBe(254)
  })

  it('preserves full decimal numbers across in, mm, and cm without integer rounding', () => {
    expect(formatUnitValue(22 * MM_PER_INCH, 'in')).toBe('22')
    expect(formatUnitValue(cleanDecimal(unitToMm(0.125, 'in')), 'in')).toBe('0.125')
    expect(formatUnitValue(cleanDecimal(unitToMm(0.0625, 'in')), 'in')).toBe('0.0625')
    expect(formatUnitValue(cleanDecimal(unitToMm(10.375, 'in')), 'in')).toBe('10.375')
    expect(formatUnitValue(cleanDecimal(unitToMm(1.25, 'cm')), 'cm')).toBe('1.25')
    expect(formatUnitValue(cleanDecimal(unitToMm(55.88, 'cm')), 'cm')).toBe('55.88')
    expect(formatUnitValue(cleanDecimal(unitToMm(12.345, 'mm')), 'mm')).toBe('12.345')
    expect(formatUnitValue(558.8, 'mm')).toBe('558.8')
    expect(formatUnitValue(558.8, 'cm')).toBe('55.88')
  })

  it('formats single and dual imperial/metric measurements with decimals leading with the active unit', () => {
    expect(formatMeasurement(304.8, 'in')).toBe('12"')
    expect(formatMeasurement(304.8, 'mm')).toBe('304.8 mm')
    expect(formatMeasurement(304.8, 'cm')).toBe('30.48 cm')
    expect(formatMeasurement(304.75, 'mm')).toBe('304.75 mm')
    expect(formatMeasurement(6.35, 'in')).toBe('0.25"')

    expect(secondaryUnitFor('in')).toBe('mm')
    expect(secondaryUnitFor('mm')).toBe('in')
    expect(secondaryUnitFor('cm')).toBe('in')

    expect(formatDual(304.8)).toBe('12" (304.8 mm)')
    expect(formatDual(304.8, 'in')).toBe('12" (304.8 mm)')
    expect(formatDual(304.8, 'mm')).toBe('304.8 mm (12")')
    expect(formatDual(304.8, 'cm')).toBe('30.48 cm (12")')
  })

  it('persists and loads the preferred paper unit via localStorage', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    })
    try {
      expect(loadSavedPaperUnit()).toBe('in')
      savePaperUnit('cm')
      expect(loadSavedPaperUnit()).toBe('cm')
      savePaperUnit('mm')
      expect(loadSavedPaperUnit()).toBe('mm')
      store.set('muralPaperUnit', 'yards')
      expect(loadSavedPaperUnit()).toBe('in')
    } finally {
      vi.unstubAllGlobals()
    }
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

describe('paper kinematics optimization', () => {
  it('computes optimal pin spacing and top drop for 22x28 landscape and portrait', () => {
    const landFull: PaperConfig = { widthMm: 28 * MM_PER_INCH, heightMm: 22 * MM_PER_INCH, marginMm: 0, topOffsetMm: 0 }
    const optLand = optimalPinDistance(landFull)
    expect(optLand).toBeGreaterThanOrEqual(1500)
    expect(optLand).toBeLessThanOrEqual(1650)

    const dropLand = optimalTopOffsetMm(landFull, optLand)
    expect(dropLand).toBeGreaterThan(220)
    const kinLand = evaluatePaperKinematics({ ...landFull, topOffsetMm: dropLand }, optLand)
    expect(kinLand.maxLoad).toBeLessThanOrEqual(0.86)
    expect(kinLand.minLoad).toBeGreaterThanOrEqual(0.35)
    expect(kinLand.maxTiltDeg).toBeLessThanOrEqual(30.5)
    expect(kinLand.isOptimalZone).toBe(true)

    const portFull: PaperConfig = { widthMm: 22 * MM_PER_INCH, heightMm: 28 * MM_PER_INCH, marginMm: 0, topOffsetMm: 0 }
    const optPort = optimalPinDistance(portFull)
    expect(optPort).toBeGreaterThanOrEqual(1300)
    expect(optPort).toBeLessThanOrEqual(1450)
  })

  it('eliminates top-edge >0.85 load throttling on a custom 1550 mm wall when optimal drop is applied', () => {
    const paper: PaperConfig = { widthMm: 28 * MM_PER_INCH, heightMm: 22 * MM_PER_INCH, marginMm: MM_PER_INCH, topOffsetMm: 0 }
    const unoptimized = evaluatePaperKinematics(paper, 1550)
    expect(unoptimized.maxLoad).toBeGreaterThan(0.95)
    expect(unoptimized.isOptimalZone).toBe(false)

    const optimized = evaluatePaperKinematics({ ...paper, topOffsetMm: unoptimized.optimalTopOffsetMm }, 1550)
    expect(optimized.maxLoad).toBeLessThanOrEqual(0.86)
    expect(optimized.isOptimalZone).toBe(true)
  })
})

describe('applyPaperCanvasToCommands with cubic Bezier commands', () => {
  it('translates interior cubic curves natively and clips boundary-crossing curves', () => {
    const paper: PaperConfig = { widthMm: 200, heightMm: 200, marginMm: 10, topOffsetMm: 50 }
    const layout = computePaperLayout(paper, 1000, 600, 0.2, 0.25)
    // Interior curve stays as native 'c ...' shifted by (canvasLeft, canvasTop).
    const interior = [
      'd50',
      'h180',
      'p0',
      '10 10',
      'p1',
      'c 20 5 40 5 50 10',
      'p0',
    ].join('\n')
    const out = applyPaperCanvasToCommands(interior, layout).split('\n')
    const curveLine = out.find((l) => l.startsWith('c '))
    expect(curveLine).toBeDefined()
    const nums = curveLine!.slice(2).split(' ').map(Number)
    expect(nums[0]).toBeCloseTo(20 + layout.canvasLeft, 1)
    expect(nums[1]).toBeCloseTo(5 + layout.canvasTop, 1)
    expect(nums[4]).toBeCloseTo(50 + layout.canvasLeft, 1)
    expect(nums[5]).toBeCloseTo(10 + layout.canvasTop, 1)

    // Curve extending past canvasWidth gets flattened and clipped to the printable box.
    const clipped = [
      'd100',
      'h180',
      'p0',
      '160 50',
      'p1',
      'c 190 40 210 60 220 50',
      'p0',
    ].join('\n')
    const outClipped = applyPaperCanvasToCommands(clipped, layout).split('\n')
    expect(outClipped.some((l) => l.startsWith('c '))).toBe(false)
    const coordLines = outClipped.slice(2).filter((l) => l !== 'p0' && l !== 'p1')
    expect(coordLines.length).toBeGreaterThan(2)
    for (const l of coordLines) {
      const [x] = l.split(' ').map(Number)
      expect(x).toBeLessThanOrEqual(layout.canvasLeft + layout.canvasWidth + 0.15)
    }
  })
})

describe('custom draw area within paper', () => {
  it('centers a 12" × 16" drawing area inside an 18" × 22" sheet while keeping wall placement on the full sheet', () => {
    const paper: PaperConfig = {
      widthMm: 18 * MM_PER_INCH,
      heightMm: 22 * MM_PER_INCH,
      marginMm: 15,
      drawArea: {
        widthMm: 12 * MM_PER_INCH,
        heightMm: 16 * MM_PER_INCH,
      },
      topOffsetMm: 0,
    }
    const layout = computePaperLayout(paper, 1219, 731.4, 0.2, 0.25)

    // Physical paper is 18" × 22" (457.2 × 558.8 mm)
    expect(layout.paperWidth).toBeCloseTo(457.2, 1)
    expect(layout.paperHeight).toBeCloseTo(558.8, 1)
    expect(layout.wallLeftFromLeftNailMm).toBeCloseTo((1219 - 457.2) / 2, 1)

    // Drawing canvas is 12" × 16" (304.8 × 406.4 mm) centered with 3" (76.2 mm) inset on all 4 sides
    expect(layout.hasInsetCanvas).toBe(true)
    expect(layout.canvasWidth).toBeCloseTo(304.8, 1)
    expect(layout.canvasHeight).toBeCloseTo(406.4, 1)
    expect(layout.canvasInsetLeftMm).toBeCloseTo(76.2, 1)
    expect(layout.canvasInsetRightMm).toBeCloseTo(76.2, 1)
    expect(layout.canvasInsetTopMm).toBeCloseTo(76.2, 1)
    expect(layout.canvasInsetBottomMm).toBeCloseTo(76.2, 1)
    expect(layout.canvasLeft).toBeCloseTo(layout.paperLeft + 76.2, 1)
    expect(layout.canvasTop).toBeCloseTo(layout.paperTop + 76.2, 1)
    expect(layout.canvasCenter.x).toBeCloseTo(layout.paperLeft + layout.paperWidth / 2, 1)
    expect(layout.canvasCenter.y).toBeCloseTo(layout.paperTop + layout.paperHeight / 2, 1)

    // Commands clip strictly to the 12" × 16" box and translate into its safe-zone position
    const raw = ['d500', 'h500', 'p0', '0 0', 'p1', '400 500', 'p0'].join('\n')
    const out = applyPaperCanvasToCommands(raw, layout)
    const coords = out
      .split('\n')
      .slice(2)
      .filter((l) => l !== 'p0' && l !== 'p1')
      .map((l) => l.split(' ').map(Number))
    expect(coords.length).toBe(2)
    expect(coords[0][0]).toBeCloseTo(layout.canvasLeft, 1)
    expect(coords[0][1]).toBeCloseTo(layout.canvasTop, 1)
    expect(coords[1][0]).toBeLessThanOrEqual(layout.canvasLeft + layout.canvasWidth + 0.1)
    expect(coords[1][1]).toBeLessThanOrEqual(layout.canvasTop + layout.canvasHeight + 0.1)

    expect(formatPaperSummary(paper, 'in')).toBe('18" × 22" (draw 12" × 16")')
    expect(formatDimensions(layout.canvasWidth, layout.canvasHeight, 'in')).toBe('12" × 16"')
  })

  it('supports non-square margin differences and explicit custom offsets clamped to the sheet', () => {
    const paper: PaperConfig = {
      widthMm: 18 * MM_PER_INCH,
      heightMm: 24 * MM_PER_INCH,
      marginMm: 0,
      drawArea: {
        widthMm: 12 * MM_PER_INCH,
        heightMm: 16 * MM_PER_INCH,
        offsetXMm: 1 * MM_PER_INCH,
        offsetYMm: 2 * MM_PER_INCH,
      },
      topOffsetMm: 10,
    }
    const box = resolvePaperDrawBox(paper)
    expect(box.isCustomArea).toBe(true)
    expect(box.isCustomOffset).toBe(true)
    expect(box.insetLeft).toBeCloseTo(25.4, 2)
    expect(box.insetRight).toBeCloseTo(5 * MM_PER_INCH, 2)
    expect(box.insetTop).toBeCloseTo(50.8, 2)
    expect(box.insetBottom).toBeCloseTo(6 * MM_PER_INCH, 2)

    const layout = computePaperLayout(paper, 1219, 731.4, 0.2, 0.25)
    expect(layout.canvasLeft).toBeCloseTo(layout.paperLeft + 25.4, 1)
    expect(layout.canvasTop).toBeCloseTo(10 + 50.8, 1)

    // Shrinking the paper clamps drawArea width/height and offsets cleanly inside the new sheet
    const shrunk = clampPaperDrawArea({ ...paper, widthMm: 200, heightMm: 250 })
    expect(shrunk.drawArea?.widthMm).toBe(200)
    expect(shrunk.drawArea?.heightMm).toBe(250)
    expect(shrunk.drawArea?.offsetXMm).toBe(0)
    expect(shrunk.drawArea?.offsetYMm).toBe(0)
  })

  it('rotates custom drawArea when sheet orientation flips, and preserves it when orientation is unchanged', () => {
    const portrait: PaperConfig = {
      widthMm: 18 * MM_PER_INCH,
      heightMm: 22 * MM_PER_INCH,
      marginMm: 15,
      drawArea: { widthMm: 12 * MM_PER_INCH, heightMm: 16 * MM_PER_INCH },
      topOffsetMm: 0,
    }
    // Flipping portrait -> landscape swaps both sheet and draw area
    const landscape = orientPaperConfig(portrait, true)
    expect(landscape.widthMm).toBeCloseTo(22 * MM_PER_INCH, 2)
    expect(landscape.heightMm).toBeCloseTo(18 * MM_PER_INCH, 2)
    expect(landscape.drawArea?.widthMm).toBeCloseTo(16 * MM_PER_INCH, 2)
    expect(landscape.drawArea?.heightMm).toBeCloseTo(12 * MM_PER_INCH, 2)

    // Keeping portrait preserves a landscape draw area inside a portrait sheet
    const landscapeArtOnPortraitSheet: PaperConfig = {
      ...portrait,
      drawArea: { widthMm: 16 * MM_PER_INCH, heightMm: 12 * MM_PER_INCH },
    }
    const stillPortrait = orientPaperConfig(landscapeArtOnPortraitSheet, false)
    expect(stillPortrait.drawArea?.widthMm).toBeCloseTo(16 * MM_PER_INCH, 2)
    expect(stillPortrait.drawArea?.heightMm).toBeCloseTo(12 * MM_PER_INCH, 2)
  })

  it('validates drawArea in isPaperConfig and uses drawArea for kinematics optimization', () => {
    const valid: PaperConfig = {
      widthMm: 18 * MM_PER_INCH,
      heightMm: 22 * MM_PER_INCH,
      marginMm: 15,
      drawArea: { widthMm: 12 * MM_PER_INCH, heightMm: 16 * MM_PER_INCH },
      topOffsetMm: 0,
    }
    expect(isPaperConfig(valid)).toBe(true)
    expect(isPaperConfig({ ...valid, drawArea: { widthMm: 5, heightMm: 100 } })).toBe(false)
    expect(isPaperConfig({ ...valid, drawArea: { widthMm: 600, heightMm: 100 } })).toBe(false)
    expect(isPaperConfig({ ...valid, drawArea: { widthMm: 200, heightMm: 200, offsetXMm: -1 } })).toBe(false)

    // Smaller centered draw area inside the same sheet needs less extra top drop because it starts further down and narrower
    const fullSheet: PaperConfig = { widthMm: 18 * MM_PER_INCH, heightMm: 22 * MM_PER_INCH, marginMm: 0, topOffsetMm: 0 }
    const fullDrop = optimalTopOffsetMm(fullSheet, 1100)
    const insetDrop = optimalTopOffsetMm(valid, 1100)
    expect(insetDrop).toBeLessThan(fullDrop)

    const kin = evaluatePaperKinematics({ ...valid, topOffsetMm: insetDrop }, 1100)
    expect(kin.maxLoad).toBeLessThanOrEqual(0.86)
  })
})

describe('paper preset definitions', () => {
  it('creates, persists, edits, and matches paper presets across orientations', () => {
    const store = new Map<string, string>()
    const orig = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    })
    try {
      const defaults = loadPaperPresets()
      expect(defaults.length).toBe(PAPER_PRESETS.length)

      const custom = createPaperPreset('11" × 14" Bristol', 11 * MM_PER_INCH, 14 * MM_PER_INCH, 'in')
      expect(custom.label).toBe('11" × 14" Bristol')
      savePaperPresets([...defaults, custom])

      const reloaded = loadPaperPresets()
      expect(reloaded.some((p) => p.id === custom.id)).toBe(true)

      const matchedByOrientation = findPresetForPaper(reloaded, {
        widthMm: 14 * MM_PER_INCH,
        heightMm: 11 * MM_PER_INCH,
        marginMm: 10,
        topOffsetMm: 0,
      })
      expect(matchedByOrientation?.id).toBe(custom.id)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: orig })
    }
  })

  it('creates, persists, filters, and applies drawing area presets', () => {
    const store = new Map<string, string>()
    const orig = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    })
    try {
      const defaults = loadDrawAreaPresets()
      expect(defaults.length).toBe(DEFAULT_DRAW_AREA_PRESETS.length)

      const mat = createDrawAreaPreset({
        label: '16" × 20" mat',
        orientation: 'portrait',
        mode: 'custom',
        marginMm: 0,
        drawArea: { widthMm: 16 * MM_PER_INCH, heightMm: 20 * MM_PER_INCH },
        paperPresetId: 'poster-22x28',
        unit: 'in',
      })
      saveDrawAreaPresets([...defaults, mat])
      const reloaded = loadDrawAreaPresets()

      const for22x28 = drawAreaPresetsForPaper(reloaded, DEFAULT_PAPER)
      expect(for22x28.some((p) => p.id === mat.id)).toBe(true)

      const forA2 = drawAreaPresetsForPaper(reloaded, {
        widthMm: 420,
        heightMm: 594,
        marginMm: 15,
        topOffsetMm: 0,
        presetId: 'iso-a2',
      })
      expect(forA2.some((p) => p.id === mat.id)).toBe(false)

      const applied = applyDrawAreaPreset(DEFAULT_PAPER, mat)
      expect(applied.widthMm).toBeCloseTo(22 * MM_PER_INCH, 0)
      expect(applied.heightMm).toBeCloseTo(28 * MM_PER_INCH, 0)
      expect(applied.drawArea?.widthMm).toBeCloseTo(16 * MM_PER_INCH, 1)
      expect(applied.drawArea?.heightMm).toBeCloseTo(20 * MM_PER_INCH, 1)
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: orig })
    }
  })
})
