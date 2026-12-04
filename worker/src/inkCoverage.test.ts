import { describe, expect, it } from 'vitest'
import { amplitudeCurve, lightnessOf, reflectanceOf, wavelengthCurve, zigZagCoverage } from './inkCoverage'

describe('zigZagCoverage', () => {
  it('gives a straight line its width over the spacing', () => {
    expect(zigZagCoverage(1, 0, 1, 5)).toBeCloseTo(0.2, 2)
    expect(zigZagCoverage(1, 0, 1.5, 6)).toBeCloseTo(0.25, 2)
  })

  it('rises with the height of the zig-zag, with white triangles between the peaks', () => {
    const heights = [0, 0.5, 1, 1.5, 2, 2.5, 3]
    const cover = heights.map((a) => zigZagCoverage(1, a, 1, 5))
    for (let i = 1; i < cover.length; i++) expect(cover[i]).toBeGreaterThanOrEqual(cover[i - 1])
    // The band of a 2 mm zig-zag is 5 mm high and fills the spacing, but the peaks are 2 mm apart
    // and the 1 mm pen leaves a white triangle between two of them.
    expect(cover[4]).toBeGreaterThan(0.6)
    expect(cover[4]).toBeLessThan(0.8)
    // A 3 mm zig-zag reaches into the next lines.
    expect(cover[6]).toBeGreaterThan(0.9)
  })

  it('falls when the zig-zags of a fixed height are further apart', () => {
    const cover = [2, 4, 8, 16, 30].map((w) => zigZagCoverage(w / 2, 2, 1, 6))
    for (let i = 1; i < cover.length; i++) expect(cover[i]).toBeLessThan(cover[i - 1])
  })
})

describe('tone curves', () => {
  it('converts between lightness and reflectance', () => {
    expect(lightnessOf(reflectanceOf(0.5))).toBeCloseTo(0.5, 6)
    expect(reflectanceOf(0.5)).toBeCloseTo(0.214, 3)
  })

  it('prints equal steps of lightness for equal steps of darkness', () => {
    const pen = 1, spacing = 5, amplitude = 2
    const curve = amplitudeCurve(amplitude, pen, spacing)
    expect(curve(0)).toBeCloseTo(0, 6)
    expect(curve(1)).toBeCloseTo(amplitude, 6)
    const printed = (d: number) => lightnessOf(1 - zigZagCoverage(1, curve(d), pen, spacing))
    const white = printed(0), black = printed(1)
    for (const d of [0.25, 0.5, 0.75]) expect(printed(d)).toBeCloseTo(white - d * (white - black), 1)
  })

  it('draws a straight line for the lightest tones of the frequency curve', () => {
    const curve = wavelengthCurve(2, 1, 6, 2, 30)
    expect(curve(0)).toBe(Infinity)
    expect(curve(1)).toBeCloseTo(2, 6)
    expect(curve(0.5)).toBeGreaterThan(2)
    expect(curve(0.5)).toBeLessThan(30)
    expect(curve(0.7)).toBeLessThan(curve(0.4))
  })
})
