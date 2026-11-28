// Turns the command file into a timeline, the way src/runner.cpp runs it:
//  - "p1" lowers the pen and "p0" lifts it. The servo turns at 90 degrees/s and then waits 200 ms.
//  - "x y" moves there in increments of 1 mm (tasks/interpolatingmovementtask.cpp). In each
//    increment the belt with the larger change runs at the drawing speed, and the other belt runs
//    slower so that both arrive together (Movement::beginLinearTravel).
//  - At the end, Mural moves back to its home position.

import { beltLengths, HOME_Y, makeGeometry, stepsToMm, type Geometry } from './kinematics'

const SERVO_DEG_PER_SEC = 90
const SERVO_SETTLE_SEC = 0.2
/** Horn lift: the pen is down 6 degrees and up 72 degrees above the stop (src/pen.cpp). */
const HORN_LIFT_DEGREES = 72 - 6
const GEAR_UP_ANGLE = 90

export const MOVE = 0
export const PEN = 1

export interface Timeline {
  geometry: Geometry
  /** Height of the drawing [mm]. */
  height: number
  count: number
  kind: Uint8Array
  /** Move: start and end point in image coordinates. Pen: x0, y0 is where it stands. */
  x0: Float64Array
  y0: Float64Array
  x1: Float64Array
  y1: Float64Array
  /** Move: tilt at the start and at the end [rad]. */
  g0: Float64Array
  g1: Float64Array
  /** Move: belt lengths at the end [mm]. */
  left: Float64Array
  right: Float64Array
  /** Move: motor steps of the longer belt change, summed over the increments. Time = steps / speed. */
  steps: Float64Array
  /** Pen: seconds for the servo. */
  penSec: Float64Array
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
  penMode?: 'lift'
  /** Gear and rack: the pen-down servo angle. */
  penDownAngle?: number
}

/** The servo travel between pen up and pen down, in degrees. */
function penTravelOf(input: Pick<TimelineInput, 'penMode' | 'penDownAngle'>): number {
  return input.penMode === 'lift' || !(input.penDownAngle !== undefined && input.penDownAngle >= 0)
    ? HORN_LIFT_DEGREES
    : Math.abs(GEAR_UP_ANGLE - input.penDownAngle)
}

/** Mural at its home position. `move` and `pen` take it through one command each, the way the
 *  firmware does, and return what the command costs. */
function makeWalker(g: Geometry, penTravel: number) {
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
    /** Moves to (tx, ty). Returns the motor steps of the longer belt change, summed over the increments. */
    move(tx: number, ty: number): number {
      let steps = 0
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
        steps += Math.max(Math.abs(w.leftSteps - s.left), Math.abs(w.rightSteps - s.right))
        w.leftSteps = s.left
        w.rightSteps = s.right
      }
      return steps
    },
    /** Lifts or lowers the pen. Returns the seconds for the servo. */
    pen(lower: boolean): number {
      const seconds = penSeconds(lower === w.penDown ? 0 : penTravel)
      w.penDown = lower
      return seconds
    },
  }
  return w
}

/** The work of a drawing that does not depend on the drawing speed. */
export interface DrawingWork {
  /** Motor steps of all moves, with the move back home. */
  steps: number
  /** Seconds of all pen lifts. */
  penSec: number
}

/** The time that Mural needs for a drawing at `speed` steps/s, in seconds. The same sum as `retime`. */
export function drawingSeconds(work: DrawingWork, speed: number): number {
  return work.steps / speed + work.penSec
}

// measureDrawing works for this long, then lets the page run. [ms]
const MEASURE_SLICE_MS = 12

/** Adds up the work of a drawing, with the firmware model of the timeline but without its arrays.
 *  It runs in slices, so that a long drawing does not block the page. */
export async function measureDrawing(input: Omit<TimelineInput, 'speed'>, signal: AbortSignal): Promise<DrawingWork> {
  const w = makeWalker(makeGeometry(input.topDistance, input.pulleyDiameter), penTravelOf(input))
  const work: DrawingWork = { steps: 0, penSec: 0 }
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
      work.penSec += w.pen(line[1] === '1')
      continue
    }
    const space = line.indexOf(' ')
    work.steps += w.move(parseFloat(line.slice(0, space)), parseFloat(line.slice(space + 1)))
  }
  work.steps += w.move(w.home.x, w.home.y)
  return work
}

/** Builds the timeline in slices, so that a long drawing does not block the page. */
export async function buildTimeline(input: TimelineInput, onProgress: (fraction: number) => void, signal: AbortSignal): Promise<Timeline> {
  const g = makeGeometry(input.topDistance, input.pulleyDiameter)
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
    g0: new Float64Array(cap),
    g1: new Float64Array(cap),
    left: new Float64Array(cap),
    right: new Float64Array(cap),
    steps: new Float64Array(cap),
    penSec: new Float64Array(cap),
    down: new Uint8Array(cap),
    progress: new Uint8Array(cap),
  }

  const w = makeWalker(g, penTravelOf(input))
  let distance = 0
  let n = 0

  const addMove = (tx: number, ty: number, counted: boolean) => {
    const i = n++
    t.kind[i] = MOVE
    t.x0[i] = w.x
    t.y0[i] = w.y
    t.g0[i] = w.gamma
    t.down[i] = w.penDown ? 1 : 0
    const sx = w.x
    const sy = w.y
    t.steps[i] = w.move(tx, ty)
    if (counted) distance += Math.hypot(tx - sx, ty - sy)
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
      t.penSec[i] = w.pen(lower)
      t.progress[i] = n > 1 ? t.progress[i - 1] : 0
      t.left[i] = stepsToMm(g, w.leftSteps)
      t.right[i] = stepsToMm(g, w.rightSteps)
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
    height,
    count: n,
    ...t,
    start: new Float64Array(n + 1),
    total: 0,
    speed: 0,
  }
  retime(timeline, input.speed)
  return timeline
}

/** Sets the start times for a drawing speed in steps/s. */
export function retime(tl: Timeline, speed: number) {
  let time = 0
  for (let i = 0; i < tl.count; i++) {
    tl.start[i] = time
    time += tl.kind[i] === MOVE ? tl.steps[i] / speed : tl.penSec[i]
  }
  tl.start[tl.count] = time
  tl.total = time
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
  const x = tl.x0[i] + (tl.x1[i] - tl.x0[i]) * f
  const y = tl.y0[i] + (tl.y1[i] - tl.y0[i]) * f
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

/** Remaining steps and pen-lift seconds from `commandIndex` to the end of the timeline
 *  (including the return-home move). Pass the result to `drawingSeconds(work, speed)`. */
export function remainingDrawingWork(tl: Timeline, commandIndex: number, live?: LivePosition): DrawingWork {
  if (tl.count === 0) return { steps: 0, penSec: 0 }
  const homeIdx = tl.count - 1

  if (live?.returningHome) {
    const dx = tl.x1[homeIdx] - tl.x0[homeIdx]
    const dy = tl.y1[homeIdx] - tl.y0[homeIdx]
    const segLen = Math.hypot(dx, dy)
    const remLen = Math.hypot(tl.x1[homeIdx] - live.x, tl.y1[homeIdx] - live.y)
    const frac = segLen > 0 ? Math.min(1, Math.max(0, remLen / segLen)) : 0
    return { steps: tl.steps[homeIdx] * frac, penSec: 0 }
  }

  const startIdx = Math.min(Math.max(0, Math.floor(commandIndex)), tl.count)
  let steps = 0
  let penSec = 0

  for (let i = startIdx; i < tl.count; i++) {
    if (tl.kind[i] === MOVE) {
      if (i === startIdx && live) {
        const segLen = Math.hypot(tl.x1[i] - tl.x0[i], tl.y1[i] - tl.y0[i])
        const remLen = Math.hypot(tl.x1[i] - live.x, tl.y1[i] - live.y)
        const frac = segLen > 0 ? Math.min(1, Math.max(0, remLen / segLen)) : 0
        steps += tl.steps[i] * frac
      } else {
        steps += tl.steps[i]
      }
    } else {
      penSec += tl.penSec[i]
    }
  }
  return { steps, penSec }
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

  for (let i = 0; i < end; i++) {
    if (tl.kind[i] === MOVE && tl.down[i] === 1) {
      appendSeg(tl.x0[i], tl.y0[i], tl.x1[i], tl.y1[i])
    } else {
      penX = NaN
      penY = NaN
    }
  }

  if (partialTo && end < tl.count && tl.kind[end] === MOVE && tl.down[end] === 1) {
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
