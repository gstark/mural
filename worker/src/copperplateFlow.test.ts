import { describe, expect, it } from 'vitest'
import { createLinearSourceField } from './rasterField'
import { resolvePenPhysics } from './penModel'
import { generateCopperplateFlow, renderCopperplateFlow, type CopperplateFlowParams } from './copperplateFlow'
import { parseCommandStrokes, rasterizeDoseGrid } from './commandRasterizer'

function makeImage(size: number, pixelFn: (x: number, y: number) => [number, number]): ImageData {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [gray, alpha] = pixelFn(x, y)
      const i = (y * size + x) * 4
      data[i] = data[i + 1] = data[i + 2] = Math.max(0, Math.min(255, Math.round(gray)))
      data[i + 3] = Math.max(0, Math.min(255, Math.round(alpha)))
    }
  }
  return { data, width: size, height: size, colorSpace: 'srgb' } as ImageData
}

function baseParams(widthMm: number, heightMm: number, overrides: Partial<CopperplateFlowParams> = {}): CopperplateFlowParams {
  return {
    widthMm,
    heightMm,
    homeX: widthMm / 2,
    homeY: 0,
    bounds: { left: 0, top: 0, right: widthMm, bottom: heightMm },
    brightness: 0,
    contrast: 0,
    blackPoint: 0.04,
    whitePoint: 0.92,
    gamma: 0.95,
    detailBoost: 0.2,
    densityScale: 1.2,
    flowSmoothness: 1.0,
    backgroundAngleDeg: -30,
    protectHighlights: true,
    plateBorder: false,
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

describe('Copperplate Flow renderer', () => {
  const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })

  it('draws nothing on a pure white or fully transparent image', () => {
    const white = makeImage(120, () => [255, 255])
    const transparent = makeImage(120, () => [0, 0])

    const resWhite = generateCopperplateFlow(createLinearSourceField(white, 120, 120), marker, baseParams(120, 120))
    expect(resWhite.penLiftCount).toBe(0)
    expect(resWhite.drawDistance).toBe(0)
    validateMuralCommands(resWhite.commands, 120, 120)

    const resTrans = generateCopperplateFlow(createLinearSourceField(transparent, 120, 120), marker, baseParams(120, 120))
    expect(resTrans.penLiftCount).toBe(0)
    expect(resTrans.drawDistance).toBe(0)
    validateMuralCommands(resTrans.commands, 120, 120)
  })

  it('keeps strokes inside a dark square with valid Mural commands and low soaking', () => {
    const img = makeImage(160, (x, y) => (x >= 35 && x < 125 && y >= 35 && y < 125 ? [15, 255] : [255, 255]))
    const source = createLinearSourceField(img, 160, 160)
    const res = generateCopperplateFlow(source, marker, baseParams(160, 160))

    validateMuralCommands(res.commands, 160, 160)
    expect(res.drawDistance).toBeGreaterThan(500)

    const parsed = parseCommandStrokes(res.commands)
    expect(parsed.segmentCount).toBeGreaterThan(20)
    for (let i = 0; i < parsed.segmentCount; i++) {
      expect(parsed.x0[i]).toBeGreaterThan(30)
      expect(parsed.x0[i]).toBeLessThan(130)
      expect(parsed.y0[i]).toBeGreaterThan(30)
      expect(parsed.y0[i]).toBeLessThan(130)
    }

    const dose = rasterizeDoseGrid(parsed, 160, 160, 1.5, marker)
    expect(dose.soakFraction).toBeLessThan(0.02)
  })

  it('protects sharp bright specular glints embedded in a dark circle', () => {
    // Dark iris circle (radius 30 mm) with a crisp 4 mm specular catchlight glint at center
    const img = makeImage(140, (x, y) => {
      const r = Math.hypot(x - 70, y - 70)
      if (r < 4) return [245, 255]
      if (r < 32) return [25, 255]
      return [245, 255]
    })
    const source = createLinearSourceField(img, 140, 140)
    const res = generateCopperplateFlow(source, marker, baseParams(140, 140, { protectHighlights: true }))

    validateMuralCommands(res.commands, 140, 140)
    const parsed = parseCommandStrokes(res.commands)
    const dose = rasterizeDoseGrid(parsed, 140, 140, 2.0, marker)

    // Center pixel at (70 mm, 70 mm) should stay un-inked while the surrounding iris ring is inked
    const cx = Math.round(70 * dose.pxPerMm)
    const cy = Math.round(70 * dose.pxPerMm)
    expect(dose.physicalPasses[cy * dose.width + cx]).toBeLessThan(0.25)

    // Ring at radius 18 mm should have substantial ink
    const rx = Math.round(88 * dose.pxPerMm)
    let ringInked = 0
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        if (dose.physicalPasses[(cy + dy) * dose.width + (rx + dx)] > 0.5) ringInked++
      }
    }
    expect(ringInked).toBeGreaterThan(10)
  })

  it('scales ribbon density automatically with pen tip width', () => {
    const img = makeImage(140, (x, y) => {
      const r = Math.hypot(x - 70, y - 70)
      if (r > 55) return [255, 255]
      // Smooth shaded sphere
      return [Math.round(30 + 180 * Math.max(0, 1 - r / 55)), 255]
    })
    const source = createLinearSourceField(img, 140, 140)
    const finePen = resolvePenPhysics({ style: 'fine', tipWidthMm: 0.6, surface: 'paper' })

    const resMarker = generateCopperplateFlow(source, marker, baseParams(140, 140))
    const resFine = generateCopperplateFlow(source, finePen, baseParams(140, 140))

    validateMuralCommands(resMarker.commands, 140, 140)
    validateMuralCommands(resFine.commands, 140, 140)
    expect(resFine.drawDistance).toBeGreaterThan(resMarker.drawDistance * 1.4)
    // Smooth shaded sphere produces curved engraving ribbons emitted as native cubic Beziers.
    const curveCmds = resFine.commands.filter((c) => c.startsWith('c '))
    expect(curveCmds.length).toBeGreaterThan(10)
  })

  it('clips strictly to Paper-mode bounds and supports renderCopperplateFlow worker entrypoint', () => {
    const img = makeImage(160, () => [45, 255])
    const out = renderCopperplateFlow(
      {
        type: 'renderCopperplateFlow',
        imageData: img,
        widthMm: 160,
        heightMm: 160,
        homeX: 80,
        homeY: 0,
        brightness: 0,
        contrast: 0,
        blackPoint: 0.05,
        whitePoint: 0.9,
        gamma: 0.9,
        detailBoost: 0.2,
        densityScale: 1.1,
        flowSmoothness: 1.0,
        backgroundAngleDeg: -30,
        protectHighlights: true,
        plateBorder: true,
        penWidthMm: 1.5,
        penSpec: { style: 'marker', tipWidthMm: 1.5, surface: 'paper' },
        skipSvgJson: true,
        imageLeft: 20,
        imageTop: 25,
        imageRight: 130,
        imageBottom: 135,
      },
      () => {},
    )

    validateMuralCommands(out.commands, 160, 160)
    expect(out.svgJson).toBe('')
    expect(out.scoreBreakdown).toBeDefined()
    expect(out.scoreBreakdown!.toneFar).toBeLessThan(0.20)
    expect(out.scoreBreakdown!.soakFraction).toBeLessThan(0.02)

    const parsed = parseCommandStrokes(out.commands)
    for (let i = 0; i < parsed.segmentCount; i++) {
      expect(parsed.x0[i]).toBeGreaterThanOrEqual(19.9)
      expect(parsed.x0[i]).toBeLessThanOrEqual(130.1)
      expect(parsed.y0[i]).toBeGreaterThanOrEqual(24.9)
      expect(parsed.y0[i]).toBeLessThanOrEqual(135.1)
    }
  })
})
