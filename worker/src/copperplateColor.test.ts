import { describe, expect, it } from 'vitest'
import { createLinearSourceField } from './rasterField'
import { resolvePenPhysics, type PenSpec } from './penModel'
import { generateMultiPenCopperplateFlow, type MultiPenCopperplateParams } from './copperplateColor'
import { parseCommandStrokes, renderMultiLayerCommandPreview } from './commandRasterizer'
import { evaluateMultiLayerPrintScore } from './printScore'
import { renderCopperplateFlow } from './copperplateFlow'

function makeColorImage(
  width: number,
  height: number,
  pixelFn: (x: number, y: number) => [number, number, number, number],
): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y)
      const i = (y * width + x) * 4
      data[i] = Math.max(0, Math.min(255, Math.round(r)))
      data[i + 1] = Math.max(0, Math.min(255, Math.round(g)))
      data[i + 2] = Math.max(0, Math.min(255, Math.round(b)))
      data[i + 3] = Math.max(0, Math.min(255, Math.round(a)))
    }
  }
  return { data, width, height, colorSpace: 'srgb' } as ImageData
}

function baseParams(
  widthMm: number,
  heightMm: number,
  overrides: Partial<MultiPenCopperplateParams> = {},
): MultiPenCopperplateParams {
  return {
    widthMm,
    heightMm,
    homeX: widthMm / 2,
    homeY: 0,
    bounds: { left: 0, top: 0, right: widthMm, bottom: heightMm },
    brightness: 0,
    contrast: 0,
    blackPoint: 0.04,
    whitePoint: 0.94,
    gamma: 0.95,
    detailBoost: 0.2,
    densityScale: 1.15,
    flowSmoothness: 1.0,
    backgroundAngleDeg: -30,
    protectHighlights: true,
    plateBorder: false,
    penSelectionMode: 'all',
    maxPens: 4,
    colorSaturation: 1.1,
    ...overrides,
  }
}

function validateMuralCommands(commands: string[], widthMm: number, heightMm: number) {
  expect(commands.length).toBeGreaterThanOrEqual(3)
  expect(commands[0]).toMatch(/^d\d+(\.\d+)?$/)
  expect(commands[1]).toMatch(/^h\d+(\.\d+)?$/)
  let penDown = false
  for (let i = 2; i < commands.length; i++) {
    const line = commands[i]
    if (line === 'p0') {
      penDown = false
    } else if (line === 'p1') {
      penDown = true
    } else if (line.startsWith('c ')) {
      const parts = line.slice(2).split(' ')
      expect(parts).toHaveLength(6)
      for (let k = 0; k < 6; k += 2) {
        const x = Number(parts[k])
        const y = Number(parts[k + 1])
        expect(Number.isFinite(x)).toBe(true)
        expect(Number.isFinite(y)).toBe(true)
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThanOrEqual(widthMm + 0.05)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(y).toBeLessThanOrEqual(heightMm + 0.05)
      }
    } else {
      const parts = line.split(' ')
      expect(parts).toHaveLength(2)
      const x = Number(parts[0])
      const y = Number(parts[1])
      expect(Number.isFinite(x)).toBe(true)
      expect(Number.isFinite(y)).toBe(true)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(widthMm + 0.05)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(heightMm + 0.05)
    }
  }
  expect(penDown).toBe(false)
}

function sampleRegionMeanRgb(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  x0Frac: number,
  y0Frac: number,
  x1Frac: number,
  y1Frac: number,
): [number, number, number] {
  const ix0 = Math.floor(x0Frac * w)
  const ix1 = Math.ceil(x1Frac * w)
  const iy0 = Math.floor(y0Frac * h)
  const iy1 = Math.ceil(y1Frac * h)
  let r = 0
  let g = 0
  let b = 0
  let count = 0
  for (let y = iy0; y < iy1; y++) {
    for (let x = ix0; x < ix1; x++) {
      const p = (y * w + x) * 4
      r += rgba[p]
      g += rgba[p + 1]
      b += rgba[p + 2]
      count++
    }
  }
  return count > 0 ? [r / count, g / count, b / count] : [255, 255, 255]
}

describe('RGB PenPhysics & Multi-Pen Copperplate Flow', () => {
  const fineCmyk: PenSpec[] = [
    { id: 'c', name: 'Cyan 04', color: '#0093d0', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', surface: 'paper' },
    { id: 'm', name: 'Magenta 04', color: '#d81b60', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', surface: 'paper' },
    { id: 'y', name: 'Yellow 04', color: '#f5c400', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', surface: 'paper' },
    { id: 'k', name: 'Black 04', color: '#181818', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', surface: 'paper' },
  ]

  it('mixes translucent yellow + cyan subtractively to green without turning yellow black on double pass', () => {
    const yellow = resolvePenPhysics(fineCmyk[2])
    const cyan = resolvePenPhysics(fineCmyk[0])
    const whitePaint = resolvePenPhysics({
      id: 'w',
      name: 'White Paint',
      color: '#f5f5f5',
      style: 'marker',
      tipWidthMm: 1.0,
      inkType: 'opaque',
      surface: 'paper',
    })

    // 2 passes of yellow on white stay bright yellow (R and G high, B low)
    const afterY2 = yellow.reflectanceRgbForDose(2.0, [1, 1, 1])
    expect(afterY2[0]).toBeGreaterThan(0.75)
    expect(afterY2[1]).toBeGreaterThan(0.5)
    expect(afterY2[2]).toBeLessThan(0.08)

    // Cyan glazed on top of yellow produces green (G dominates both R and B)
    const afterGreen = cyan.reflectanceRgbForDose(1.0, afterY2)
    expect(afterGreen[1]).toBeGreaterThan(afterGreen[0] * 2.5)
    expect(afterGreen[1]).toBeGreaterThan(afterGreen[2] * 2.5)

    // Opaque white paint lightens a dark background
    const darkBg: [number, number, number] = [0.05, 0.05, 0.05]
    const afterWhite = whitePaint.reflectanceRgbForDose(1.0, darkBg)
    expect(afterWhite[0]).toBeGreaterThan(0.8)
    expect(afterWhite[1]).toBeGreaterThan(0.8)
    expect(afterWhite[2]).toBeGreaterThan(0.8)
  })

  it('separates a multi-color image into ordered CMYK+Black fine-pen passes and reproduces each hue', () => {
    // 4 colored quadrants (Cyan, Magenta, Yellow, Green via C+Y) on white background
    const img = makeColorImage(160, 160, (x, y) => {
      if (x < 16 || x >= 144 || y < 16 || y >= 144) return [255, 255, 255, 255]
      if (x < 76 && y < 76) return [10, 145, 215, 255] // Cyan-blue (top-left)
      if (x >= 84 && y < 76) return [215, 35, 95, 255] // Magenta-red (top-right)
      if (x < 76 && y >= 84) return [245, 200, 15, 255] // Yellow (bottom-left)
      if (x >= 84 && y >= 84) return [30, 145, 60, 255] // Green (bottom-right)
      return [255, 255, 255, 255]
    })

    const source = createLinearSourceField(img, 120, 120)
    const res = generateMultiPenCopperplateFlow(source, fineCmyk, baseParams(120, 120, { penSelectionMode: 'all' }))

    expect(res.layers.length).toBeGreaterThanOrEqual(3)
    // Yellow (lightest) should come first
    expect(res.layers[0].pen.id).toBe('y')
    for (const layer of res.layers) {
      validateMuralCommands(layer.commands, 120, 120)
      expect(layer.strokeCount).toBeGreaterThan(0)
    }

    // Render RGB InkSim preview and verify each quadrant has the right dominant hue
    const preview = renderMultiLayerCommandPreview(
      res.layers.map((l) => ({ parsed: parseCommandStrokes(l.commands), physics: resolvePenPhysics(l.pen) })),
      120,
      120,
      { outWidth: 160, outHeight: 160, mode: 'wall', viewingDistanceM: 1.0 },
    )
    expect(preview.soakFraction).toBeLessThan(0.05)

    const tl = sampleRegionMeanRgb(preview.rgba, 160, 160, 0.16, 0.16, 0.42, 0.42) // Cyan-blue
    const tr = sampleRegionMeanRgb(preview.rgba, 160, 160, 0.58, 0.16, 0.84, 0.42) // Magenta-red
    const bl = sampleRegionMeanRgb(preview.rgba, 160, 160, 0.16, 0.58, 0.42, 0.84) // Yellow
    const br = sampleRegionMeanRgb(preview.rgba, 160, 160, 0.58, 0.58, 0.84, 0.84) // Green (C+Y)

    expect(tl[2]).toBeGreaterThan(tl[0] + 25)
    expect(tr[0]).toBeGreaterThan(tr[1] + 25)
    expect(bl[0]).toBeGreaterThan(bl[2] + 35)
    expect(bl[1]).toBeGreaterThan(bl[2] + 30)
    expect(br[1]).toBeGreaterThan(br[0] + 10)
    expect(br[1]).toBeGreaterThan(br[2] + 10)

    // Color score should decisively beat monochrome black-only on this colorful image
    const colorScore = evaluateMultiLayerPrintScore(
      res.layers.map((l) => ({ commands: l.commands, physics: resolvePenPhysics(l.pen) })),
      source,
      { bounds: { left: 0, top: 0, right: 120, bottom: 120 }, maxGridPx: 240 },
    )
    const monoRes = generateMultiPenCopperplateFlow(source, [fineCmyk[3]], baseParams(120, 120))
    const monoScore = evaluateMultiLayerPrintScore(
      monoRes.layers.map((l) => ({ commands: l.commands, physics: resolvePenPhysics(l.pen) })),
      source,
      { bounds: { left: 0, top: 0, right: 120, bottom: 120 }, maxGridPx: 240 },
    )
    expect(colorScore.colorError!).toBeLessThan(monoScore.colorError! * 0.75)
  })

  it('auto-selects only needed pens from a larger drawer (skips unused hues on grayscale)', () => {
    const grayImg = makeColorImage(120, 120, (x, y) => {
      const dx = x - 60
      const dy = y - 60
      const d = Math.hypot(dx, dy)
      if (d > 42) return [255, 255, 255, 255]
      const v = Math.round(30 + (d / 42) * 180)
      return [v, v, v, 255]
    })
    const source = createLinearSourceField(grayImg, 100, 100)
    const res = generateMultiPenCopperplateFlow(
      source,
      fineCmyk,
      baseParams(100, 100, { penSelectionMode: 'auto', maxPens: 4 }),
    )
    // Grayscale sphere should pick only Black (no cyan/magenta/yellow waste)
    expect(res.layers).toHaveLength(1)
    expect(res.layers[0].pen.id).toBe('k')
  })

  it('combines mixed tip styles and sizes (broad marker shadow + fine pen detail)', () => {
    const mixedBlack: PenSpec[] = [
      { id: 'broad', name: 'Black Marker 1.5', color: '#181818', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', surface: 'paper' },
      { id: 'fine', name: 'Black Fine 03', color: '#181818', style: 'fine', tipWidthMm: 0.3, inkType: 'translucent', surface: 'paper' },
    ]
    // Large dark smooth block + fine midtone gradient band
    const img = makeColorImage(140, 140, (x, y) => {
      if (x >= 18 && x < 72 && y >= 18 && y < 122) return [20, 20, 20, 255]
      if (x >= 80 && x < 126 && y >= 18 && y < 122) {
        const stripe = ((x + y) % 8 < 4) ? 140 : 210
        return [stripe, stripe, stripe, 255]
      }
      return [255, 255, 255, 255]
    })
    const source = createLinearSourceField(img, 120, 120)
    const res = generateMultiPenCopperplateFlow(
      source,
      mixedBlack,
      baseParams(120, 120, { penSelectionMode: 'all' }),
    )
    expect(res.layers).toHaveLength(2)
    // Broad marker goes first as shadow/wash, fine pen goes second as detail
    expect(res.layers[0].pen.id).toBe('broad')
    expect(res.layers[1].pen.id).toBe('fine')
    expect(res.layers[0].role).toBe('shadow')
    expect(res.layers[1].role).toBe('detail')
    for (const layer of res.layers) {
      validateMuralCommands(layer.commands, 120, 120)
      expect(layer.strokeCount).toBeGreaterThan(0)
    }
  })

  it('integrates end-to-end through renderCopperplateFlow when penSpecs are passed', () => {
    const img = makeColorImage(100, 100, (x, y) => {
      if (x >= 20 && x < 50 && y >= 20 && y < 80) return [220, 40, 60, 255]
      if (x >= 50 && x < 80 && y >= 20 && y < 80) return [20, 100, 210, 255]
      return [255, 255, 255, 255]
    })
    const out = renderCopperplateFlow(
      {
        type: 'renderCopperplateFlow',
        imageData: img,
        widthMm: 100,
        heightMm: 100,
        homeX: 50,
        homeY: 0,
        brightness: 0,
        contrast: 0,
        blackPoint: 0.04,
        whitePoint: 0.94,
        gamma: 0.95,
        detailBoost: 0.2,
        densityScale: 1.1,
        flowSmoothness: 1.0,
        backgroundAngleDeg: -30,
        protectHighlights: true,
        plateBorder: false,
        penWidthMm: 0.4,
        penSpecs: [
          { id: 'r', name: 'Red 04', color: '#d32f2f', style: 'fine', tipWidthMm: 0.4, surface: 'paper' },
          { id: 'b', name: 'Blue 04', color: '#1e56c5', style: 'fine', tipWidthMm: 0.4, surface: 'paper' },
        ],
        penSelectionMode: 'all',
        colorSaturation: 1.1,
        imageLeft: 0,
        imageTop: 0,
        imageRight: 100,
        imageBottom: 100,
      },
      () => {},
    )
    expect(out.layers).toBeDefined()
    expect(out.layers!.length).toBe(2)
    expect(out.scoreBreakdown?.colorError).toBeDefined()
    expect(out.scoreBreakdown!.colorError!).toBeLessThan(0.35)
  })

  it('orders colored opaque acrylic markers before fine dark detail pens when combining kits', () => {
    const crossKit: PenSpec[] = [
      { id: 'sc-orange', name: 'Sharpie Orange', color: '#ff9252', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', surface: 'paper' },
      { id: 's322-black', name: 'Black #9', color: '#181818', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', surface: 'paper' },
    ]
    const img = makeColorImage(120, 120, (x, y) => {
      if (x >= 16 && x < 64 && y >= 16 && y < 104) return [245, 145, 85, 255]
      if (x >= 68 && x < 104 && y >= 16 && y < 104) return [25, 25, 25, 255]
      return [255, 255, 255, 255]
    })
    const source = createLinearSourceField(img, 100, 100)
    const res = generateMultiPenCopperplateFlow(
      source,
      crossKit,
      baseParams(100, 100, { penSelectionMode: 'all' }),
    )
    expect(res.layers).toHaveLength(2)
    // Broad opaque orange wash should paint first, fine black detail second
    expect(res.layers[0].pen.id).toBe('sc-orange')
    expect(res.layers[1].pen.id).toBe('s322-black')
  })
})
