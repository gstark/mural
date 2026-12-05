import { describe, expect, it } from 'vitest'
import { buildTimeline } from './timeline'
import { junctionSpeed, limitsAt, netFraction, rampSeconds } from './motionProfile'

/** Seconds for each line of a pen-up zig-zag of 100 mm, as in the tests on the bot (zz/dry.py). */
async function zigZagLineMs(x0: number, yc: number, speed: number, lineMm = 4.4, turnDeg = 154): Promise<number> {
  const a = ((turnDeg / 2) * Math.PI) / 180
  const dx = lineMm * Math.cos(a)
  const dy = lineMm * Math.sin(a)
  const n = Math.floor(100 / dx)
  const commands = ['d1', 'h658.26', 'p0', `${x0.toFixed(2)} ${(yc - dy / 2).toFixed(2)}`]
  for (let i = 0; i < n; i++) commands.push(`${(x0 + (i + 1) * dx).toFixed(2)} ${(i % 2 === 0 ? yc + dy / 2 : yc - dy / 2).toFixed(2)}`)
  const tl = await buildTimeline({ commands, topDistance: 1219, speed, pusherPen: true }, () => {}, new AbortController().signal)
  // Events: p0, the move to the start, n lines, the move home. Skip the first and the last 5 lines.
  const first = 2 + 5
  const last = 2 + n - 5
  return ((tl.start[last] - tl.start[first]) / (last - first)) * 1000
}

describe('the planner of the firmware', () => {
  it('gives the tested zig-zag a net fraction of 0.22 and a straight path 1', () => {
    expect(netFraction(0.99, -4.29, 0.99, 4.29, 0.99, -4.29)).toBeCloseTo(0.225, 2)
    expect(netFraction(10, 0, 10, 0, 10, 0)).toBe(1)
    expect(netFraction(0, 0, 0, 30, 0, 0)).toBe(1)
  })

  it('keeps the drawing limits on a straight path and raises them for a zig-zag at a light load', () => {
    expect(limitsAt(0.6, 2000, 1)).toEqual({ maxSpeed: 1500, startSpeed: 400, acceleration: 16000 })
    expect(limitsAt(0.6, 2000, 0.225)).toEqual({ maxSpeed: 2000, startSpeed: 1000, acceleration: 50000 })
    expect(limitsAt(0.8, 2000, 0.225)).toEqual({ maxSpeed: 1500, startSpeed: 700, acceleration: 32000 })
  })

  it('takes a corner at the start speed and a straight join at full speed', () => {
    expect(junctionSpeed(1500, 1, 0, 1, 0, 400)).toBe(1500)
    expect(junctionSpeed(1500, 1, 0, 0, 1, 400)).toBe(400)
  })

  it('integrates the ramp', () => {
    const limits = { maxSpeed: 1500, startSpeed: 400, acceleration: 16000 }
    // 1500 steps at a constant 1500 steps/s is 1 s. The two ramps add the time they lose.
    const upSteps = (1500 * 1500 - 400 * 400) / (2 * 16000)
    const upSec = (1500 - 400) / 16000
    expect(rampSeconds(1500 + 2 * upSteps, 400, 400, limits)).toBeCloseTo(1 + 2 * upSec, 9)
    // A short line never reaches the top speed.
    expect(rampSeconds(100, 400, 400, limits)).toBeCloseTo((2 * (Math.sqrt(400 * 400 + 2 * 16000 * 50) - 400)) / 16000, 9)
  })
})

describe('line times against the bot (MKS DLC32, 2026-12-03, pen up, 4.4 mm lines, 154 degree turns)', () => {
  it.each([
    ['bottom center', 320, 512, 120.9],
    ['upper left', 70, 305, 147.3],
    ['upper right', 560, 445, 154.2],
  ])('%s at 2000 steps/s', async (_name, x0, yc, measuredMs) => {
    const ms = await zigZagLineMs(x0, yc, 2000)
    expect(Math.abs(ms - measuredMs) / measuredMs).toBeLessThan(0.04)
  })
})
