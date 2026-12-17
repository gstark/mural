import { describe, expect, it } from 'vitest'
import { HOME_Y } from './kinematics'
import { VirtualBot, type VirtualDrawingEvent } from './virtualBot'

function stepUntilIdle(bot: VirtualBot, maxSteps = 1200, dt = 0.05) {
  for (let i = 0; i < maxSteps; i++) {
    bot.step(dt)
    const snap = bot.getSnapshot()
    if (!snap.moving && !snap.drawing && !snap.tracing) return
  }
  throw new Error('VirtualBot did not finish within maxSteps')
}

describe('VirtualBot', () => {
  it('starts homed at the center of the safe zone and re-homes when pin distance changes', () => {
    const bot = new VirtualBot(1500)
    const initial = bot.getSnapshot()
    expect(initial.homed).toBe(true)
    expect(initial.topDistance).toBe(1500)
    expect(initial.geometry.width).toBeCloseTo(900, 1)
    expect(initial.x).toBeCloseTo(450, 1)
    expect(initial.y).toBe(HOME_Y)
    expect(initial.penDown).toBe(false)

    bot.setGeometry(2000)
    const resized = bot.getSnapshot()
    expect(resized.homed).toBe(true)
    expect(resized.topDistance).toBe(2000)
    expect(resized.x).toBeCloseTo(600, 1)
    expect(resized.y).toBe(HOME_Y)
  })

  it('moves smoothly to target coordinates, rejects out-of-range coordinates, and updates pen state', () => {
    const bot = new VirtualBot(1500)
    expect(() => bot.moveToPoint(-5, 100)).toThrow()
    expect(() => bot.moveToPoint(950, 100)).toThrow()

    const est = bot.moveToPoint(100, 200)
    expect(est).toBeGreaterThan(0)
    expect(bot.getSnapshot().moving).toBe(true)

    // Mid-move: between home (450, 350) and (100, 200)
    bot.step(0.2)
    const mid = bot.getSnapshot()
    expect(mid.x).toBeLessThan(450)
    expect(mid.x).toBeGreaterThan(100)

    stepUntilIdle(bot)
    const arrived = bot.getSnapshot()
    expect(arrived.x).toBeCloseTo(100, 1)
    expect(arrived.y).toBeCloseTo(200, 1)
    expect(arrived.moving).toBe(false)
    expect(Math.abs(arrived.gamma)).toBeGreaterThan(0.01)

    bot.setPenPosition('down')
    expect(bot.getSnapshot().penDown).toBe(true)
    bot.setPenPosition('insert')
    expect(bot.getSnapshot().penPosition).toBe('insert')
    expect(bot.getSnapshot().penDown).toBe(false)
    bot.setPenPosition('up')
    expect(bot.getSnapshot().penPosition).toBe('up')
  })

  it('traces a frame pen-up and supports stopTrace returning home', () => {
    const bot = new VirtualBot(1500)
    bot.setSpeedMultiplier(10)
    bot.startTraceFrame({ minX: 100, minY: 50, maxX: 500, maxY: 400 })
    expect(bot.getSnapshot().tracing).toBe(true)

    bot.step(0.5)
    bot.stopTrace()
    expect(bot.getSnapshot().returningHome).toBe(true)

    stepUntilIdle(bot)
    const done = bot.getSnapshot()
    expect(done.tracing).toBe(false)
    expect(done.x).toBeCloseTo(450, 1)
    expect(done.y).toBeCloseTo(HOME_Y, 1)
    expect(done.inkStrokes).toHaveLength(0)
  })

  it('draws 12 registration mark strokes on the virtual wall and returns home', () => {
    const bot = new VirtualBot(1500)
    bot.setSpeedMultiplier(20)
    bot.startRegistrationMarks({ minX: 200, minY: 50, maxX: 700, maxY: 600 }, 25)
    expect(bot.getSnapshot().tracing).toBe(true)

    stepUntilIdle(bot)
    const done = bot.getSnapshot()
    expect(done.tracing).toBe(false)
    expect(done.penDown).toBe(false)
    expect(done.x).toBeCloseTo(450, 1)
    expect(done.y).toBeCloseTo(HOME_Y, 1)
    expect(done.inkStrokes).toHaveLength(12)
  })

  it('runs a full command file with lines & cubic curves, emits DrawingStatus events, and supports pause/resume/stop', () => {
    const bot = new VirtualBot(1500)
    bot.setSpeedMultiplier(15)
    bot.setPenAppearance('#e11d48', 1.2)
    bot.loadCommands(
      [
        'd300',
        'h300',
        'p0',
        '100 100',
        'p1',
        '300 100',
        'c 350 120 350 180 300 200',
        'p0',
      ].join('\n'),
    )

    const events: VirtualDrawingEvent[] = []
    const unsub = bot.subscribeDrawingEvents((e) => events.push(e))

    const { id } = bot.startDrawing(800)
    expect(bot.getSnapshot().drawing).toBe(true)

    // Pause mid-drawing and verify stepping does not advance position
    bot.step(0.2)
    bot.pauseDrawing(id)
    const pausedSnap = bot.getSnapshot()
    expect(pausedSnap.paused).toBe(true)
    expect(pausedSnap.penDown).toBe(false)
    bot.step(1.0)
    expect(bot.getSnapshot().x).toBeCloseTo(pausedSnap.x, 4)

    // Resume and finish
    bot.resumeDrawing(id)
    expect(bot.getSnapshot().paused).toBe(false)
    stepUntilIdle(bot)
    unsub()

    const endSnap = bot.getSnapshot()
    expect(endSnap.drawing).toBe(false)
    expect(endSnap.x).toBeCloseTo(450, 1)
    expect(endSnap.y).toBeCloseTo(HOME_Y, 1)
    expect(endSnap.lastDrawing).toEqual({ id, stopped: false, atHome: true })
    expect(endSnap.inkStrokes.length).toBeGreaterThanOrEqual(1)
    expect(endSnap.inkStrokes[0].color).toBe('#e11d48')
    expect(events.some((e) => 'done' in e && !e.stopped && e.atHome)).toBe(true)

    // Also test stopDrawing mid-run
    const stopEvents: VirtualDrawingEvent[] = []
    const unsub2 = bot.subscribeDrawingEvents((e) => stopEvents.push(e))
    const { id: id2 } = bot.startDrawing(650)
    bot.step(0.15)
    bot.stopDrawing(id2)
    stepUntilIdle(bot)
    unsub2()
    expect(stopEvents.some((e) => 'done' in e && e.id === id2 && e.stopped && e.atHome)).toBe(true)
  })

  it('responds to belt jog motor commands via forward kinematics', () => {
    const bot = new VirtualBot(1500)
    const before = bot.getSnapshot()
    bot.handleMotorCommand('l-pulse-ext')
    const after = bot.getSnapshot()
    expect(after.leftSteps).toBeGreaterThan(before.leftSteps)
    expect(after.x).toBeGreaterThan(before.x)
  })
})
