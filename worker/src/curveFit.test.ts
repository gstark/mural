import { describe, expect, it } from 'vitest'
import {
  cubicArcLength,
  evalCubic,
  fitStrokeToSegments,
  flattenCubicAdaptive,
  parseCurveCommand,
} from './curveFit'

describe('curveFit', () => {
  it('fits a smooth circular arc into a small number of cubic Beziers within tolerance', () => {
    // 180-degree arc of radius 40 mm sampled every 1 mm (~126 points).
    const R = 40
    const pts = []
    for (let i = 0; i <= 125; i++) {
      const a = (i / 125) * Math.PI
      pts.push({ x: 50 + R * Math.cos(a), y: 50 + R * Math.sin(a) })
    }
    const segs = fitStrokeToSegments(pts, 0.12)
    expect(segs.length).toBeLessThanOrEqual(4)
    expect(segs.every((s) => s.kind === 'cubic')).toBe(true)

    // Every sample along the fitted cubics should stay within 0.15 mm of radius R.
    let cur = pts[0]
    let totalArc = 0
    for (const seg of segs) {
      if (seg.kind === 'cubic') {
        totalArc += cubicArcLength(cur, seg.c1, seg.c2, seg.end)
        for (let k = 0; k <= 20; k++) {
          const p = evalCubic(cur, seg.c1, seg.c2, seg.end, k / 20)
          expect(Math.abs(Math.hypot(p.x - 50, p.y - 50) - R)).toBeLessThan(0.15)
        }
      }
      cur = seg.end
    }
    expect(totalArc).toBeCloseTo(Math.PI * R, 0)
  })

  it('keeps straight lines as compact line moves instead of cubics', () => {
    const pts = []
    for (let i = 0; i <= 30; i++) {
      pts.push({ x: 10 + i * 2, y: 20 + i * 1.5 })
    }
    const segs = fitStrokeToSegments(pts, 0.15)
    expect(segs).toHaveLength(1)
    expect(segs[0].kind).toBe('line')
    expect(segs[0].end.x).toBeCloseTo(70, 6)
    expect(segs[0].end.y).toBeCloseTo(65, 6)
  })

  it('splits cleanly at sharp corners without rounding them over', () => {
    const pts = []
    for (let i = 0; i <= 15; i++) pts.push({ x: i * 2, y: 0 })
    for (let i = 1; i <= 15; i++) pts.push({ x: 30, y: i * 2 })
    const segs = fitStrokeToSegments(pts, 0.15, { cornerDeg: 35 })
    expect(segs).toHaveLength(2)
    expect(segs[0].end).toEqual({ x: 30, y: 0 })
    expect(segs[1].end).toEqual({ x: 30, y: 30 })
  })

  it('parses and adaptively flattens valid c commands', () => {
    const parsed = parseCurveCommand('c 10.5 20 30.2 40.8 50 60.1')
    expect(parsed).toEqual({
      c1: { x: 10.5, y: 20 },
      c2: { x: 30.2, y: 40.8 },
      end: { x: 50, y: 60.1 },
    })
    expect(parseCurveCommand('c 1 2 3 4 5')).toBeNull()
    expect(parseCurveCommand('10 20')).toBeNull()

    const flat = flattenCubicAdaptive({ x: 0, y: 0 }, { x: 0, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 0 }, 0.1)
    expect(flat.length).toBeGreaterThan(4)
    expect(flat[flat.length - 1]).toEqual({ x: 20, y: 0 })
  })
})
