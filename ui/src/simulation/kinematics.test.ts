import fs from 'fs'
import path from 'path'
import { describe, expect, it } from 'vitest'
import { beltLengths, DEFAULT_PULLEY_DIAMETER, makeGeometry } from './kinematics'
import {
  buildTimeline,
  doneSvgPath,
  drawingBounds,
  drawingSeconds,
  measureDrawing,
  plannedSvgPath,
  poseAt,
  remainingDrawingWork,
  retime,
} from './timeline'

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

  it('tracks remaining time and done path across commandIndex and returningHome', async () => {
    // Body commands: 0:p0, 1:100 100, 2:p1, 3:200 100, 4:200 200, 5:p0, (6: return home)
    const commands = ['d200', 'h200', 'p0', '100 100', 'p1', '200 100', '200 200', 'p0']
    const controller = new AbortController()
    const tl = await buildTimeline(
      { commands, topDistance: 1000, penMode: 'lift', speed: 650 },
      () => {},
      controller.signal,
    )

    const planned = plannedSvgPath(tl)
    expect(planned.d).toBe('M100.0 100.0L200.0 100.0L200.0 200.0')
    expect(planned.maxY).toBe(200)

    // Before the first pen-down move finishes, partial live progress extends from (100,100) to (150,100).
    const midFirst = doneSvgPath(tl, 3, { x: 150, y: 100, returningHome: false })
    expect(midFirst.d).toBe('M100.0 100.0L150.0 100.0')

    // After both pen-down moves finish, donePath equals plannedPath.
    const afterDraw = doneSvgPath(tl, 5, { x: 200, y: 200, returningHome: false })
    expect(afterDraw.d).toBe(planned.d)

    // Remaining time decreases monotonically from start -> mid-draw -> returningHome -> home.
    const tStart = drawingSeconds(remainingDrawingWork(tl, 0), 650)
    const tMid = drawingSeconds(remainingDrawingWork(tl, 3, { x: 150, y: 100 }), 650)
    const tHome = drawingSeconds(remainingDrawingWork(tl, 6, { x: 200, y: 200, returningHome: true }), 650)
    const tDone = drawingSeconds(
      remainingDrawingWork(tl, 6, { x: tl.geometry.width / 2, y: 350, returningHome: true }),
      650,
    )

    expect(tStart).toBeCloseTo(tl.total, 6)
    expect(tMid).toBeLessThan(tStart)
    expect(tMid).toBeGreaterThan(tHome)
    expect(tHome).toBeGreaterThan(0)
    expect(tDone).toBeCloseTo(0, 6)
  })

  it('computes tight pen-down bounding boxes via drawingBounds', () => {
    // Pen-up excursion to (5, 10) is excluded once pen-down strokes exist.
    const commands = [
      'd300.0',
      'h400.0',
      'p0',
      '5.0 10.0',
      '100.0 120.0',
      'p1',
      '250.5 180.0',
      '140.0 310.25',
      'p0',
      '500.0 5.0',
    ]
    expect(drawingBounds(commands)).toEqual({
      minX: 100,
      minY: 120,
      maxX: 250.5,
      maxY: 310.25,
    })

    // Falls back to all moves when no pen-down stroke occurs.
    expect(drawingBounds(['d10', 'h20', 'p0', '20 30', '40 50'])).toEqual({
      minX: 20,
      minY: 30,
      maxX: 40,
      maxY: 50,
    })

    // Empty command list returns null.
    expect(drawingBounds(['d0', 'h0', 'p0'])).toBeNull()
  })
})

