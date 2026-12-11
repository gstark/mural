import { describe, expect, it } from 'vitest'
import { resolvePenPhysics, linearToSrgb, srgbToLinear } from './penModel'
import { parseCommandStrokes, rasterizeDoseGrid, renderCommandPreview } from './commandRasterizer'
import { createLinearSourceField } from './rasterField'
import { buildZigZagLut, periodicZigZagReflectance } from './inkCoverage'
import { generateZigZagCommands, segmentIsOpaqueDDA } from './zigzagCore'
import { evaluatePrintScore } from './printScore'
import { optimizeRasterZigZag } from './zigZagOptimizer'
import { measureDrawingSecondsExact } from './timing'
import { decodePngRgba, encodePngRgba } from './cli/pngCodec'
import { applyPaperCanvasToCommands, computePaperLayout } from '../../ui/src/paper'

function makeImage(w: number, h: number, luma: (x: number, y: number) => number, alpha?: (x: number, y: number) => number): ImageData {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const v = Math.max(0, Math.min(255, Math.round(luma(x, y))))
      data[i] = data[i + 1] = data[i + 2] = v
      data[i + 3] = alpha ? alpha(x, y) : 255
    }
  }
  return { data, width: w, height: h, colorSpace: 'srgb' } as ImageData
}

describe('penModel', () => {
  it('differentiates fine point, ballpoint, marker, and chisel physics', () => {
    const fine = resolvePenPhysics({ style: 'fine', tipWidthMm: 0.3, surface: 'paper' })
    const ball = resolvePenPhysics({ style: 'ballpoint', tipWidthMm: 0.5, surface: 'paper' })
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const markerWall = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'wall' })
    const chisel = resolvePenPhysics({ style: 'chisel', tipWidthMm: 4.0, minorWidthMm: 1.0, nibAngleDeg: 0, surface: 'paper' })

    expect(marker.bleedMm).toBeGreaterThan(fine.bleedMm * 5)
    expect(marker.dwellPoolMm).toBeGreaterThan(fine.dwellPoolMm * 4)
    expect(markerWall.bleedMm).toBeGreaterThan(marker.bleedMm)
    expect(ball.singlePassOpacity).toBeLessThan(marker.singlePassOpacity)
    expect(fine.minHalfWaveMm).toBeLessThan(marker.minHalfWaveMm)

    // Chisel width varies strongly with stroke direction and Ramanujan mean is exact when minor === core.
    expect(chisel.coreWidthAtAngle(0)).toBeCloseTo(1.0, 2)
    expect(chisel.coreWidthAtAngle(Math.PI / 2)).toBeCloseTo(4.0, 2)
    const roundChisel = resolvePenPhysics({ style: 'chisel', tipWidthMm: 2.0, minorWidthMm: 2.0, nibAngleDeg: 0, surface: 'smooth' })
    expect(roundChisel.effectiveWidthMm).toBeCloseTo(2.0 + 2 * roundChisel.bleedMm, 4)

    // Single-pass black marker looks dark (< 0.20 sRGB), not washed-out gray.
    expect(linearToSrgb(marker.reflectanceForDose(1))).toBeLessThan(0.20)
    // Second pass darkens further via Beer-Lambert transmittance.
    expect(ball.reflectanceForDose(2)).toBeLessThan(ball.reflectanceForDose(1))
  })
})

describe('commandRasterizer', () => {
  it('avoids polka-dot double-counting at collinear joints while accumulating crossing passes', () => {
    const fine = resolvePenPhysics({ style: 'fine', tipWidthMm: 1.0, surface: 'smooth' })
    // Straight polyline broken into two collinear segments at x = 20.
    const collinear = parseCommandStrokes(['p0', '5 20', 'p1', '20 20', '35 20', 'p0'])
    const grid = rasterizeDoseGrid(collinear, 40, 40, 4, fine)
    const atMid = grid.dose[20 * 4 * grid.width + 12 * 4]
    const atJoint = grid.dose[20 * 4 * grid.width + 20 * 4]
    // Collinear joint must have ~1.0 pass, NOT 2.0 passes.
    expect(atJoint).toBeCloseTo(atMid, 1)
    expect(atJoint).toBeLessThan(1.15)

    // Two orthogonal crossing strokes at (20, 20) MUST accumulate ~2.0 passes.
    const cross = parseCommandStrokes(['p0', '5 20', 'p1', '35 20', 'p0', '20 5', 'p1', '20 35', 'p0'])
    const crossGrid = rasterizeDoseGrid(cross, 40, 40, 4, fine)
    const atCross = crossGrid.dose[20 * 4 * crossGrid.width + 20 * 4]
    expect(atCross).toBeGreaterThan(1.85)
  })

  it('conserves sub-pixel ink energy for thin 0.3 mm pens at overview scale and downsamples in linear light', () => {
    const fine = resolvePenPhysics({ style: 'fine', tipWidthMm: 0.3, surface: 'smooth' })
    // Horizontal parallel lines spaced 2 mm apart across 100 x 100 mm -> ~16% ink coverage.
    const cmds = ['p0']
    for (let y = 1; y < 100; y += 2) {
      cmds.push(`0 ${y}`, 'p1', `100 ${y}`, 'p0')
    }
    const parsed = parseCommandStrokes(cmds)
    const preview = renderCommandPreview(parsed, 100, 100, fine, {
      outWidth: 100,
      outHeight: 100,
      mode: 'actual',
    })
    // Measure average linear reflectance in the interior.
    let linSum = 0
    let count = 0
    for (let y = 20; y < 80; y++) {
      for (let x = 20; x < 80; x++) {
        const p = (y * 100 + x) * 4
        linSum += srgbToLinear(preview.rgba[p] / 255)
        count++
      }
    }
    const meanLin = linSum / count
    const expectedCoverage = fine.effectiveWidthMm / 2
    const expectedLin = 1 - expectedCoverage * 0.96
    // Should match physical linear reflectance closely (no vanishing thin strokes, no sRGB darkening).
    expect(meanLin).toBeGreaterThan(expectedLin - 0.08)
    expect(meanLin).toBeLessThan(expectedLin + 0.08)
  })

  it('keeps rasterized tone shift-invariant under half-pixel shifts at 1 px/mm', () => {
    const pen = resolvePenPhysics({ style: 'fine', tipWidthMm: 1.2, surface: 'smooth' })
    const logOneMinusAlpha = Math.log(1 - pen.singlePassOpacity)
    const measureMean = (offsetY: number) => {
      const cmds = ['p0']
      for (let y = 3 + offsetY; y < 80; y += 3) {
        cmds.push(`0 ${y.toFixed(2)}`, 'p1', `80 ${y.toFixed(2)}`, 'p0')
      }
      const grid = rasterizeDoseGrid(parseCommandStrokes(cmds), 80, 80, 1.0, pen)
      let sum = 0
      let n = 0
      for (let y = 15; y < 65; y++) {
        for (let x = 15; x < 65; x++) {
          const d = grid.dose[y * grid.width + x]
          const t = d <= 0 ? 1 : Math.exp(logOneMinusAlpha * d)
          sum += pen.inkReflectance + (1 - pen.inkReflectance) * t
          n++
        }
      }
      return sum / n
    }
    const r0 = measureMean(0)
    const rHalf = measureMean(0.5)
    expect(Math.abs(r0 - rHalf)).toBeLessThan(0.03)
  })
})

describe('inkCoverage LUT & zigzagCore', () => {
  it('builds monotone physics-calibrated LUTs that reach deep black with in-phase nesting', () => {
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const lut = buildZigZagLut({
      physics: marker,
      spacingMm: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      mode: 'hybrid',
    })
    expect(lut.flatReflectance).toBeGreaterThan(0.6)
    expect(lut.darkReflectance).toBeLessThan(0.08)
    for (let i = 1; i < lut.reflectances.length; i++) {
      expect(lut.reflectances[i]).toBeLessThanOrEqual(lut.reflectances[i - 1] + 1e-6)
    }

    // In-phase nesting reaches darker blacks with lower peak dose than anti-phase collisions.
    const nested = periodicZigZagReflectance(1.8, 4.2, 6, marker, 0, false)
    const staggered = periodicZigZagReflectance(1.8, 4.2, 6, marker, 0, true)
    expect(nested.reflectance).toBeLessThan(staggered.reflectance)
    expect(nested.maxDose).toBeLessThan(staggered.maxDose)
  })

  it('keeps crisp horizontal edges contained with asymmetric half-band sampling and clips geometrically', () => {
    const W = 120
    const H = 120
    // Top half solid black, bottom half pure white.
    const img = makeImage(W, H, (_x, y) => (y < H / 2 ? 15 : 255))
    const source = createLinearSourceField(img, W, H)
    const pen = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.0, surface: 'paper' })

    const gen = generateZigZagCommands(source, pen, {
      widthMm: W,
      heightMm: H,
      homeX: 60,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: true,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0.15,
      bounds: { left: 10, top: 10, right: 110, bottom: 110 },
    })

    // Every pen-down vertex must remain strictly inside image bounds (no out-of-bounds spill).
    let penDown = false
    let bottomWhiteInkPoints = 0
    for (const cmd of gen.commands) {
      if (cmd === 'p1') { penDown = true; continue }
      if (cmd === 'p0') { penDown = false; continue }
      if (cmd[0] === 'd' || cmd[0] === 'h') continue
      const [xs, ys] = cmd.split(' ')
      const x = Number(xs)
      const y = Number(ys)
      if (penDown) {
        expect(x).toBeGreaterThanOrEqual(9.9)
        expect(x).toBeLessThanOrEqual(110.1)
        expect(y).toBeGreaterThanOrEqual(9.9)
        expect(y).toBeLessThanOrEqual(110.1)
        if (y > 68) bottomWhiteInkPoints++
      }
    }
    expect(bottomWhiteInkPoints).toBe(0)
  })

  it('enforces the ESP32 command byte budget on large dark walls', () => {
    const img = makeImage(160, 120, () => 20)
    const source = createLinearSourceField(img, 1200, 900)
    const fine = resolvePenPhysics({ style: 'fine', tipWidthMm: 0.3, surface: 'paper' })
    const maxBytes = 120_000

    const gen = generateZigZagCommands(source, fine, {
      widthMm: 1200,
      heightMm: 900,
      homeX: 600,
      homeY: 350,
      lineSpacing: 4,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      maxBytes,
      bounds: { left: 0, top: 0, right: 1200, bottom: 900 },
    })

    expect(gen.commandBytes).toBeLessThanOrEqual(maxBytes * 1.05)
    expect(gen.byteLimited).toBe(true)
    expect(gen.exceedsByteLimit).toBe(false)
  })

  it('matches mean linear reflectance across 0.34, 1, 2, and 8 px/mm against the periodic LUT', () => {
    const fine = resolvePenPhysics({ style: 'fine', tipWidthMm: 0.3, surface: 'paper' })
    const s = 5
    const h = 1.5
    const a = 2.0
    const lutStats = periodicZigZagReflectance(h, a, s, fine, 0, false)

    // Build a 100 x 100 mm uniform zig-zag field of identical geometry.
    const cmds: string[] = ['p0']
    for (let y = s / 2; y < 100; y += s) {
      cmds.push(`0 ${y.toFixed(1)}`, 'p1')
      let i = 0
      for (let x = 0; x <= 100; x += h, i++) {
        const yy = y + (i % 2 === 0 ? a : -a)
        cmds.push(`${x.toFixed(1)} ${yy.toFixed(1)}`)
      }
      cmds.push('p0')
    }
    const parsed = parseCommandStrokes(cmds)
    const logOneMinusAlpha = Math.log(1 - fine.singlePassOpacity)

    for (const ppm of [0.34, 1.0, 2.0, 8.0]) {
      const grid = rasterizeDoseGrid(parsed, 100, 100, ppm, fine)
      const x0 = Math.floor(20 * ppm)
      const x1 = Math.ceil(80 * ppm)
      const y0 = Math.floor(20 * ppm)
      const y1 = Math.ceil(80 * ppm)
      let sumR = 0
      let n = 0
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const d = grid.dose[y * grid.width + x]
          const t = d <= 0 ? 1 : Math.exp(logOneMinusAlpha * d)
          sumR += fine.inkReflectance + (1 - fine.inkReflectance) * t
          n++
        }
      }
      const meanR = sumR / n
      expect(Math.abs(meanR - lutStats.reflectance)).toBeLessThan(0.06)
    }
  })

  it('keeps flat-line LUT reflectance invariant to half-wave h', () => {
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const rShort = periodicZigZagReflectance(2, 0, 4, marker).reflectance
    const rLong = periodicZigZagReflectance(32, 0, 4, marker).reflectance
    expect(Math.abs(rShort - rLong)).toBeLessThan(0.005)
  })

  it('does not get stuck flat on a horizontal dark/light boundary straddled by a scanline', () => {
    const W = 120
    const H = 120
    // Black for y < 57, pure white for y >= 57. With s = 6, a scanline passes near y = 57.
    const img = makeImage(W, H, (_x, y) => (y < 57 ? 15 : 255))
    const source = createLinearSourceField(img, W, H)
    const pen = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.0, surface: 'paper' })
    const gen = generateZigZagCommands(source, pen, {
      widthMm: W,
      heightMm: H,
      homeX: 60,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: true,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: W, bottom: H },
    })

    // Count vertices in the boundary band [52, 60]: must have real zig-zag peaks into the dark side, not a 2-point line.
    let boundaryPts = 0
    for (const cmd of gen.commands) {
      if (cmd === 'p0' || cmd === 'p1' || cmd[0] === 'd' || cmd[0] === 'h') continue
      const y = Number(cmd.split(' ')[1])
      if (y >= 52 && y <= 60) boundaryPts++
    }
    expect(boundaryPts).toBeGreaterThan(25)
  })

  it('never draws pen-down links across transparent gaps even when liftOnBackground is false', () => {
    const W = 100
    const H = 100
    // Two opaque dark blocks separated by a 5 mm transparent vertical strip [47, 52].
    const img = makeImage(
      W,
      H,
      () => 20,
      (x) => (x >= 47 && x <= 52 ? 0 : 255),
    )
    const source = createLinearSourceField(img, W, H)
    const pen = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.0, surface: 'paper' })
    const gen = generateZigZagCommands(source, pen, {
      widthMm: W,
      heightMm: H,
      homeX: 50,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: W, bottom: H },
    })

    const parsed = parseCommandStrokes(gen.commands)
    let crossings = 0
    for (let i = 0; i < parsed.segmentCount; i++) {
      const minX = Math.min(parsed.x0[i], parsed.x1[i])
      const maxX = Math.max(parsed.x0[i], parsed.x1[i])
      if (minX < 48 && maxX > 51) crossings++
    }
    expect(crossings).toBe(0)
  })

  it('does not vault over a transparent cutout with a wide 1.5 mm marker or cross a 0.6 mm gap', () => {
    const W = 120
    const H = 120
    // 5 mm transparent gap [56..60] tested with 1.5 mm marker (large maxHalfWaveMm) and liftOnBackground = false.
    const img5 = makeImage(W, H, () => 40, (x) => (x >= 56 && x <= 60 ? 0 : 255))
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const gen5 = generateZigZagCommands(createLinearSourceField(img5, W, H), marker, {
      widthMm: W,
      heightMm: H,
      homeX: 60,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: W, bottom: H },
    })
    const parsed5 = parseCommandStrokes(gen5.commands)
    let cross5 = 0
    for (let i = 0; i < parsed5.segmentCount; i++) {
      if (Math.min(parsed5.x0[i], parsed5.x1[i]) < 56.5 && Math.max(parsed5.x0[i], parsed5.x1[i]) > 59.5) cross5++
    }
    expect(cross5).toBe(0)

    // 0.8 mm horizontal transparent strip between scanlines at y = 59.6..60.4 (10 px/mm image).
    const imgH = makeImage(200, 200, () => 30, (_x, y) => (y >= 99 && y <= 100 ? 0 : 255))
    const genH = generateZigZagCommands(createLinearSourceField(imgH, 100, 100), marker, {
      widthMm: 100,
      heightMm: 100,
      homeX: 50,
      homeY: 0,
      lineSpacing: 4,
      maxAmplitudeRatio: 0.5,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: 100, bottom: 100 },
    })
    // Ensure no pen-down connector leaps directly across the horizontal transparent seam [49.5, 50.5] at x margins.
    const parsedH = parseCommandStrokes(genH.commands)
    let linkCross = 0
    for (let i = 0; i < parsedH.segmentCount; i++) {
      const dx = Math.abs(parsedH.x1[i] - parsedH.x0[i])
      const minY = Math.min(parsedH.y0[i], parsedH.y1[i])
      const maxY = Math.max(parsedH.y0[i], parsedH.y1[i])
      if (dx < 1.0 && minY < 49.0 && maxY > 51.0) linkCross++
    }
    expect(linkCross).toBe(0)
  })

  it('draws peaks into the midtone side of a horizontal midtone/white boundary', () => {
    const W = 120
    const H = 120
    // Midtone luma 165 above y = 57, pure white below.
    const img = makeImage(W, H, (_x, y) => (y < 57 ? 165 : 255))
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const gen = generateZigZagCommands(createLinearSourceField(img, W, H), marker, {
      widthMm: W,
      heightMm: H,
      homeX: 60,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: true,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: W, bottom: H },
    })
    let boundaryPts = 0
    for (const cmd of gen.commands) {
      if (cmd === 'p0' || cmd === 'p1' || cmd[0] === 'd' || cmd[0] === 'h') continue
      const y = Number(cmd.split(' ')[1])
      if (y >= 52 && y <= 60) boundaryPts++
    }
    expect(boundaryPts).toBeGreaterThan(15)
  })

  it('scores a wide 1.5 mm marker accurately on a large 2000 mm wall against the LUT', () => {
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const s = 8
    const h = 2.0
    const a = 3.5
    const lutStats = periodicZigZagReflectance(h, a, s, marker, 0, false)
    const targetByte = Math.round(linearToSrgb(lutStats.reflectance) * 255)
    // Uniform image whose exact linear reflectance matches the periodic zig-zag cell.
    const img = makeImage(160, 160, () => targetByte)
    const source = createLinearSourceField(img, 2000, 2000)

    const cmds: string[] = ['p0']
    for (let y = s / 2; y < 2000; y += s) {
      cmds.push(`0 ${y.toFixed(1)}`, 'p1')
      let i = 0
      for (let x = 0; x <= 2000; x += h, i++) {
        cmds.push(`${x.toFixed(1)} ${(y + (i % 2 === 0 ? a : -a)).toFixed(1)}`)
      }
      cmds.push('p0')
    }
    const score = evaluatePrintScore(cmds, source, marker, {
      bounds: { left: 200, top: 200, right: 1800, bottom: 1800 },
      maxGridPx: 640,
    })
    // Far tone error against an exact LUT-matched image on a 2 m wall should be tiny (< 0.05).
    expect(score.toneFar).toBeLessThan(0.05)

    // Also verify dense dark marker pattern (s=6, h=2, a=4.2) on a 2 m wall.
    const sDense = 6
    const hDense = 2.0
    const aDense = 4.2
    const denseLut = periodicZigZagReflectance(hDense, aDense, sDense, marker, 0, false)
    const denseByte = Math.round(linearToSrgb(denseLut.reflectance) * 255)
    const denseImg = makeImage(160, 160, () => denseByte)
    const denseSrc = createLinearSourceField(denseImg, 2000, 2000)
    const denseCmds: string[] = ['p0']
    for (let y = sDense / 2; y < 2000; y += sDense) {
      denseCmds.push(`0 ${y.toFixed(1)}`, 'p1')
      let i = 0
      for (let x = 0; x <= 2000; x += hDense, i++) {
        denseCmds.push(`${x.toFixed(1)} ${(y + (i % 2 === 0 ? aDense : -aDense)).toFixed(1)}`)
      }
      denseCmds.push('p0')
    }
    const denseScore = evaluatePrintScore(denseCmds, denseSrc, marker, {
      bounds: { left: 200, top: 200, right: 1800, bottom: 1800 },
      maxGridPx: 640,
    })
    expect(denseScore.toneFar).toBeLessThan(0.05)
  })

  it('produces no dark halo along a transparent silhouette edge and ignores alpha >= 128 translucency', () => {
    // 100 x 100 mm uniform midtone image with transparent region starting at y = 49 mm
    // (20% into the 5 mm band of the scanline centered at y = 47.5 mm).
    const W = 100
    const H = 100
    const imgEdge = makeImage(
      200,
      200,
      () => 150,
      (_x, y) => ((y + 0.5) * (H / 200) >= 49 ? 0 : 255),
    )
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const gen = generateZigZagCommands(createLinearSourceField(imgEdge, W, H), marker, {
      widthMm: W,
      heightMm: H,
      homeX: 50,
      homeY: 0,
      lineSpacing: 5,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: false,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: W, bottom: H },
    })

    // Measure drawn length of interior scanline (y ~ 22.5) vs edge scanline (y ~ 47.5).
    const parsed = parseCommandStrokes(gen.commands)
    let interiorLen = 0
    let edgeLen = 0
    for (let s = 0; s < parsed.segmentCount; s++) {
      const ym = 0.5 * (parsed.y0[s] + parsed.y1[s])
      const len = Math.hypot(parsed.x1[s] - parsed.x0[s], parsed.y1[s] - parsed.y0[s])
      if (ym >= 20 && ym <= 25) interiorLen += len
      if (ym >= 45 && ym <= 50) edgeLen += len
    }
    expect(interiorLen).toBeGreaterThan(50)
    expect(edgeLen).toBeGreaterThan(30)
    // Edge scanline must NOT crowd half-waves and inflate length 2-3x.
    expect(edgeLen).toBeLessThanOrEqual(interiorLen * 1.15)

    // Printed sRGB lightness of the opaque band next to the edge must not darken into a halo.
    const doseGrid = rasterizeDoseGrid(parsed, W, H, 2.0, marker)
    const logA = Math.log(1 - marker.singlePassOpacity)
    const meanBandSrgb = (y0Mm: number, y1Mm: number) => {
      const iy0 = Math.round(y0Mm * 2.0)
      const iy1 = Math.round(y1Mm * 2.0)
      let sum = 0
      let cnt = 0
      for (let iy = iy0; iy < iy1; iy++) {
        for (let ix = 20; ix < doseGrid.width - 20; ix++) {
          const d = doseGrid.dose[iy * doseGrid.width + ix]
          const r = marker.inkReflectance + (1 - marker.inkReflectance) * Math.exp(logA * d)
          sum += r
          cnt++
        }
      }
      return linearToSrgb(sum / Math.max(1, cnt))
    }
    const interiorSrgb = meanBandSrgb(20, 25)
    const edgeSrgb = meanBandSrgb(45, 49)
    expect(edgeSrgb).toBeGreaterThan(interiorSrgb - 0.12)

    // Slightly translucent PNG (alpha = 240 everywhere) must behave like an opaque image (no fine-step blowup).
    const opaqueImg = makeImage(100, 100, () => 140)
    const trans240 = makeImage(100, 100, () => 140, () => 240)
    const src240 = createLinearSourceField(trans240, 200, 200)
    expect(src240.hasTransparency).toBe(false)
    const baseOpts = {
      widthMm: 200,
      heightMm: 200,
      homeX: 100,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid' as const,
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: 200, bottom: 200 },
    }
    const genOpaque = generateZigZagCommands(createLinearSourceField(opaqueImg, 200, 200), marker, baseOpts)
    const gen240 = generateZigZagCommands(src240, marker, baseOpts)
    expect(gen240.commandBytes).toBeLessThanOrEqual(genOpaque.commandBytes * 1.15)
  })

  it('never draws angled strokes across a narrow 0.6 mm transparent seam', () => {
    const W = 120
    const H = 120
    // Vertical 0.6 mm transparent seam at x in [59.7, 60.3] mm across a dark uniform canvas.
    const img = makeImage(
      600,
      600,
      () => 50,
      (x) => {
        const xMm = (x + 0.5) * (W / 600)
        return xMm >= 59.7 && xMm <= 60.3 ? 0 : 255
      },
    )
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const seamSource = createLinearSourceField(img, W, H)
    const gen = generateZigZagCommands(seamSource, marker, {
      widthMm: W,
      heightMm: H,
      homeX: 60,
      homeY: 0,
      lineSpacing: 6,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 30,
      continuousPath: false,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: W, bottom: H },
    })
    const parsed = parseCommandStrokes(gen.commands)
    expect(parsed.segmentCount).toBeGreaterThan(20)
    for (let s = 0; s < parsed.segmentCount; s++) {
      const minX = Math.min(parsed.x0[s], parsed.x1[s])
      const maxX = Math.max(parsed.x0[s], parsed.x1[s])
      // No pen-down segment may span or terminate inside transparent seam pixels (even after 0.1 mm rounding).
      expect(minX < 59.7 && maxX > 60.3).toBe(false)
      expect(seamSource.alphaAt(parsed.x0[s], parsed.y0[s])).toBeGreaterThanOrEqual(128)
      expect(seamSource.alphaAt(parsed.x1[s], parsed.y1[s])).toBeGreaterThanOrEqual(128)
    }

    // Also verify a tiny 0.1 mm diagonal seam at small scale is never crossed by any rounded straight segment.
    const smallImg = makeImage(
      400,
      200,
      () => 50,
      (x, y) => {
        const xMm = (x + 0.5) * (20 / 400)
        const yMm = (y + 0.5) * (10 / 200)
        // Diagonal 0.1 mm seam along x + y = 15 (perp distance <= 0.05 mm)
        const perp = Math.abs(xMm + yMm - 15) / Math.SQRT2
        return perp <= 0.05 ? 0 : 255
      },
    )
    const smallSrc = createLinearSourceField(smallImg, 20, 10)
    const fine = resolvePenPhysics({ style: 'fine', tipWidthMm: 0.3, surface: 'paper' })
    const smallGen = generateZigZagCommands(smallSrc, fine, {
      widthMm: 20,
      heightMm: 10,
      homeX: 10,
      homeY: 0,
      lineSpacing: 2,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: 20, bottom: 10 },
    })
    const smallParsed = parseCommandStrokes(smallGen.commands)
    expect(smallParsed.segmentCount).toBeGreaterThan(5)
    for (let s = 0; s < smallParsed.segmentCount; s++) {
      const dx = smallParsed.x1[s] - smallParsed.x0[s]
      const dy = smallParsed.y1[s] - smallParsed.y0[s]
      const steps = Math.max(2, Math.ceil(Math.hypot(dx, dy) / 0.02))
      for (let k = 0; k <= steps; k++) {
        const t = k / steps
        const px = smallParsed.x0[s] + dx * t
        const py = smallParsed.y0[s] + dy * t
        expect(smallSrc.alphaAt(px, py)).toBeGreaterThanOrEqual(128)
        // Also verify horizontal/vertical segments running along exact pixel boundaries don't graze transparent neighbors.
        if (Math.abs(dy) < 1e-6 && py > 0.05) {
          expect(smallSrc.alphaAt(px, py - 1e-4)).toBeGreaterThanOrEqual(128)
        }
        if (Math.abs(dx) < 1e-6 && px > 0.05) {
          expect(smallSrc.alphaAt(px - 1e-4, py)).toBeGreaterThanOrEqual(128)
        }
      }
    }

    // Native-resolution seam preservation: a 0.6 mm seam in an 1800 mm drawing (beyond MAX_FIELD_DIM=1600)
    // must still be respected and never crossed.
    const bigW = 1800
    const bigH = 60
    const bigImg = makeImage(
      3600,
      120,
      () => 50,
      (x) => {
        const xMm = (x + 0.5) * (bigW / 3600)
        return xMm >= 899.7 && xMm <= 900.3 ? 0 : 255
      },
    )
    const bigGen = generateZigZagCommands(createLinearSourceField(bigImg, bigW, bigH), marker, {
      widthMm: bigW,
      heightMm: bigH,
      homeX: 900,
      homeY: 0,
      lineSpacing: 12,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 840, top: 0, right: 960, bottom: bigH },
    })
    const bigParsed = parseCommandStrokes(bigGen.commands)
    expect(bigParsed.segmentCount).toBeGreaterThan(10)
    for (let s = 0; s < bigParsed.segmentCount; s++) {
      const minX = Math.min(bigParsed.x0[s], bigParsed.x1[s])
      const maxX = Math.max(bigParsed.x0[s], bigParsed.x1[s])
      expect(minX < 899.7 && maxX > 900.3).toBe(false)
    }

    // Verify symmetric grid-edge neighbor check when float multiplication lands just below an integer
    // (164 px / 20 mm => y = 15 mm -> 122.99999999999999 bordering transparent row 123).
    const subIntImg = makeImage(164, 164, () => 50, (_x, y) => (y === 123 ? 0 : 255))
    const subIntSrc = createLinearSourceField(subIntImg, 20, 20)
    expect(segmentIsOpaqueDDA({ x: 2, y: 15 }, { x: 10, y: 15 }, subIntSrc)).toBe(false)

    // Verify DDA never overshoots past t = 1 on a diagonal segment terminating on a pixel corner
    // (symmetric forward and reverse when only cell (2, 0) beyond (1, 1) is transparent).
    const cornerImg = makeImage(4, 4, () => 50, (x, y) => (x === 2 && y === 0 ? 0 : 255))
    const cornerSrc = createLinearSourceField(cornerImg, 4, 4)
    expect(segmentIsOpaqueDDA({ x: 0.5, y: 1.5 }, { x: 1, y: 1 }, cornerSrc)).toBe(true)
    expect(segmentIsOpaqueDDA({ x: 1, y: 1 }, { x: 0.5, y: 1.5 }, cornerSrc)).toBe(true)
  })

  it('enforces exact post-translation Paper-mode byte budgets identically to applyPaperCanvasToCommands', () => {
    const layout = computePaperLayout({ widthMm: 330, heightMm: 430, marginMm: 15, topOffsetMm: 0 }, 2000, 1200)
    // Deliberately use artwork height smaller than paper canvas height to test header/clipping parity.
    const artW = layout.canvasWidth
    const artH = 220
    const img = makeImage(160, 120, (x, y) => Math.round(40 + ((x + y) / 280) * 180))
    const source = createLinearSourceField(img, artW, artH)
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const limitBytes = Math.round(24 * 1024 * 0.94)
    const gen = generateZigZagCommands(source, marker, {
      widthMm: artW,
      heightMm: artH,
      homeX: artW * 0.5,
      homeY: 0,
      lineSpacing: 4,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid',
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: true,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0.15,
      maxBytes: limitBytes,
      paperOffsetX: layout.canvasLeft,
      paperOffsetY: layout.canvasTop,
      paperCanvasWidth: layout.canvasWidth,
      paperCanvasHeight: layout.canvasHeight,
      bounds: { left: 0, top: 0, right: artW, bottom: artH },
    })
    expect(gen.exceedsByteLimit).toBe(false)
    expect(gen.commandBytes).toBeLessThanOrEqual(limitBytes)

    // Compare directly against the real Paper-mode upload serializer (exact 0-byte parity).
    const actualUpload = applyPaperCanvasToCommands(gen.commands.join('\n'), layout)
    expect(actualUpload.length).toBeLessThanOrEqual(24 * 1024)
    expect(actualUpload.length).toBe(gen.commandBytes)

    // Verify 0-byte parity on fractional Paper layouts where canvas dims sit just below 0.1 mm
    // (A4 + 12.7 mm margin -> 184.59999999999997 mm, and 120.05 x 100 mm with 15° scan).
    const fractionalCases = [
      {
        layout: computePaperLayout({ widthMm: 210, heightMm: 297, marginMm: 12.7, topOffsetMm: 0 }, 2000, 1200),
        angle: 0,
      },
      {
        layout: computePaperLayout({ widthMm: 120.05, heightMm: 100, marginMm: 10, topOffsetMm: 0.25 }, 2000, 1200),
        angle: 15,
      },
    ]
    for (const fc of fractionalCases) {
      const cw = fc.layout.canvasWidth
      const ch = fc.layout.canvasHeight
      const fSrc = createLinearSourceField(makeImage(100, 100, (x, y) => Math.round(60 + ((x + y) / 200) * 140)), cw, ch)
      const fGen = generateZigZagCommands(fSrc, marker, {
        widthMm: cw,
        heightMm: ch,
        homeX: cw * 0.5,
        homeY: 0,
        lineSpacing: 5,
        maxAmplitudeRatio: 0.75,
        minPitchScale: 1.0,
        modulation: 'hybrid',
        matchTones: true,
        angle: fc.angle,
        continuousPath: true,
        liftOnBackground: false,
        whiteLiftThreshold: 0.05,
        brightness: 0,
        contrast: 0,
        blackPoint: 0,
        whitePoint: 1,
        gamma: 1,
        detailBoost: 0,
        maxBytes: 2_000_000,
        paperOffsetX: fc.layout.canvasLeft,
        paperOffsetY: fc.layout.canvasTop,
        paperCanvasWidth: cw,
        paperCanvasHeight: ch,
        bounds: { left: 0, top: 0, right: cw, bottom: ch },
      })
      const fUpload = applyPaperCanvasToCommands(fGen.commands.join('\n'), fc.layout)
      expect(fUpload.length).toBe(fGen.commandBytes)
    }
  })

  it('never shrinks outputs that already fit maxBytes and retains zig-zags when byte-limited', () => {
    const img = makeImage(160, 120, (x) => Math.round((255 * x) / 159))
    const source = createLinearSourceField(img, 400, 300)
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const common = {
      widthMm: 400,
      heightMm: 300,
      homeX: 200,
      homeY: 350,
      lineSpacing: 5,
      maxAmplitudeRatio: 0.75,
      minPitchScale: 1.0,
      modulation: 'hybrid' as const,
      matchTones: true,
      angle: 0,
      continuousPath: true,
      liftOnBackground: true,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: 400, bottom: 300 },
    }
    const unlimited = generateZigZagCommands(source, marker, { ...common, maxBytes: 10_000_000 })
    const roomy = generateZigZagCommands(source, marker, { ...common, maxBytes: unlimited.commandBytes + 1024 })
    expect(roomy.commandBytes).toBe(unlimited.commandBytes)
    expect(roomy.byteLimited).toBe(false)

    // Tight budget (~50% of unlimited): must fit cleanly AND keep real zig-zags (not flat lines).
    const tightLimit = Math.round(unlimited.commandBytes * 0.5)
    const tight = generateZigZagCommands(source, marker, { ...common, maxBytes: tightLimit })
    expect(tight.commandBytes).toBeLessThanOrEqual(tightLimit)
    expect(tight.byteLimited).toBe(true)
    expect(tight.exceedsByteLimit).toBe(false)
    expect(tight.commands.length).toBeGreaterThan(200)
  })
})

describe('optimizeRasterZigZag & timing', () => {
  it('guards against non-finite coordinates in exact timing', () => {
    const sec = measureDrawingSecondsExact(['p0', 'NaN 10', 'p1', 'Infinity 20', '10 10', 'p0'], {
      topDistance: 1000,
      drawSpeed: 2000,
      pusherPen: true,
    })
    expect(Number.isFinite(sec)).toBe(true)
  })

  it('optimizes across pen styles within time and byte limits and verifies all presets', () => {
    const W = 160
    const H = 160
    // High-contrast circle + smooth shading on white background.
    const img = makeImage(W, H, (x, y) => {
      const r = Math.hypot(x - 80, y - 80) / 55
      if (r > 1) return 255
      return 30 + r * 170
    })

    const res = optimizeRasterZigZag({
      imageData: img,
      widthMm: 240,
      heightMm: 240,
      homeX: 120,
      homeY: 350,
      bounds: { left: 0, top: 0, right: 240, bottom: 240 },
      penSpec: { style: 'marker', tipWidthMm: 1.5, surface: 'paper' },
      penWidthMm: 1.5,
      machine: { topDistance: 1000, drawSpeed: 2000, pusherPen: true },
      timeLimitSec: 20 * 60,
      maxBytes: 2_000_000,
    })

    expect(res.withinTimeLimit).toBe(true)
    expect(res.withinByteLimit).toBe(true)
    expect(res.bestParams.lineSpacing).toBeGreaterThanOrEqual(1)
    expect(res.bestParams.lineSpacing).toBeLessThanOrEqual(20)
    expect(res.score.total).toBeLessThan(0.20)
    expect(res.seconds).toBeCloseTo(
      measureDrawingSecondsExact(res.generated.commands, { topDistance: 1000, drawSpeed: 2000, pusherPen: true }),
      1,
    )

    // Verify unmodified-source scoring: a terrible 20 mm solid-white-disabled render scores worse.
    const source = createLinearSourceField(img, 240, 240)
    const marker = resolvePenPhysics({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })
    const bad = generateZigZagCommands(source, marker, {
      widthMm: 240,
      heightMm: 240,
      homeX: 120,
      homeY: 350,
      lineSpacing: 20,
      maxAmplitudeRatio: 0.4,
      minPitchScale: 1.8,
      modulation: 'amplitude',
      matchTones: false,
      angle: 0,
      continuousPath: true,
      liftOnBackground: false,
      whiteLiftThreshold: 0.05,
      brightness: 0,
      contrast: 0,
      blackPoint: 0,
      whitePoint: 1,
      gamma: 1,
      detailBoost: 0,
      bounds: { left: 0, top: 0, right: 240, bottom: 240 },
    })
    const badScore = evaluatePrintScore(bad.commands, source, marker, {
      bounds: { left: 0, top: 0, right: 240, bottom: 240 },
      maxGridPx: 480,
    })
    expect(res.score.total).toBeLessThan(badScore.total)
  })

  it('strictly preserves every user-locked setting during optimization', () => {
    const img = makeImage(120, 120, (x, y) => Math.round(40 + ((x + y) / 240) * 190))
    const locked = {
      lineSpacing: 7.5,
      angle: -30,
      modulation: 'frequency' as const,
      gamma: 1.35,
      liftOnBackground: false,
      blackPoint: 10,
      whitePoint: 90,
      continuousPath: false,
    }
    const res = optimizeRasterZigZag({
      imageData: img,
      widthMm: 200,
      heightMm: 200,
      homeX: 100,
      homeY: 350,
      bounds: { left: 0, top: 0, right: 200, bottom: 200 },
      penSpec: { style: 'marker', tipWidthMm: 1.5, surface: 'paper' },
      penWidthMm: 1.5,
      machine: { topDistance: 1000, drawSpeed: 2000, pusherPen: true },
      timeLimitSec: 20 * 60,
      maxBytes: 2_000_000,
      lockedParams: locked,
    })

    for (const [key, val] of Object.entries(locked)) {
      expect(res.bestParams[key as keyof typeof locked]).toBe(val)
    }
    for (const alt of res.alternatives) {
      for (const [key, val] of Object.entries(locked)) {
        expect(alt.params[key as keyof typeof locked]).toBe(val)
      }
    }
  })

  it('supports unlimited time (timeLimitSec: null) while still enforcing byte budget', () => {
    const img = makeImage(120, 120, (x, y) => Math.round(30 + ((x + y) / 240) * 180))
    const res = optimizeRasterZigZag({
      imageData: img,
      widthMm: 220,
      heightMm: 220,
      homeX: 110,
      homeY: 350,
      bounds: { left: 0, top: 0, right: 220, bottom: 220 },
      penSpec: { style: 'fine', tipWidthMm: 0.5, surface: 'paper' },
      penWidthMm: 0.5,
      machine: { topDistance: 1000, drawSpeed: 2000, pusherPen: true },
      timeLimitSec: null,
      maxBytes: 2_000_000,
    })
    expect(res.withinTimeLimit).toBe(true)
    expect(res.withinByteLimit).toBe(true)
    expect(res.seconds).toBeGreaterThan(0)
    expect(res.score.total).toBeLessThan(0.25)
  })
})

describe('pngCodec', () => {
  it('round-trips RGBA PNG buffers losslessly', () => {
    const w = 17
    const h = 13
    const src = new Uint8ClampedArray(w * h * 4)
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = (i * 13) & 255
      src[i * 4 + 1] = (i * 29) & 255
      src[i * 4 + 2] = (i * 47) & 255
      src[i * 4 + 3] = i % 3 === 0 ? 128 : 255
    }
    const png = encodePngRgba(w, h, src)
    const dec = decodePngRgba(png)
    expect(dec.width).toBe(w)
    expect(dec.height).toBe(h)
    expect(Array.from(dec.data)).toEqual(Array.from(src))
  })
})
