// A port of the speed planning of the firmware: src/motionprofile.cpp and Runner::getNextTask in
// src/runner.cpp. The values are the defaults of the firmware, which POST /run uses when the page
// sends only the speed. Speeds are in steps/s of the leading motor, distances in steps of path.

export const START_SPEED = 400 // [steps/s]
export const ACCELERATION = 16000 // [steps/s^2]

/** MotionProfile::LoadRamp */
const LOAD_RAMP = {
  lightLoad: 0.65,
  heavyLoad: 0.75,
  startSpeed: 1000,
  acceleration: 50000,
  heavyStartSpeed: 700,
  heavyAcceleration: 32000,
  heavySpeed: 1500,
  longLine: 20, // [mm]
}

/** MotionProfile::LoadLimit */
const LOAD_LIMIT = { freeLoad: 0.85, fullLoad: 0.95, freeSpeed: 650, loadedSpeed: 650 }

// The motors stand while the firmware plans. Log of the print on 2026-12-03 (MKS DLC32): a 1 mm
// segment needs 0.83 ms, and the read of the next command gives one gap of about 3 ms for each line.
const SEGMENT_PLAN_SEC = 0.00083
const LINE_PLAN_SEC = 0.002

export interface LineLimits {
  maxSpeed: number
  startSpeed: number
  acceleration: number
}

/** LoadRamp::limitsAt with the drawing limits START_SPEED and ACCELERATION. */
export function limitsAt(load: number, speed: number, net: number): LineLimits {
  const r = LOAD_RAMP
  let light = (r.heavyLoad - load) / (r.heavyLoad - r.lightLoad)
  if (!(light > 0)) light = 0
  if (light > 1) light = 1
  if (!(net <= 1)) net = 1
  if (net < 1e-3) net = 1e-3
  const netTop = Math.min(speed, r.heavySpeed)
  const capStart = r.heavyStartSpeed + light * (r.startSpeed - r.heavyStartSpeed)
  const capAcceleration = r.heavyAcceleration + light * (r.acceleration - r.heavyAcceleration)
  return {
    maxSpeed: Math.min(netTop + light * (speed - netTop), netTop / net),
    startSpeed: Math.max(START_SPEED, Math.min(capStart, START_SPEED / net)),
    acceleration: Math.max(ACCELERATION, Math.min(capAcceleration, ACCELERATION / net)),
  }
}

/** MotionProfile::netFraction. The vectors are the last line, this line and the next line [mm]. */
export function netFraction(px: number, py: number, dx: number, dy: number, nx: number, ny: number): number {
  const length = Math.hypot(dx, dy)
  if (!(length > 0)) return 1
  const netX = 0.5 * px + dx + 0.5 * nx
  const netY = 0.5 * py + dy + 0.5 * ny
  const netLength = Math.hypot(netX, netY)
  const along = netLength > 0 ? Math.abs(dx * netX + dy * netY) / (length * netLength) : 0
  return Math.min(1, Math.max(along, length / LOAD_RAMP.longLine, 0))
}

/** MotionProfile::junctionSpeed */
export function junctionSpeed(maxSpeed: number, ux: number, uy: number, vx: number, vy: number, startSpeed: number): number {
  const lu = Math.hypot(ux, uy)
  const lv = Math.hypot(vx, vy)
  if (lu === 0 || lv === 0 || maxSpeed <= startSpeed) return Math.min(maxSpeed, startSpeed)
  const cosAngle = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (lu * lv)))
  const sinHalf = Math.sqrt((1 - cosAngle) / 2)
  if (sinHalf * 2 * maxSpeed <= startSpeed) return maxSpeed
  return Math.min(maxSpeed, Math.max(startSpeed, startSpeed / (2 * sinHalf)))
}

/** MotionProfile::loadSpeedLimit: the highest speed of a motor that pulls in a belt with this load. */
export function loadSpeedLimit(load: number): number {
  const l = LOAD_LIMIT
  if (!(load > l.freeLoad)) return 1e9
  if (load >= l.fullLoad) return l.loadedSpeed
  return l.freeSpeed + ((load - l.freeLoad) / (l.fullLoad - l.freeLoad)) * (l.loadedSpeed - l.freeSpeed)
}

/** The seconds that MotionProfile::Ramp needs for a line of `lineSteps`: the integral of
 *  1 / speedAt(position) over the line. */
export function rampSeconds(lineSteps: number, entrySpeed: number, exitSpeed: number, limits: LineLimits): number {
  if (!(lineSteps > 0)) return 0
  const top = limits.maxSpeed
  const lowest = Math.min(limits.startSpeed, top)
  const a = limits.acceleration
  const v0 = Math.min(top, Math.max(entrySpeed, lowest))
  const v1 = Math.min(top, Math.max(exitSpeed, lowest))
  const up = (top * top - v0 * v0) / (2 * a)
  const down = (top * top - v1 * v1) / (2 * a)
  // The line is long enough to reach the top speed.
  if (up + down <= lineSteps) return (top - v0) / a + (top - v1) / a + (lineSteps - up - down) / top
  // One curve is below the other one on the full line.
  if (v0 * v0 + 2 * a * lineSteps <= v1 * v1) return (Math.sqrt(v0 * v0 + 2 * a * lineSteps) - v0) / a
  if (v1 * v1 + 2 * a * lineSteps <= v0 * v0) return (Math.sqrt(v1 * v1 + 2 * a * lineSteps) - v1) / a
  const peak = Math.sqrt((2 * a * lineSteps + v0 * v0 + v1 * v1) / 2)
  return (peak - v0) / a + (peak - v1) / a
}

/** What Runner keeps from one command to the next. */
export interface Planner {
  lastExitSpeed: number
  lastX: number
  lastY: number
  positionLoad: number
}

export function makePlanner(startLoad: number): Planner {
  return { lastExitSpeed: 0, lastX: 0, lastY: 0, positionLoad: startLoad }
}

/** A pen move stops the motors. */
export function planPen(p: Planner) {
  p.lastExitSpeed = 0
  p.lastX = 0
  p.lastY = 0
}

/** One line, the way Runner::getNextTask plans it. Returns its seconds.
 *  (dx, dy) is the line [mm], `load` the larger belt load at its end, and `leadRatio` the steps of
 *  the leading motor for each step of path. `cap` is the lowest load speed limit on the line.
 *  `next` is the next line when the next command is a move. */
export function planLine(
  p: Planner,
  speed: number,
  stepsPerMm: number,
  dx: number,
  dy: number,
  load: number,
  leadRatio: number,
  cap: number,
  next: { dx: number; dy: number; load: number } | null,
): number {
  const nx = next ? next.dx : 0
  const ny = next ? next.dy : 0
  const line = limitsAt(Math.max(p.positionLoad, load), speed, netFraction(p.lastX, p.lastY, dx, dy, nx, ny))
  let exitSpeed = line.startSpeed
  if (next) {
    // The firmware takes the line after the next one as a copy of this line.
    const after = limitsAt(Math.max(load, next.load), speed, netFraction(dx, dy, nx, ny, dx, dy))
    exitSpeed = junctionSpeed(Math.min(line.maxSpeed, after.maxSpeed), dx, dy, nx, ny, Math.min(line.startSpeed, after.startSpeed))
  }
  const entrySpeed = Math.max(p.lastExitSpeed, line.startSpeed)
  p.lastExitSpeed = exitSpeed
  p.lastX = dx
  p.lastY = dy
  p.positionLoad = load

  const length = Math.hypot(dx, dy)
  if (!(length > 0)) return 0
  // Movement::setTravelSpeed holds the speed at the load limit.
  const limits = { ...line, maxSpeed: Math.min(line.maxSpeed, cap) }
  return (
    leadRatio * rampSeconds(length * stepsPerMm, entrySpeed, exitSpeed, limits) +
    Math.ceil(length) * SEGMENT_PLAN_SEC +
    LINE_PLAN_SEC
  )
}
