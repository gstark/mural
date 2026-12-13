// Turns the command file into a timeline, the way src/runner.cpp runs it:
//  - "p1" lowers the pen and "p0" lifts it. The servo turns at 90 degrees/s and then waits 200 ms.
//  - "x y" moves there in increments of 1 mm (tasks/interpolatingmovementtask.cpp). In each
//    increment the belt with the larger change leads, and the other belt runs slower so that both
//    arrive together (Movement::beginLinearTravel). The speed of the leading belt follows the ramp
//    of the line: it starts and ends slower, and its limits depend on the belt load and on the
//    turns of the path (motionProfile.ts).
//  - At the end, Mural moves back to its home position.

import { beltLengths, HOME_Y, makeGeometry, maxBeltLoad, stepsPerMm, stepsToMm, type Geometry } from './kinematics'
import { loadSpeedLimit, makePlanner, planLine, planPen } from './motionProfile'
import {
  cubicArcLength,
  cubicEndTangent,
  cubicStartTangent,
  evalCubic,
  parseCurveCommand,
  sampleCubicProfile,
} from './cubicCurve'

const SERVO_DEG_PER_SEC = 90
const SERVO_SETTLE_SEC = 0.2
const GEAR_UP_ANGLE = 90
const GEAR_DEFAULT_TRAVEL_DEGREES = 60

// Pusher pen timing (src/pen.h, src/pen.cpp):
// travel = 5°, insert = 73°, draw = 175°, landing = 20° around insert at 60°/s, fast = 500°/s, settle = 150 ms.
const PUSHER_UP_SEC = (175 - 5) / 500 + 0.15
const PUSHER_DOWN_SEC = (63 - 5) / 500 + 20 / 60 + (175 - 83) / 500 + 0.15

export const MOVE = 0
export const PEN = 1
export const CURVE = 2

export interface Timeline {
  geometry: Geometry
  /** Height of the drawing [mm]. */
  height: number
  count: number
  kind: Uint8Array
  /** Move/Curve: start and end point in image coordinates. Pen: x0, y0 is where it stands. */
  x0: Float64Array
  y0: Float64Array
  x1: Float64Array
  y1: Float64Array
  /** Curve: cubic Bezier control points in image coordinates (unused for MOVE/PEN). */
  cx1: Float64Array
  cy1: Float64Array
  cx2: Float64Array
  cy2: Float64Array
  /** Move: tilt at the start and at the end [rad]. */
  g0: Float64Array
  g1: Float64Array
  /** Move: belt lengths at the end [mm]. */
  left: Float64Array
  right: Float64Array
  /** What each event costs. */
  work: DrawingWork
  /** Pen down during a move. Pen: 1 when the event lowers the pen. */
  down: Uint8Array
  /** The progress that Mural reports at the end of the event, in percent. */
  progress: Uint8Array
  /** Start time of each event and the total, for the speed of `times`. */
  start: Float64Array
  total: number
  speed: number
}

function penSeconds(degrees: number): number {
  return degrees === 0 ? 0 : degrees / SERVO_DEG_PER_SEC + SERVO_SETTLE_SEC
}

export interface TimelineInput {
  commands: string[]
  topDistance: number
  pulleyDiameter?: number
  /** Steps/s, as on the Draw step. */
  speed: number
  /** Fixed pen with servo pusher lifting the bot (MKS DLC32). */
  pusherPen?: boolean
  /** Gear and rack: the pen-down servo angle. */
  penDownAngle?: number
}

interface PenTiming {
  upSec: number
  downSec: number
}

function penTimingOf(input: Pick<TimelineInput, 'pusherPen' | 'penDownAngle'>): PenTiming {
  if (input.pusherPen) {
    return { upSec: PUSHER_UP_SEC, downSec: PUSHER_DOWN_SEC }
  }
  const travel =
    input.penDownAngle !== undefined && input.penDownAngle >= 0
      ? Math.abs(GEAR_UP_ANGLE - input.penDownAngle)
      : GEAR_DEFAULT_TRAVEL_DEGREES
  const sec = penSeconds(travel)
  return { upSec: sec, downSec: sec }
}

/** Mural at its home position. `move` and `pen` take it through one command each, the way the
 *  firmware does, and return what the command costs. */
function makeWalker(g: Geometry, penTiming: PenTiming) {
  const home = { x: g.width / 2, y: HOME_Y }
  const start = beltLengths(g, home.x, home.y, 0)
  const w = {
    home,
    x: home.x,
    y: home.y,
    gamma: start.gamma,
    leftSteps: start.left,
    rightSteps: start.right,
    penDown: false,
    /** Moves to (tx, ty). Returns the motor steps of the longer belt change, summed over the
     *  increments, and the lowest load speed limit of the increments. */
    move(tx: number, ty: number): { steps: number; cap: number } {
      let steps = 0
      let cap = 1e9
      // The same increments as getNextIncrement() in the firmware.
      while (!(w.x === tx && w.y === ty)) {
        const d = Math.hypot(tx - w.x, ty - w.y)
        if (d <= 1) {
          w.x = tx
          w.y = ty
        } else {
          w.x += (1 / d) * (tx - w.x)
          w.y += (1 / d) * (ty - w.y)
        }
        const s = beltLengths(g, w.x, w.y, w.gamma)
        w.gamma = s.gamma
        const dLeft = Math.abs(w.leftSteps - s.left)
        const dRight = Math.abs(w.rightSteps - s.right)
        const lead = Math.max(dLeft, dRight)
        steps += lead
        // A motor that pulls in a loaded belt has a speed limit (Movement::startTravel). The limit
        // of the follower counts in the speed of the leader.
        if (lead > 0) {
          const leftLimit = s.left < w.leftSteps ? loadSpeedLimit(s.leftLoad) * (lead / Math.max(dLeft, 1e-9)) : 1e9
          const rightLimit = s.right < w.rightSteps ? loadSpeedLimit(s.rightLoad) * (lead / Math.max(dRight, 1e-9)) : 1e9
          cap = Math.min(cap, leftLimit, rightLimit)
        }
        w.leftSteps = s.left
        w.rightSteps = s.right
      }
      return { steps, cap }
    },
    /** Follows a cubic Bezier from (w.x, w.y) to (x3, y3) with control points (x1, y1), (x2, y2). */
    curve(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): { steps: number; cap: number; arcLength: number } {
      const p0 = { x: w.x, y: w.y }
      const c1 = { x: x1, y: y1 }
      const c2 = { x: x2, y: y2 }
      const p3 = { x: x3, y: y3 }
      const arcLength = cubicArcLength(p0, c1, c2, p3)
      const samples = Math.max(1, Math.ceil(arcLength))
      let steps = 0
      let cap = 1e9
      for (let k = 1; k <= samples; k++) {
        const t = k / samples
        const pt = evalCubic(p0, c1, c2, p3, t)
        w.x = pt.x
        w.y = pt.y
        const s = beltLengths(g, w.x, w.y, w.gamma)
        w.gamma = s.gamma
        const dLeft = Math.abs(w.leftSteps - s.left)
        const dRight = Math.abs(w.rightSteps - s.right)
        const lead = Math.max(dLeft, dRight)
        steps += lead
        if (lead > 0) {
          const leftLimit = s.left < w.leftSteps ? loadSpeedLimit(s.leftLoad) * (lead / Math.max(dLeft, 1e-9)) : 1e9
          const rightLimit = s.right < w.rightSteps ? loadSpeedLimit(s.rightLoad) * (lead / Math.max(dRight, 1e-9)) : 1e9
          cap = Math.min(cap, leftLimit, rightLimit)
        }
        w.leftSteps = s.left
        w.rightSteps = s.right
      }
      return { steps, cap, arcLength }
    },
    /** Lifts or lowers the pen. Returns the seconds for the servo. */
    pen(lower: boolean): number {
      const seconds = lower === w.penDown ? 0 : lower ? penTiming.downSec : penTiming.upSec
      w.penDown = lower
      return seconds
    },
  }
  return w
}

/** What each command of a drawing costs, without the drawing speed. One event for each command,
 *  and one for the move back home. */
export interface DrawingWork {
  count: number
  kind: Uint8Array
  /** Move/Curve: outgoing direction vector [mm] (line vector or scaled end tangent). */
  dx: Float32Array
  dy: Float32Array
  /** Move/Curve: incoming direction vector [mm] (line vector or scaled start tangent). */
  inDx: Float32Array
  inDy: Float32Array
  /** Move/Curve: path length [mm] (chord for MOVE, arc length for CURVE). */
  length: Float32Array
  /** Move: motor steps of the longer belt change, summed over the increments. */
  steps: Float32Array
  /** Move: the larger belt load at its end, as a fraction of the weight of the bot. */
  load: Float32Array
  /** Move: the lowest load/curvature speed limit of its increments [steps/s]. */
  cap: Float32Array
  /** Pen: seconds for the servo. */
  penSec: Float32Array
  /** The larger belt load at home, where a drawing starts. */
  homeLoad: number
  /** Motor steps for each mm of belt. */
  stepsPerMm: number
  /** Pre-sampled 16-span curvature profiles for CURVE events, keyed by event index. */
  curves: Map<number, { arcS: Float32Array; kappa: Float32Array }>
}

function makeWork(capacity: number, g: Geometry, w: ReturnType<typeof makeWalker>): DrawingWork {
  return {
    count: 0,
    kind: new Uint8Array(capacity),
    dx: new Float32Array(capacity),
    dy: new Float32Array(capacity),
    inDx: new Float32Array(capacity),
    inDy: new Float32Array(capacity),
    length: new Float32Array(capacity),
    steps: new Float32Array(capacity),
    load: new Float32Array(capacity),
    cap: new Float32Array(capacity),
    penSec: new Float32Array(capacity),
    homeLoad: maxBeltLoad(g, w.home.x, w.home.y, w.gamma),
    stepsPerMm: stepsPerMm(g),
    curves: new Map(),
  }
}

/** Takes the walker through one move and adds it to the work. */
function addWorkMove(work: DrawingWork, g: Geometry, w: ReturnType<typeof makeWalker>, tx: number, ty: number) {
  const i = work.count++
  work.kind[i] = MOVE
  const dx = tx - w.x
  const dy = ty - w.y
  work.dx[i] = dx
  work.dy[i] = dy
  work.inDx[i] = dx
  work.inDy[i] = dy
  work.length[i] = Math.hypot(dx, dy)
  // The firmware reads the load of the target before the move, with the tilt of the start.
  work.load[i] = maxBeltLoad(g, tx, ty, w.gamma)
  const m = w.move(tx, ty)
  work.steps[i] = m.steps
  work.cap[i] = m.cap
}

function addWorkCurve(
  work: DrawingWork,
  g: Geometry,
  w: ReturnType<typeof makeWalker>,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): number {
  const p0 = { x: w.x, y: w.y }
  const c1 = { x: x1, y: y1 }
  const c2 = { x: x2, y: y2 }
  const p3 = { x: x3, y: y3 }
  const i = work.count++
  work.kind[i] = CURVE
  const mid = evalCubic(p0, c1, c2, p3, 0.5)
  work.load[i] = Math.max(maxBeltLoad(g, x3, y3, w.gamma), maxBeltLoad(g, mid.x, mid.y, w.gamma))
  const m = w.curve(x1, y1, x2, y2, x3, y3)
  const st = cubicStartTangent(p0, c1, c2, p3)
  const et = cubicEndTangent(p0, c1, c2, p3)
  const stL = Math.hypot(st.x, st.y)
  const etL = Math.hypot(et.x, et.y)
  work.inDx[i] = stL > 1e-9 ? (st.x / stL) * m.arcLength : x3 - p0.x
  work.inDy[i] = stL > 1e-9 ? (st.y / stL) * m.arcLength : y3 - p0.y
  work.dx[i] = etL > 1e-9 ? (et.x / etL) * m.arcLength : x3 - p0.x
  work.dy[i] = etL > 1e-9 ? (et.y / etL) * m.arcLength : y3 - p0.y
  work.length[i] = m.arcLength
  work.steps[i] = m.steps
  work.cap[i] = m.cap
  work.curves.set(i, sampleCubicProfile(p0, c1, c2, p3))
  return m.arcLength
}

function addWorkPen(work: DrawingWork, w: ReturnType<typeof makeWalker>, lower: boolean) {
  const i = work.count++
  work.kind[i] = PEN
  work.penSec[i] = w.pen(lower)
}

/** The seconds of each event at `speed` steps/s, planned as the firmware plans the lines. Returns
 *  the total. With `start`, it also sets the start time of each event, and the total at [count]. */
export function eventSeconds(work: DrawingWork, speed: number, start?: Float64Array): number {
  const p = makePlanner(work.homeLoad)
  const home = work.count - 1
  let time = 0
  for (let i = 0; i < work.count; i++) {
    if (start) start[i] = time
    if (work.kind[i] === PEN) {
      planPen(p)
      time += work.penSec[i]
      continue
    }
    const isCurve = work.kind[i] === CURVE
    const length = work.length[i]
    // The firmware looks one command ahead. The move back home is not a command.
    const n = i + 1
    const next =
      n < home && work.kind[n] !== PEN
        ? { dx: work.inDx[n], dy: work.inDy[n], load: work.load[n], isCurve: work.kind[n] === CURVE }
        : null
    const leadRatio = length > 0 ? work.steps[i] / (length * work.stepsPerMm) : 0
    const curveProfile = isCurve ? work.curves.get(i) : undefined
    time += planLine(p, speed, work.stepsPerMm, work.dx[i], work.dy[i], work.load[i], leadRatio, work.cap[i], next, {
      length,
      isCurve,
      arcS: curveProfile?.arcS,
      kappa: curveProfile?.kappa,
    })
  }
  if (start) start[work.count] = time
  return time
}

/** The time that Mural needs for a drawing at `speed` steps/s, in seconds. The same sum as `retime`. */
export function drawingSeconds(work: DrawingWork, speed: number): number {
  return eventSeconds(work, speed)
}

// measureDrawing works for this long, then lets the page run. [ms]
const MEASURE_SLICE_MS = 12

/** Measures the work of a drawing, with the firmware model of the timeline but without the arrays
 *  for the simulation. It runs in slices, so that a long drawing does not block the page. */
export async function measureDrawing(input: Omit<TimelineInput, 'speed'>, signal: AbortSignal): Promise<DrawingWork> {
  const g = makeGeometry(input.topDistance, input.pulleyDiameter, input.pusherPen ? 49 : 41)
  const w = makeWalker(g, penTimingOf(input))
  const work = makeWork(input.commands.length + 1, g, w)
  let sliceStart = performance.now()
  for (const line of input.commands) {
    if (performance.now() - sliceStart > MEASURE_SLICE_MS) {
      await new Promise((r) => setTimeout(r))
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
      sliceStart = performance.now()
    }
    const c = line[0]
    if (c === 'd' || c === 'h' || line.length === 0) continue
    if (c === 'p') {
      addWorkPen(work, w, line[1] === '1')
      continue
    }
    if (c === 'c') {
      const curve = parseCurveCommand(line)
      if (curve) addWorkCurve(work, g, w, curve.c1.x, curve.c1.y, curve.c2.x, curve.c2.y, curve.end.x, curve.end.y)
      continue
    }
    const space = line.indexOf(' ')
    addWorkMove(work, g, w, parseFloat(line.slice(0, space)), parseFloat(line.slice(space + 1)))
  }
  addWorkMove(work, g, w, w.home.x, w.home.y)
  return work
}

/** Builds the timeline in slices, so that a long drawing does not block the page. */
export async function buildTimeline(input: TimelineInput, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Timeline> {
  const g = makeGeometry(input.topDistance, input.pulleyDiameter, input.pusherPen ? 49 : 41)
  const lines = input.commands
  let totalDistance = 0
  let height = 0
  for (const line of lines) {
    if (line[0] === 'd') totalDistance = parseFloat(line.slice(1))
    else if (line[0] === 'h') height = parseFloat(line.slice(1))
  }

  // One event for each command, and one for the move back home.
  const cap = lines.length + 1
  const t = {
    kind: new Uint8Array(cap),
    x0: new Float64Array(cap),
    y0: new Float64Array(cap),
    x1: new Float64Array(cap),
    y1: new Float64Array(cap),
    cx1: new Float64Array(cap),
    cy1: new Float64Array(cap),
    cx2: new Float64Array(cap),
    cy2: new Float64Array(cap),
    g0: new Float64Array(cap),
    g1: new Float64Array(cap),
    left: new Float64Array(cap),
    right: new Float64Array(cap),
    down: new Uint8Array(cap),
    progress: new Uint8Array(cap),
  }

  const w = makeWalker(g, penTimingOf(input))
  const work = makeWork(cap, g, w)
  let distance = 0
  let n = 0
  let maxY = height

  const addMove = (tx: number, ty: number, counted: boolean) => {
    if (Number.isFinite(ty) && ty > maxY) maxY = ty
    const i = n++
    t.kind[i] = MOVE
    t.x0[i] = w.x
    t.y0[i] = w.y
    t.g0[i] = w.gamma
    t.down[i] = w.penDown ? 1 : 0
    const sx = w.x
    const sy = w.y
    addWorkMove(work, g, w, tx, ty)
    if (counted) distance += Math.hypot(tx - sx, ty - sy)
    t.x1[i] = w.x
    t.y1[i] = w.y
    t.g1[i] = w.gamma
    t.left[i] = stepsToMm(g, w.leftSteps)
    t.right[i] = stepsToMm(g, w.rightSteps)
    t.progress[i] = totalDistance > 0 ? Math.min(100, Math.floor((distance / totalDistance) * 100)) : 0
  }

  const addCurve = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, counted: boolean) => {
    const cyMax = Math.max(y1, y2, y3)
    if (Number.isFinite(cyMax) && cyMax > maxY) maxY = cyMax
    const i = n++
    t.kind[i] = CURVE
    t.x0[i] = w.x
    t.y0[i] = w.y
    t.cx1[i] = x1
    t.cy1[i] = y1
    t.cx2[i] = x2
    t.cy2[i] = y2
    t.g0[i] = w.gamma
    t.down[i] = w.penDown ? 1 : 0
    const arcLen = addWorkCurve(work, g, w, x1, y1, x2, y2, x3, y3)
    if (counted) distance += arcLen
    t.x1[i] = w.x
    t.y1[i] = w.y
    t.g1[i] = w.gamma
    t.left[i] = stepsToMm(g, w.leftSteps)
    t.right[i] = stepsToMm(g, w.rightSteps)
    t.progress[i] = totalDistance > 0 ? Math.min(100, Math.floor((distance / totalDistance) * 100)) : 0
  }

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]
    if (li % 400 === 0) {
      onProgress(li / lines.length)
      await new Promise((r) => setTimeout(r))
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    }
    const c = line[0]
    if (c === 'd' || c === 'h' || line.length === 0) continue
    if (c === 'p') {
      const lower = line[1] === '1'
      const i = n++
      t.kind[i] = PEN
      t.x0[i] = t.x1[i] = w.x
      t.y0[i] = t.y1[i] = w.y
      t.g0[i] = t.g1[i] = w.gamma
      t.down[i] = lower ? 1 : 0
      addWorkPen(work, w, lower)
      t.progress[i] = n > 1 ? t.progress[i - 1] : 0
      t.left[i] = stepsToMm(g, w.leftSteps)
      t.right[i] = stepsToMm(g, w.rightSteps)
      continue
    }
    if (c === 'c') {
      const curve = parseCurveCommand(line)
      if (curve) addCurve(curve.c1.x, curve.c1.y, curve.c2.x, curve.c2.y, curve.end.x, curve.end.y, true)
      continue
    }
    const space = line.indexOf(' ')
    addMove(parseFloat(line.slice(0, space)), parseFloat(line.slice(space + 1)), true)
  }
  // The finishing move. The firmware does not count it in the progress.
  addMove(w.home.x, w.home.y, false)
  onProgress(1)

  const timeline: Timeline = {
    geometry: g,
    height: Math.max(height, maxY),
    count: n,
    ...t,
    work,
    start: new Float64Array(n + 1),
    total: 0,
    speed: 0,
  }
  retime(timeline, input.speed)
  return timeline
}

/** Sets the start times for a drawing speed in steps/s. */
export function retime(tl: Timeline, speed: number) {
  tl.total = eventSeconds(tl.work, speed, tl.start)
  tl.speed = speed
}

/** Index of the event that runs at time `time`. */
export function eventAt(tl: Timeline, time: number): number {
  let lo = 0
  let hi = tl.count - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (tl.start[mid] <= time) lo = mid
    else hi = mid - 1
  }
  return lo
}

export interface Pose {
  index: number
  /** 0 to 1 through the event. */
  fraction: number
  x: number
  y: number
  gamma: number
  /** 0: pen on the wall. 1: pen fully up. */
  lift: number
  /** The pen moves up or down now. */
  penMoving: 'up' | 'down' | null
  left: number
  right: number
  progress: number
}

export function poseAt(tl: Timeline, time: number): Pose {
  const i = eventAt(tl, Math.min(Math.max(time, 0), tl.total))
  const duration = tl.start[i + 1] - tl.start[i]
  const f = duration > 0 ? Math.min(1, Math.max(0, (time - tl.start[i]) / duration)) : 1
  let x: number
  let y: number
  if (tl.kind[i] === CURVE) {
    const pt = evalCubic(
      { x: tl.x0[i], y: tl.y0[i] },
      { x: tl.cx1[i], y: tl.cy1[i] },
      { x: tl.cx2[i], y: tl.cy2[i] },
      { x: tl.x1[i], y: tl.y1[i] },
      f,
    )
    x = pt.x
    y = pt.y
  } else {
    x = tl.x0[i] + (tl.x1[i] - tl.x0[i]) * f
    y = tl.y0[i] + (tl.y1[i] - tl.y0[i]) * f
  }
  const gamma = tl.g0[i] + (tl.g1[i] - tl.g0[i]) * f
  let lift: number
  let penMoving: Pose['penMoving'] = null
  if (tl.kind[i] === PEN) {
    // The servo turns during the first part, then waits for SERVO_SETTLE_SEC.
    const turn = Math.max(0, duration - SERVO_SETTLE_SEC)
    const p = duration > 0 && turn > 0 ? Math.min(1, (time - tl.start[i]) / turn) : 1
    const lowering = tl.down[i] === 1
    lift = lowering ? 1 - p : p
    if (duration > 0 && p < 1) penMoving = lowering ? 'down' : 'up'
  } else {
    lift = tl.down[i] ? 0 : 1
  }
  // Belt lengths: between the end of the last event and the end of this one.
  const prevLeft = i > 0 ? tl.left[i - 1] : tl.left[i]
  const prevRight = i > 0 ? tl.right[i - 1] : tl.right[i]
  return {
    index: i,
    fraction: f,
    x,
    y,
    gamma,
    lift,
    penMoving,
    left: prevLeft + (tl.left[i] - prevLeft) * f,
    right: prevRight + (tl.right[i] - prevRight) * f,
    // Mural updates its progress when a move is done.
    progress: f >= 1 || i === 0 ? tl.progress[i] : tl.progress[i - 1],
  }
}

export interface LivePosition {
  x: number
  y: number
  returningHome?: boolean
}

/** The seconds from `commandIndex` to the end of the timeline, with the move back home, at the
 *  speed of the timeline. `live` is where Mural is now, inside the event that runs. */
export function remainingSeconds(tl: Timeline, commandIndex: number, live?: LivePosition): number {
  if (tl.count === 0) return 0
  // The part of move `i` from the live position to its end, in seconds.
  const rest = (i: number, at: LivePosition) => {
    const length = Math.hypot(tl.x1[i] - tl.x0[i], tl.y1[i] - tl.y0[i])
    const left = Math.hypot(tl.x1[i] - at.x, tl.y1[i] - at.y)
    const part = length > 0 ? Math.min(1, Math.max(0, left / length)) : 0
    return (tl.start[i + 1] - tl.start[i]) * part
  }
  if (live?.returningHome) return rest(tl.count - 1, live)

  const i = Math.min(Math.max(0, Math.floor(commandIndex)), tl.count)
  if (i < tl.count && live && (tl.kind[i] === MOVE || tl.kind[i] === CURVE)) return tl.total - tl.start[i + 1] + rest(i, live)
  return tl.total - tl.start[i]
}

/** Builds an SVG path `d` string for all pen-down moves in `tl` up to `limit` (exclusive). */
function strokesPathUpTo(tl: Timeline, limit: number, partialTo?: { x: number; y: number }): { d: string; maxY: number } {
  const parts: string[] = []
  let maxY = 0
  let penX = NaN
  let penY = NaN
  const end = Math.min(Math.max(0, limit), tl.count)

  const appendSeg = (x0: number, y0: number, x1: number, y1: number) => {
    if (y0 > maxY) maxY = y0
    if (y1 > maxY) maxY = y1
    if (x0 !== penX || y0 !== penY) {
      parts.push(`M${x0.toFixed(1)} ${y0.toFixed(1)}L${x1.toFixed(1)} ${y1.toFixed(1)}`)
    } else {
      parts.push(`L${x1.toFixed(1)} ${y1.toFixed(1)}`)
    }
    penX = x1
    penY = y1
  }

  const appendCurve = (x0: number, y0: number, cx1: number, cy1: number, cx2: number, cy2: number, x1: number, y1: number) => {
    if (y0 > maxY) maxY = y0
    if (cy1 > maxY) maxY = cy1
    if (cy2 > maxY) maxY = cy2
    if (y1 > maxY) maxY = y1
    if (x0 !== penX || y0 !== penY) {
      parts.push(`M${x0.toFixed(1)} ${y0.toFixed(1)}`)
    }
    parts.push(`C${cx1.toFixed(1)} ${cy1.toFixed(1)} ${cx2.toFixed(1)} ${cy2.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`)
    penX = x1
    penY = y1
  }

  for (let i = 0; i < end; i++) {
    if (tl.kind[i] === MOVE && tl.down[i] === 1) {
      appendSeg(tl.x0[i], tl.y0[i], tl.x1[i], tl.y1[i])
    } else if (tl.kind[i] === CURVE && tl.down[i] === 1) {
      appendCurve(tl.x0[i], tl.y0[i], tl.cx1[i], tl.cy1[i], tl.cx2[i], tl.cy2[i], tl.x1[i], tl.y1[i])
    } else {
      penX = NaN
      penY = NaN
    }
  }

  if (partialTo && end < tl.count && (tl.kind[end] === MOVE || tl.kind[end] === CURVE) && tl.down[end] === 1) {
    appendSeg(tl.x0[end], tl.y0[end], partialTo.x, partialTo.y)
  }

  return { d: parts.join(''), maxY }
}

/** Full planned pen-down path for the drawing, plus its lowest y coordinate. */
export function plannedSvgPath(tl: Timeline): { d: string; maxY: number } {
  return strokesPathUpTo(tl, tl.count)
}

/** Completed pen-down path through `commandIndex`, extended to `live` when mid-stroke. */
export function doneSvgPath(tl: Timeline, commandIndex: number, live?: LivePosition): { d: string; maxY: number } {
  const limit = Math.min(Math.max(0, Math.floor(commandIndex)), tl.count)
  const partial = live && !live.returningHome ? { x: live.x, y: live.y } : undefined
  return strokesPathUpTo(tl, limit, partial)
}

/** Bounding box of a drawing in image coordinates [mm]. */
export interface FrameBounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

/** Tight bounding box of all pen-down strokes in `commands`, or of all move points if the
 *  drawing has no pen-down commands. Returns null when there are no move commands. */
export function drawingBounds(commands: string[]): FrameBounds | null {
  let penDown = false
  let hasCur = false
  let curX = 0
  let curY = 0

  let penMinX = Infinity, penMinY = Infinity, penMaxX = -Infinity, penMaxY = -Infinity
  let allMinX = Infinity, allMinY = Infinity, allMaxX = -Infinity, allMaxY = -Infinity

  const addPen = (x: number, y: number) => {
    if (x < penMinX) penMinX = x
    if (y < penMinY) penMinY = y
    if (x > penMaxX) penMaxX = x
    if (y > penMaxY) penMaxY = y
  }
  const addAll = (x: number, y: number) => {
    if (x < allMinX) allMinX = x
    if (y < allMinY) allMinY = y
    if (x > allMaxX) allMaxX = x
    if (y > allMaxY) allMaxY = y
  }

  for (const raw of commands) {
    const line = raw.trim()
    if (!line || line[0] === 'd' || line[0] === 'h') continue
    if (line[0] === 'p') {
      penDown = line[1] === '1'
      if (penDown && hasCur) addPen(curX, curY)
      continue
    }
    if (line[0] === 'c') {
      const curve = parseCurveCommand(line)
      if (!curve) continue
      const p0 = hasCur ? { x: curX, y: curY } : curve.end
      for (let k = 1; k <= 8; k++) {
        const pt = evalCubic(p0, curve.c1, curve.c2, curve.end, k / 8)
        addAll(pt.x, pt.y)
        if (penDown) addPen(pt.x, pt.y)
      }
      curX = curve.end.x
      curY = curve.end.y
      hasCur = true
      continue
    }
    const space = line.indexOf(' ')
    if (space < 0) continue
    const x = parseFloat(line.slice(0, space))
    const y = parseFloat(line.slice(space + 1))
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    curX = x
    curY = y
    hasCur = true
    addAll(x, y)
    if (penDown) addPen(x, y)
  }

  if (Number.isFinite(penMinX)) {
    return { minX: penMinX, minY: penMinY, maxX: penMaxX, maxY: penMaxY }
  }
  if (Number.isFinite(allMinX)) {
    return { minX: allMinX, minY: allMinY, maxX: allMaxX, maxY: allMaxY }
  }
  return null
}
