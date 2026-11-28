import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { beltLengths, DEFAULT_PULLEY_DIAMETER, makeGeometry } from './kinematics'
import { buildTimeline, drawingSeconds, measureDrawing, poseAt, retime } from './timeline'

const VECTORS_PATH = path.resolve(__dirname, '../../../test/kinematics_vectors.csv')

describe('kinematics matches firmware golden table', () => {
  it('reproduces every row in test/kinematics_vectors.csv', () => {
    const raw = fs.readFileSync(VECTORS_PATH, 'utf8')
    const lines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('#'))

    expect(lines.length).toBeGreaterThan(0)

    let g = makeGeometry(1000, DEFAULT_PULLEY_DIAMETER, 35)
    let gamma = 0

    for (const [idx, line] of lines.entries()) {
      const [
        topDistance,
        pulleyDiameter,
        midPulleyToWall,
        resetGamma,
        x,
        y,
        expectedLeft,
        expectedRight,
        expectedGamma,
      ] = line.split(',').map(Number)

      if (resetGamma) {
        g = makeGeometry(topDistance, pulleyDiameter, midPulleyToWall)
        gamma = 0
      }

      const sol = beltLengths(g, x, y, gamma)
      gamma = sol.gamma

      expect(sol.left, `row ${idx + 1} (${x}, ${y}) left`).toBe(expectedLeft)
      expect(sol.right, `row ${idx + 1} (${x}, ${y}) right`).toBe(expectedRight)
      expect(sol.gamma, `row ${idx + 1} (${x}, ${y}) gamma`).toBeCloseTo(expectedGamma, 5)
    }
  })

  it('is symmetric along the centerline and mirrored across x', () => {
    const g = makeGeometry(1200, DEFAULT_PULLEY_DIAMETER, 29.5)
    const center = beltLengths(g, g.width / 2, 350, 0)
    expect(center.left).toBe(center.right)
    expect(center.gamma).toBeCloseTo(0, 6)

    const left = beltLengths(g, 120, 250, 0)
    const right = beltLengths(g, g.width - 120, 250, 0)
    expect(left.left).toBe(right.right)
    expect(left.right).toBe(right.left)
    expect(left.gamma).toBeCloseTo(-right.gamma, 6)
  })
})

describe('timeline and measureDrawing consistency', () => {
  it('computes identical total duration from buildTimeline and measureDrawing', async () => {
    const commands = ['d200', 'h200', 'p0', '100 100', 'p1', '200 100', '200 200', 'p0']
    const controller = new AbortController()
    const input = { commands, topDistance: 1000, penMode: 'lift' as const }

    const work = await measureDrawing(input, controller.signal)
    const tl = await buildTimeline({ ...input, speed: 650 }, () => {}, controller.signal)

    expect(tl.total).toBeCloseTo(drawingSeconds(work, 650), 6)

    retime(tl, 1300)
    expect(tl.total).toBeCloseTo(drawingSeconds(work, 1300), 6)

    const startPose = poseAt(tl, 0)
    expect(startPose.x).toBeCloseTo(tl.geometry.width / 2, 6)
    expect(startPose.y).toBeCloseTo(350, 6)

    const endPose = poseAt(tl, tl.total)
    expect(endPose.x).toBeCloseTo(tl.geometry.width / 2, 6)
    expect(endPose.y).toBeCloseTo(350, 6)
    expect(endPose.progress).toBe(100)
  })
})
