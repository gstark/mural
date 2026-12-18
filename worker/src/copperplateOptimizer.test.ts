import { describe, expect, it } from 'vitest'
import { createLinearSourceField } from './rasterField'
import { resolvePenPhysics, type PenSpec } from './penModel'
import { generateCopperplateFlow } from './copperplateFlow'
import { evaluatePrintScore } from './printScore'
import { optimizeCopperplateFlow } from './copperplateOptimizer'

function makePortraitLikeGray(size: number): ImageData {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x / size - 0.5) * 2
      const ny = (y / size - 0.5) * 2
      const r = Math.hypot(nx * 1.1, ny * 0.9)
      let gray: number
      if (r < 0.62) {
        // Softly shaded oval with two dark eyes & a subtle bright forehead highlight
        const dLeft = Math.hypot(nx + 0.2, ny + 0.1)
        const dRight = Math.hypot(nx - 0.2, ny + 0.1)
        const eye = dLeft < 0.08 || dRight < 0.08 ? -95 : 0
        gray = 165 - r * 75 + nx * 35 + eye
      } else {
        // Dark textured background
        gray = 42 + ((Math.floor(y / 14) + Math.floor(x / 22)) % 2 === 0 ? 18 : -8)
      }
      const v = Math.max(0, Math.min(255, Math.round(gray)))
      const i = (y * size + x) * 4
      data[i] = v
      data[i + 1] = v
      data[i + 2] = v
      data[i + 3] = 255
    }
  }
  return { data, width: size, height: size, colorSpace: 'srgb' } as ImageData
}

function makeColorScene(size: number): ImageData {
  const data = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = x / size
      const ny = y / size
      let r = 240
      let g = 235
      let b = 225
      if (Math.hypot(nx - 0.35, ny - 0.45) < 0.24) {
        // Warm golden disk
        r = 235
        g = 175
        b = 45
      } else if (Math.hypot(nx - 0.68, ny - 0.55) < 0.22) {
        // Deep crimson shape
        r = 185
        g = 38
        b = 58
      } else if (ny > 0.78) {
        // Dark charcoal band
        r = 35
        g = 35
        b = 40
      }
      const i = (y * size + x) * 4
      data[i] = r
      data[i + 1] = g
      data[i + 2] = b
      data[i + 3] = 255
    }
  }
  return { data, width: size, height: size, colorSpace: 'srgb' } as ImageData
}

describe('Copperplate Flow optimizer', () => {
  const machine = { topDistance: 1200, drawSpeed: 2000 }
  const penSpec: Partial<PenSpec> = { style: 'marker', tipWidthMm: 1.5, color: '#181818', surface: 'paper' }

  it('optimizes single-pen parameters to match or beat defaults and preserves plateBorder', () => {
    const img = makePortraitLikeGray(96)
    const widthMm = 120
    const heightMm = 120
    const bounds = { left: 0, top: 0, right: widthMm, bottom: heightMm }
    const source = createLinearSourceField(img, widthMm, heightMm)
    const physics = resolvePenPhysics(penSpec, 1.5)

    const baselineGen = generateCopperplateFlow(source, physics, {
      widthMm,
      heightMm,
      homeX: 60,
      homeY: 0,
      bounds,
      brightness: 0,
      contrast: 0,
      blackPoint: 0.05,
      whitePoint: 0.90,
      gamma: 0.9,
      detailBoost: 0.22,
      densityScale: 1.2,
      flowSmoothness: 1.0,
      backgroundAngleDeg: -30,
      protectHighlights: true,
      plateBorder: true,
    })
    const baselineScore = evaluatePrintScore(baselineGen.commands, source, physics, { bounds, maxGridPx: 640 })

    const stages: string[] = []
    const res = optimizeCopperplateFlow(
      {
        imageData: img,
        widthMm,
        heightMm,
        homeX: 60,
        homeY: 0,
        bounds,
        penSpec,
        penWidthMm: 1.5,
        machine,
        timeLimitSec: null,
        maxBytes: 2500 * 1024,
        initialParams: { plateBorder: true },
        onProgress: (p) => stages.push(p.stage),
      },
      source,
    )

    expect(res.isMultiPen).toBe(false)
    expect(res.bestParams.plateBorder).toBe(true)
    expect(res.evaluations).toBeGreaterThan(5)
    expect(stages.length).toBeGreaterThan(3)
    expect(res.commands[0]).toMatch(/^d\d+(\.\d+)?$/)
    expect(res.commands[1]).toMatch(/^h\d+(\.\d+)?$/)
    expect(res.commands[res.commands.length - 1]).toBe('p0')
    expect(res.score.total).toBeLessThanOrEqual(baselineScore.total + 0.005)
    expect(res.withinTimeLimit).toBe(true)
    expect(res.withinByteLimit).toBe(true)
    expect(res.preview).toBeDefined()
    expect(res.preview!.width).toBeGreaterThan(0)
    expect(res.preview!.height).toBeGreaterThan(0)
    expect(res.preview!.rgba.length).toBe(res.preview!.width * res.preview!.height * 4)
    for (const alt of res.alternatives) {
      expect(alt.preview).toBeDefined()
      expect(alt.generatedMono).toBeDefined()
    }
  })

  it('strictly respects locked parameters', () => {
    const img = makePortraitLikeGray(84)
    const widthMm = 100
    const heightMm = 100
    const bounds = { left: 0, top: 0, right: widthMm, bottom: heightMm }

    const locked = {
      densityScale: 0.95,
      flowSmoothness: 1.2,
      backgroundAngleDeg: 30,
      gamma: 1.2,
      protectHighlights: false,
    }

    const res = optimizeCopperplateFlow({
      imageData: img,
      widthMm,
      heightMm,
      homeX: 50,
      homeY: 0,
      bounds,
      penSpec,
      penWidthMm: 1.5,
      machine,
      timeLimitSec: null,
      maxBytes: 2500 * 1024,
      lockedParams: locked,
    })

    expect(res.bestParams.densityScale).toBe(0.95)
    expect(res.bestParams.flowSmoothness).toBe(1.2)
    expect(res.bestParams.backgroundAngleDeg).toBe(30)
    expect(res.bestParams.gamma).toBe(1.2)
    expect(res.bestParams.protectHighlights).toBe(false)
    for (const alt of res.alternatives) {
      expect(alt.params.densityScale).toBe(0.95)
      expect(alt.params.backgroundAngleDeg).toBe(30)
    }
  })

  it('backs off density when constrained by a tight time limit', () => {
    const img = makePortraitLikeGray(84)
    const widthMm = 110
    const heightMm = 110
    const bounds = { left: 0, top: 0, right: widthMm, bottom: heightMm }

    const res = optimizeCopperplateFlow({
      imageData: img,
      widthMm,
      heightMm,
      homeX: 55,
      homeY: 0,
      bounds,
      penSpec,
      penWidthMm: 1.5,
      machine,
      timeLimitSec: 30,
      maxBytes: 2500 * 1024,
    })

    expect(res.bestParams.densityScale).toBeLessThanOrEqual(0.85)
    expect(res.seconds).toBeGreaterThan(0)
  })

  it('does not bleach tone controls when an unattainable time limit clamps density to minimum', () => {
    const img = makePortraitLikeGray(84)
    const widthMm = 110
    const heightMm = 110
    const bounds = { left: 0, top: 0, right: widthMm, bottom: heightMm }
    const source = createLinearSourceField(img, widthMm, heightMm)

    const resTight = optimizeCopperplateFlow(
      {
        imageData: img,
        widthMm,
        heightMm,
        homeX: 55,
        homeY: 0,
        bounds,
        penSpec,
        penWidthMm: 1.5,
        machine,
        timeLimitSec: 5,
        maxBytes: 2500 * 1024,
        initialParams: { whitePoint: 70, gamma: 1.8, densityScale: 0.6 },
      },
      source,
    )

    const resPureQualityAtMin = optimizeCopperplateFlow(
      {
        imageData: img,
        widthMm,
        heightMm,
        homeX: 55,
        homeY: 0,
        bounds,
        penSpec,
        penWidthMm: 1.5,
        machine,
        timeLimitSec: null,
        maxBytes: 2500 * 1024,
        lockedParams: { densityScale: 0.6 },
      },
      source,
    )

    expect(resTight.bestParams.densityScale).toBe(0.6)
    expect(resTight.withinTimeLimit).toBe(false)
    expect(resTight.score.total).toBeLessThanOrEqual(resPureQualityAtMin.score.total + 0.01)
  })

  it('optimizes multi-pen color Copperplate Flow and respects locked colorSaturation', () => {
    const img = makeColorScene(84)
    const widthMm = 110
    const heightMm = 110
    const bounds = { left: 0, top: 0, right: widthMm, bottom: heightMm }

    const kitSpecs: Partial<PenSpec>[] = [
      { id: 'y', name: 'Yellow', color: '#f4b61a', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', surface: 'paper' },
      { id: 'r', name: 'Crimson', color: '#d62839', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', surface: 'paper' },
      { id: 'k', name: 'Black', color: '#181818', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', surface: 'paper' },
    ]

    const res = optimizeCopperplateFlow({
      imageData: img,
      widthMm,
      heightMm,
      homeX: 55,
      homeY: 0,
      bounds,
      penSpec,
      penWidthMm: 1.5,
      penSpecs: kitSpecs,
      penSelectionMode: 'all',
      maxPens: 3,
      colorSaturation: 1.15,
      machine,
      timeLimitSec: null,
      maxBytes: 2500 * 1024,
      lockedParams: { colorSaturation: 1.15 },
    })

    expect(res.isMultiPen).toBe(true)
    expect(res.generatedMulti).toBeDefined()
    expect(res.generatedMulti!.layers.length).toBeGreaterThanOrEqual(2)
    expect(res.bestParams.colorSaturation).toBe(1.15)
    expect(res.score.colorError).toBeDefined()
    expect(Number.isFinite(res.score.colorError!)).toBe(true)
    expect(res.withinByteLimit).toBe(true)
    expect(res.preview).toBeDefined()
    expect(res.preview!.rgba.length).toBe(res.preview!.width * res.preview!.height * 4)
    for (const alt of res.alternatives) {
      expect(alt.preview).toBeDefined()
      expect(alt.generatedMulti).toBeDefined()
    }
  })
})
