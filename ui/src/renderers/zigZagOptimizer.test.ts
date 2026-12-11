import { describe, expect, it } from 'vitest'
import { buildLockedZigZagParams } from '../components/ZigZagOptimize'
import { amplitudeFor, autoLevels, searchZigZag, type Candidate } from './zigZagOptimizer'

/** A drawing of `k / spacing` lines. A line takes longer with a taller zig-zag, so the time at a
 *  fixed ratio of amplitude to spacing is almost the same for each spacing, as on the bot. The tone
 *  error is lowest at `bestSpacing` and at an amplitude of `bestRatio` times the spacing. */
function model(k: number, bestSpacing: number, bestRatio: number) {
  const calls: Candidate[] = []
  const evaluate = async (c: Candidate) => {
    calls.push(c)
    return {
      seconds: (k / c.lineSpacing) * 60 * (0.4 + 1.2 * c.amplitude),
      toneError: 0.05 + 0.01 * Math.abs(c.lineSpacing - bestSpacing) + 0.05 * Math.abs(c.amplitude / c.lineSpacing - bestRatio),
    }
  }
  return { calls, evaluate }
}

describe('searchZigZag', () => {
  it('takes the spacing and the amplitude with the lowest tone error when the time limit is no problem', async () => {
    const { calls, evaluate } = model(100, 4, 1)
    const r = await searchZigZag(evaluate, 10 * 3600, 5)
    expect(r.withinLimit).toBe(true)
    expect(r.best).toMatchObject({ lineSpacing: 4, amplitude: 4 })
    expect(r.limited).toBe(false)
    expect(calls.length).toBeLessThan(14)
  })

  it('takes lower zig-zags when the time limit is tight', async () => {
    // Within 41 minutes: at most 1 mm at a spacing of 4 or 5 mm, 0.5 mm at 3 mm, 1.5 mm at 6 mm.
    const { calls, evaluate } = model(100, 4, 0.75)
    const r = await searchZigZag(evaluate, 41 * 60, 5)
    expect(r.withinLimit).toBe(true)
    expect(r.best).toMatchObject({ lineSpacing: 4, amplitude: 1 })
    const underLimit = r.evaluations.filter((e) => e.seconds <= 41 * 60)
    expect(r.best.toneError).toBe(Math.min(...underLimit.map((e) => e.toneError)))
    // The taller zig-zag at this spacing is nearer to the image, but too slow.
    expect(r.limited).toBe(true)
    expect(calls.length).toBeLessThan(25)
  })

  it('goes to a coarser spacing when flat lines are too slow', async () => {
    // Within 60 minutes: only 0.5 mm zig-zags at a spacing of 20 mm.
    const { evaluate } = model(1000, 4, 0.75)
    const r = await searchZigZag(evaluate, 60 * 60, 5)
    expect(r.withinLimit).toBe(true)
    expect(r.best).toMatchObject({ lineSpacing: 20, amplitude: 0.5 })
  })

  it('returns the fastest candidate when none is within the limit', async () => {
    const { evaluate } = model(3000, 4, 0.75)
    const r = await searchZigZag(evaluate, 10 * 60, 5)
    expect(r.withinLimit).toBe(false)
    expect(r.best).toMatchObject({ lineSpacing: 20, amplitude: 0.5 })
  })

  it('does not evaluate a candidate twice', async () => {
    const { calls, evaluate } = model(100, 4, 0.75)
    await searchZigZag(evaluate, 41 * 60, 5)
    const keys = calls.map((c) => `${c.lineSpacing}/${c.amplitude}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('amplitudeFor', () => {
  it('stays on the steps and in the range of the slider', () => {
    expect(amplitudeFor(5, 0.75)).toBe(4)
    expect(amplitudeFor(2, 0.1)).toBe(0.5)
    expect(amplitudeFor(20, 1)).toBe(10)
  })
})

describe('autoLevels', () => {
  function image(lumas: number[], alpha = 255): ImageData {
    const data = new Uint8ClampedArray(lumas.length * 4)
    lumas.forEach((l, i) => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = l; data[i * 4 + 3] = alpha })
    return { data, width: lumas.length, height: 1, colorSpace: 'srgb' } as ImageData
  }

  it('keeps the full range for an image with black and white', () => {
    expect(autoLevels(image([0, 0, 128, 255, 255]))).toEqual({ blackPoint: 0, whitePoint: 100 })
  })

  it('narrows the range of a flat image, on steps of 5', () => {
    // Lightness from 40 % to 62 %.
    const lumas = Array.from({ length: 1000 }, (_, i) => Math.round(102 + (56 * i) / 999))
    expect(autoLevels(image(lumas))).toEqual({ blackPoint: 40, whitePoint: 65 })
  })

  it('ignores transparent pixels', () => {
    expect(autoLevels(image([10, 20, 30], 0))).toEqual({ blackPoint: 0, whitePoint: 100 })
  })
})

describe('buildLockedZigZagParams', () => {
  it('extracts only locked parameters with properly normalized types', () => {
    const params = {
      modulation: 'frequency',
      lineSpacing: 6.5,
      maxAmplitudeRatio: 0.8,
      angle: 30,
      gamma: 1.25,
      liftOnBackground: false,
      continuousPath: true,
      matchTones: true,
      brightness: 10,
    }
    expect(buildLockedZigZagParams(params, new Set())).toEqual({})
    expect(
      buildLockedZigZagParams(params, new Set(['lineSpacing', 'angle', 'modulation', 'liftOnBackground', 'unknown'])),
    ).toEqual({
      lineSpacing: 6.5,
      angle: 30,
      modulation: 'frequency',
      liftOnBackground: false,
    })
  })
})
