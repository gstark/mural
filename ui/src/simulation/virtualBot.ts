// Virtual Mural bot for dev/local mode.
// Runs the same kinematic model and command semantics as the ESP32 firmware:
//  - Always homed at startup and when pin distance changes, hanging from (0, 0) and (topDistance, 0)
//  - Smoothly executes point moves, corner moves, pen servo changes, belt jogs, frame traces,
//    registration marks, and full drawing command streams (lines + native cubic Beziers)
//  - Emits live DrawingStatus / DrawingEnd events compatible with drawingStatus.ts
//  - Records pen-down ink strokes on the virtual wall so users can test features visually

import {
  beltLengths,
  DEFAULT_PULLEY_DIAMETER,
  HOME_Y,
  makeGeometry,
  stepsPerMm,
  stepsToMm,
  type Geometry,
} from './kinematics'
import { cubicArcLength, evalCubic, parseCurveCommand } from './cubicCurve'
import { drawingBounds } from './timeline'
import type { DrawingStatus } from '../drawingStatus'
import type { DrawingCorner, DrawingEnd, PenPosition } from '../types'
import type { FirmwareDebug } from '../debugLog'

const DEFAULT_MOVE_SPEED_STEPS = 1200
const DEFAULT_PRINT_SPEED_STEPS = 650
const DEFAULT_JOG_SPEED_STEPS = 650
const DEFAULT_PEN_COLOR = '#181818'
const DEFAULT_PEN_WIDTH_MM = 0.8
const STATUS_INTERVAL_SEC = 0.25
const PEN_ACTION_SEC = 0.25
const MAX_STROKE_POINTS = 400_000
const MAX_SPEED_MULTIPLIER = 5000

const PUSHER_ANGLES: Record<PenPosition, number> = {
  up: 5,
  insert: 73,
  down: 175,
}

export interface VirtualInkStroke {
  color: string
  widthMm: number
  /** Interleaved [x0, y0, x1, y1, ...] in safe-zone coordinates [mm] */
  points: number[]
}

export type VirtualActivity =
  | 'idle'
  | 'moving'
  | 'jogging'
  | 'tracing'
  | 'marks'
  | 'drawing'
  | 'paused'
  | 'returningHome'

export interface VirtualBotSnapshot {
  topDistance: number
  pulleyDiameter: number
  geometry: Geometry
  /** Current pen position in safe-zone image coordinates [mm] */
  x: number
  y: number
  /** Current kinematic tilt [rad] */
  gamma: number
  leftSteps: number
  rightSteps: number
  leftLoad: number
  rightLoad: number
  leftSpeed: number
  rightSpeed: number
  penPosition: PenPosition
  penDown: boolean
  penAngle: number
  penColor: string
  penWidthMm: number
  homed: boolean
  moving: boolean
  tracing: boolean
  drawing: boolean
  paused: boolean
  returningHome: boolean
  activity: VirtualActivity
  drawingId: number | null
  lastDrawing: DrawingEnd | null
  progress: number
  commandIndex: number
  /** Target point during active point/pen-up travel, in safe-zone coords [mm] */
  targetPoint: { x: number; y: number } | null
  /** Bounds of the currently loaded command file, if any */
  loadedBounds: { minX: number; minY: number; maxX: number; maxY: number } | null
  loadedHeight: number
  speedMultiplier: number
  /** Revision counter bumped whenever inkStrokes mutates */
  inkVersion: number
  inkStrokes: readonly VirtualInkStroke[]
}

export type VirtualDrawingEvent = DrawingStatus | ({ done: true } & DrawingEnd)

type QueueStep =
  | {
      kind: 'move'
      x0: number
      y0: number
      x1: number
      y1: number
      duration: number
      elapsed: number
      penDown: boolean
      distance: number
      commandIndex?: number
      returningHome?: boolean
    }
  | {
      kind: 'curve'
      p0: { x: number; y: number }
      c1: { x: number; y: number }
      c2: { x: number; y: number }
      p3: { x: number; y: number }
      duration: number
      elapsed: number
      penDown: boolean
      distance: number
      commandIndex?: number
    }
  | {
      kind: 'pen'
      position: PenPosition
      duration: number
      elapsed: number
      commandIndex?: number
    }

interface DrawingRunContext {
  id: number
  speed: number
  totalDistance: number
  doneDistance: number
  width: number
  height: number
  commandIndex: number
  stopped: boolean
  wasPenDownBeforePause: boolean
  statusAccum: number
}

type SnapshotListener = () => void
type DrawingEventListener = (event: VirtualDrawingEvent) => void

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

function parseHeaderHeight(text: string): number {
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line.startsWith('h')) {
      const h = parseFloat(line.slice(1).trim())
      if (Number.isFinite(h) && h > 0) return h
    }
    if (line === 'p0' || line === 'p1') break
  }
  return 0
}

export class VirtualBot {
  private topDistance = 1667
  private pulleyDiameter = DEFAULT_PULLEY_DIAMETER
  private geometry: Geometry = makeGeometry(1667, DEFAULT_PULLEY_DIAMETER)
  private x = 0
  private y = HOME_Y
  private gamma = 0
  private leftSteps = 0
  private rightSteps = 0
  private leftLoad = 0.5
  private rightLoad = 0.5
  private leftSpeed = 0
  private rightSpeed = 0
  private penPosition: PenPosition = 'up'
  private penAngle = PUSHER_ANGLES.up
  private penColor = DEFAULT_PEN_COLOR
  private penWidthMm = DEFAULT_PEN_WIDTH_MM
  private homed = true
  private tracing = false
  private traceKind: 'tracing' | 'marks' = 'tracing'
  private paused = false
  private returningHome = false
  private lastDrawing: DrawingEnd | null = null
  private nextDrawingId = 1
  private runCtx: DrawingRunContext | null = null

  private loadedCommandsText = ''
  private loadedBounds: { minX: number; minY: number; maxX: number; maxY: number } | null = null
  private loadedHeight = 0

  private queue: QueueStep[] = []
  private queueHead = 0
  private currentStep: QueueStep | null = null
  private speedMultiplier = 1

  private inkStrokes: VirtualInkStroke[] = []
  private totalInkPoints = 0
  private inkVersion = 0
  private activeInkStroke: VirtualInkStroke | null = null

  // Continuous belt jog state (steps/s per motor, positive = extend, negative = retract)
  private jogLeftSpeed = 0
  private jogRightSpeed = 0

  private logSeq = 0
  private logs: Array<{ seq: number; ms: number; msg: string }> = []
  private readonly createdAt = typeof performance !== 'undefined' ? performance.now() : Date.now()

  private listeners = new Set<SnapshotListener>()
  private drawingListeners = new Set<DrawingEventListener>()
  private snapshotCache: VirtualBotSnapshot | null = null

  private rafId: number | null = null
  private lastFrameMs = 0

  constructor(topDistance = 1667, pulleyDiameter = DEFAULT_PULLEY_DIAMETER) {
    this.setGeometry(topDistance, pulleyDiameter, true)
  }

  // -------------------------------------------------------------------------
  // Subscriptions & snapshot
  // -------------------------------------------------------------------------

  subscribe = (listener: SnapshotListener): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  subscribeDrawingEvents = (listener: DrawingEventListener): (() => void) => {
    this.drawingListeners.add(listener)
    return () => {
      this.drawingListeners.delete(listener)
    }
  }

  private hasQueuedSteps(): boolean {
    return this.queueHead < this.queue.length
  }

  private clearQueue() {
    this.queue = []
    this.queueHead = 0
  }

  private dequeueStep(): QueueStep | null {
    if (this.queueHead >= this.queue.length) return null
    const next = this.queue[this.queueHead++]
    if (this.queueHead >= this.queue.length) {
      this.queue = []
      this.queueHead = 0
    }
    return next
  }

  getSnapshot = (): VirtualBotSnapshot => {
    if (!this.snapshotCache) {
      const moving =
        this.currentStep !== null || this.hasQueuedSteps() || this.jogLeftSpeed !== 0 || this.jogRightSpeed !== 0
      const drawing = this.runCtx !== null
      const progress = this.runCtx
        ? this.runCtx.totalDistance > 0
          ? Math.min(100, Math.round((this.runCtx.doneDistance / this.runCtx.totalDistance) * 100))
          : 0
        : 0
      let activity: VirtualActivity = 'idle'
      if (this.returningHome) activity = 'returningHome'
      else if (this.paused) activity = 'paused'
      else if (drawing) activity = 'drawing'
      else if (this.tracing) activity = this.traceKind
      else if (this.jogLeftSpeed !== 0 || this.jogRightSpeed !== 0) activity = 'jogging'
      else if (moving) activity = 'moving'

      let targetPoint: { x: number; y: number } | null = null
      if (this.currentStep?.kind === 'move' && !this.currentStep.penDown) {
        targetPoint = { x: this.currentStep.x1, y: this.currentStep.y1 }
      }

      this.snapshotCache = {
        topDistance: this.topDistance,
        pulleyDiameter: this.pulleyDiameter,
        geometry: this.geometry,
        x: this.x,
        y: this.y,
        gamma: this.gamma,
        leftSteps: this.leftSteps,
        rightSteps: this.rightSteps,
        leftLoad: this.leftLoad,
        rightLoad: this.rightLoad,
        leftSpeed: this.leftSpeed,
        rightSpeed: this.rightSpeed,
        penPosition: this.penPosition,
        penDown: this.penPosition === 'down',
        penAngle: this.penAngle,
        penColor: this.penColor,
        penWidthMm: this.penWidthMm,
        homed: this.homed,
        moving,
        tracing: this.tracing,
        drawing,
        paused: this.paused,
        returningHome: this.returningHome,
        activity,
        drawingId: this.runCtx?.id ?? null,
        lastDrawing: this.lastDrawing,
        progress,
        commandIndex: this.runCtx?.commandIndex ?? 0,
        targetPoint,
        loadedBounds: this.loadedBounds,
        loadedHeight: this.loadedHeight,
        speedMultiplier: this.speedMultiplier,
        inkVersion: this.inkVersion,
        inkStrokes: this.inkStrokes,
      }
    }
    return this.snapshotCache
  }

  private emitSnapshot() {
    this.snapshotCache = null
    for (const l of this.listeners) l()
  }

  private emitDrawingEvent(event: VirtualDrawingEvent) {
    for (const l of this.drawingListeners) l(event)
  }

  private addLog(msg: string) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    this.logs.push({
      seq: ++this.logSeq,
      ms: Math.max(0, Math.round(now - this.createdAt)),
      msg,
    })
    if (this.logs.length > 120) this.logs.shift()
  }

  // -------------------------------------------------------------------------
  // Configuration & appearance
  // -------------------------------------------------------------------------

  setGeometry(topDistance: number, pulleyDiameter = this.pulleyDiameter, resetToHome = true) {
    if (!Number.isFinite(topDistance) || topDistance <= 100) return
    const nextDiameter = Number.isFinite(pulleyDiameter) && pulleyDiameter > 0 ? pulleyDiameter : DEFAULT_PULLEY_DIAMETER
    const changed = Math.abs(topDistance - this.topDistance) > 0.05 || Math.abs(nextDiameter - this.pulleyDiameter) > 1e-4
    this.topDistance = topDistance
    this.pulleyDiameter = nextDiameter
    this.geometry = makeGeometry(topDistance, nextDiameter)
    if (resetToHome || changed) {
      this.stopAllMotion()
      this.snapToHome()
      this.addLog(`Pin distance set to ${Math.round(topDistance)} mm; homed at (${this.x.toFixed(1)}, ${this.y.toFixed(1)})`)
    }
    this.emitSnapshot()
  }

  setPenAppearance(color: string | null | undefined, widthMm: number | null | undefined) {
    const nextColor = color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : DEFAULT_PEN_COLOR
    const nextWidth = typeof widthMm === 'number' && Number.isFinite(widthMm) && widthMm > 0 ? widthMm : DEFAULT_PEN_WIDTH_MM
    if (nextColor === this.penColor && Math.abs(nextWidth - this.penWidthMm) < 1e-3) return
    this.penColor = nextColor
    this.penWidthMm = nextWidth
    this.activeInkStroke = null
    this.emitSnapshot()
  }

  setSpeedMultiplier(multiplier: number) {
    const clamped = clamp(multiplier, 1, MAX_SPEED_MULTIPLIER)
    if (clamped === this.speedMultiplier) return
    this.speedMultiplier = clamped
    this.emitSnapshot()
  }

  clearInk() {
    this.inkStrokes = []
    this.totalInkPoints = 0
    this.activeInkStroke = null
    this.inkVersion++
    this.addLog('Cleared virtual wall ink')
    this.emitSnapshot()
  }

  getHomeCoordinates(): { x: number; y: number } {
    return {
      x: Math.round((this.geometry.width / 2) * 10) / 10,
      y: HOME_Y,
    }
  }

  private snapToHome() {
    const home = this.getHomeCoordinates()
    this.x = home.x
    this.y = home.y
    this.gamma = 0
    const s = beltLengths(this.geometry, this.x, this.y, 0)
    this.gamma = s.gamma
    this.leftSteps = s.left
    this.rightSteps = s.right
    this.leftLoad = s.leftLoad
    this.rightLoad = s.rightLoad
    this.leftSpeed = 0
    this.rightSpeed = 0
    this.penPosition = 'up'
    this.penAngle = PUSHER_ANGLES.up
    this.homed = true
    this.activeInkStroke = null
  }

  private stopAllMotion() {
    this.clearQueue()
    this.currentStep = null
    this.tracing = false
    this.paused = false
    this.returningHome = false
    this.runCtx = null
    this.jogLeftSpeed = 0
    this.jogRightSpeed = 0
    this.leftSpeed = 0
    this.rightSpeed = 0
    this.activeInkStroke = null
    this.stopLoop()
  }

  private isBusyForNewCommand(): boolean {
    return this.runCtx !== null || this.tracing || this.currentStep !== null || this.hasQueuedSteps()
  }

  // -------------------------------------------------------------------------
  // Pen & servo commands
  // -------------------------------------------------------------------------

  setPenPosition(position: PenPosition): number {
    this.penPosition = position
    this.penAngle = PUSHER_ANGLES[position]
    if (position !== 'down') {
      this.activeInkStroke = null
    }
    this.addLog(`Pen -> ${position} (${this.penAngle}°)`)
    this.emitSnapshot()
    return this.penAngle
  }

  setServo(angle: number) {
    const clamped = clamp(Math.round(angle), 0, 180)
    this.penAngle = clamped
    this.penPosition = clamped >= 130 ? 'down' : clamped >= 50 ? 'insert' : 'up'
    if (this.penPosition !== 'down') this.activeInkStroke = null
    this.emitSnapshot()
  }

  // -------------------------------------------------------------------------
  // Point / calibration moves (POST /penMove)
  // -------------------------------------------------------------------------

  private estimateMoveDuration(x0: number, y0: number, x1: number, y1: number, speedSteps: number): number {
    const s0 = beltLengths(this.geometry, x0, y0, this.gamma)
    const s1 = beltLengths(this.geometry, x1, y1, s0.gamma)
    const leadSteps = Math.max(Math.abs(s1.left - s0.left), Math.abs(s1.right - s0.right))
    if (leadSteps <= 0) return 0
    return Math.max(0.05, leadSteps / Math.max(100, speedSteps))
  }

  private enqueueLinearMove(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    speedSteps: number,
    penDown: boolean,
    commandIndex?: number,
    returningHome = false,
  ): number {
    const dist = Math.hypot(toX - fromX, toY - fromY)
    if (dist < 1e-4) return 0
    const duration = this.estimateMoveDuration(fromX, fromY, toX, toY, speedSteps)
    this.queue.push({
      kind: 'move',
      x0: fromX,
      y0: fromY,
      x1: toX,
      y1: toY,
      duration,
      elapsed: 0,
      penDown,
      distance: dist,
      commandIndex,
      returningHome,
    })
    return duration
  }

  moveToPoint(x: number, y: number, speedSteps = DEFAULT_PRINT_SPEED_STEPS): number {
    const width = this.geometry.width
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -0.5 || x > width + 0.5 || y < 0 || y > 5000) {
      throw new Error('Coordinates out of safe range')
    }
    const tx = clamp(x, 0, width)
    const ty = clamp(y, 0, 5000)
    // Cancel any previous simple point move so rapid corner taps feel crisp.
    if (!this.runCtx && !this.tracing) {
      this.clearQueue()
      this.currentStep = null
      this.jogLeftSpeed = 0
      this.jogRightSpeed = 0
    }
    const duration = this.enqueueLinearMove(this.x, this.y, tx, ty, speedSteps, false)
    this.addLog(`Move to (${tx.toFixed(1)}, ${ty.toFixed(1)})`)
    this.startLoop()
    this.emitSnapshot()
    return duration > 0 ? Math.max(0.1, duration / this.speedMultiplier) : 0
  }

  moveToHome(speedSteps = DEFAULT_PRINT_SPEED_STEPS): number {
    const home = this.getHomeCoordinates()
    return this.moveToPoint(home.x, home.y, speedSteps)
  }

  moveRelative(dx: number, dy: number, speedSteps = DEFAULT_PRINT_SPEED_STEPS): number {
    const tx = clamp(this.x + dx, 0, this.geometry.width)
    const ty = clamp(this.y + dy, 0, 5000)
    return this.moveToPoint(tx, ty, speedSteps)
  }

  moveToCorner(corner: DrawingCorner): number {
    const height = this.loadedHeight > 0 ? this.loadedHeight : Math.max(HOME_Y, this.geometry.width)
    const tx = corner[1] === 'l' ? 0 : this.geometry.width
    const ty = corner[0] === 't' ? 0 : height
    return this.moveToPoint(tx, ty)
  }

  // -------------------------------------------------------------------------
  // Belt jog commands (POST /command)
  // -------------------------------------------------------------------------

  handleMotorCommand(command: string, speed = DEFAULT_JOG_SPEED_STEPS) {
    const spd = clamp(speed, 100, 2000)
    const pulseSteps = Math.round(stepsPerMm(this.geometry) * 4)

    switch (command) {
      case 'l-ret':
        this.jogLeftSpeed = -spd
        this.startLoop()
        break
      case 'l-ext':
        this.jogLeftSpeed = spd
        this.startLoop()
        break
      case 'l-0':
        this.jogLeftSpeed = 0
        break
      case 'r-ret':
        this.jogRightSpeed = -spd
        this.startLoop()
        break
      case 'r-ext':
        this.jogRightSpeed = spd
        this.startLoop()
        break
      case 'r-0':
        this.jogRightSpeed = 0
        break
      case 'b-0':
        this.jogLeftSpeed = 0
        this.jogRightSpeed = 0
        break
      case 'l-pulse-ret':
        this.applyBeltStepDelta(-pulseSteps, 0)
        break
      case 'l-pulse-ext':
        this.applyBeltStepDelta(pulseSteps, 0)
        break
      case 'r-pulse-ret':
        this.applyBeltStepDelta(0, -pulseSteps)
        break
      case 'r-pulse-ext':
        this.applyBeltStepDelta(0, pulseSteps)
        break
      default:
        break
    }
    this.emitSnapshot()
  }

  /** Forward kinematics approximation: converts left/right belt lengths back to (x, y, gamma). */
  private applyBeltStepDelta(dLeftSteps: number, dRightSteps: number) {
    const g = this.geometry
    const nextLeftSteps = Math.max(200, this.leftSteps + dLeftSteps)
    const nextRightSteps = Math.max(200, this.rightSteps + dRightSteps)
    const l1_3d = stepsToMm(g, nextLeftSteps)
    const l2_3d = stepsToMm(g, nextRightSteps)
    const l1 = Math.sqrt(Math.max(100, l1_3d * l1_3d - g.midPulleyToWall * g.midPulleyToWall))
    const l2 = Math.sqrt(Math.max(100, l2_3d * l2_3d - g.midPulleyToWall * g.midPulleyToWall))
    // Account for pulley axis offset symmetrically so intersection lands near the pen center.
    const d = Math.max(10, g.topDistance - g.dt)
    const rawX = (d * d + l1 * l1 - l2 * l2) / (2 * d)
    const fySq = l1 * l1 - rawX * rawX
    if (fySq <= 25) return
    const fx = rawX + g.dt / 2
    const fy = Math.sqrt(fySq) + g.dp
    const nextX = clamp(fx - g.offsetX, -g.offsetX + 40, g.topDistance - g.offsetX - 40)
    const nextY = clamp(fy - g.offsetY, -g.offsetY + 60, 5000)

    this.x = nextX
    this.y = nextY
    const solved = beltLengths(g, this.x, this.y, this.gamma)
    this.gamma = solved.gamma
    this.leftSteps = nextLeftSteps
    this.rightSteps = nextRightSteps
    this.leftLoad = solved.leftLoad
    this.rightLoad = solved.rightLoad
  }

  // -------------------------------------------------------------------------
  // Commands, traceFrame, drawRegistrationMarks, drawing execution
  // -------------------------------------------------------------------------

  loadCommands(commandsText: string) {
    this.loadedCommandsText = commandsText
    const lines = commandsText.split('\n')
    this.loadedBounds = drawingBounds(lines)
    this.loadedHeight = parseHeaderHeight(commandsText) || (this.loadedBounds?.maxY ?? 0)
    this.addLog(`Loaded ${lines.length} command lines (${Math.max(1, Math.round(commandsText.length / 1024))} KB)`)
    this.emitSnapshot()
  }

  getLoadedCommands(): string {
    return this.loadedCommandsText
  }

  startTraceFrame(bounds?: { minX: number; minY: number; maxX: number; maxY: number }) {
    if (this.isBusyForNewCommand()) {
      throw new Error('Mural is busy')
    }
    const width = this.geometry.width
    let minX = 0
    let minY = 0
    let maxX = width
    let maxY = this.loadedHeight
    if (bounds) {
      if (
        !Number.isFinite(bounds.minX) ||
        !Number.isFinite(bounds.minY) ||
        !Number.isFinite(bounds.maxX) ||
        !Number.isFinite(bounds.maxY) ||
        bounds.minX < -0.5 ||
        bounds.minY < 0 ||
        bounds.minX > bounds.maxX ||
        bounds.minY > bounds.maxY ||
        bounds.maxX > width + 1
      ) {
        throw new Error('Frame bounds out of range')
      }
      minX = Math.max(0, bounds.minX)
      minY = bounds.minY
      maxX = Math.min(width, bounds.maxX)
      maxY = bounds.maxY
    } else if (maxY <= 0) {
      throw new Error('Cannot trace frame: no drawing loaded')
    }

    const home = this.getHomeCoordinates()
    this.tracing = true
    this.traceKind = 'tracing'
    this.clearQueue()
    this.currentStep = null
    this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0 })

    const pts = [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: minX, y: minY },
      home,
    ]
    let cx = this.x
    let cy = this.y
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i]
      this.enqueueLinearMove(cx, cy, pt.x, pt.y, DEFAULT_MOVE_SPEED_STEPS, false, undefined, i === pts.length - 1)
      cx = pt.x
      cy = pt.y
    }
    this.addLog(`Trace frame (${minX.toFixed(1)}, ${minY.toFixed(1)}) -> (${maxX.toFixed(1)}, ${maxY.toFixed(1)})`)
    this.startLoop()
    this.emitSnapshot()
  }

  startRegistrationMarks(
    bounds: { minX: number; minY: number; maxX: number; maxY: number },
    markLength = 25,
  ) {
    if (this.isBusyForNewCommand()) {
      throw new Error('Mural is busy')
    }
    const width = this.geometry.width
    const minX = Math.max(0, bounds.minX)
    const maxX = Math.min(width, bounds.maxX)
    const minY = Math.max(0, bounds.minY)
    const maxY = bounds.maxY
    const spanX = maxX - minX
    const spanY = maxY - minY
    if (spanX < 10 || spanY < 10) {
      throw new Error('Paper bounds too small for registration marks')
    }
    const arm = clamp(markLength, 5, Math.min(spanX, spanY) / 4)
    const midX = (minX + maxX) / 2
    const midY = (minY + maxY) / 2
    const barHalf = arm * 0.5
    const stem = arm * 0.6

    const strokes: Array<Array<{ x: number; y: number }>> = [
      [{ x: minX, y: minY + arm }, { x: minX, y: minY }, { x: minX + arm, y: minY }],
      [{ x: midX - barHalf, y: minY }, { x: midX + barHalf, y: minY }],
      [{ x: midX, y: minY + stem }, { x: midX, y: minY }],
      [{ x: maxX - arm, y: minY }, { x: maxX, y: minY }, { x: maxX, y: minY + arm }],
      [{ x: maxX, y: midY - barHalf }, { x: maxX, y: midY + barHalf }],
      [{ x: maxX - stem, y: midY }, { x: maxX, y: midY }],
      [{ x: maxX, y: maxY - arm }, { x: maxX, y: maxY }, { x: maxX - arm, y: maxY }],
      [{ x: midX + barHalf, y: maxY }, { x: midX - barHalf, y: maxY }],
      [{ x: midX, y: maxY - stem }, { x: midX, y: maxY }],
      [{ x: minX + arm, y: maxY }, { x: minX, y: maxY }, { x: minX, y: maxY - arm }],
      [{ x: minX, y: midY + barHalf }, { x: minX, y: midY - barHalf }],
      [{ x: minX + stem, y: midY }, { x: minX, y: midY }],
    ]

    this.tracing = true
    this.traceKind = 'marks'
    this.clearQueue()
    this.currentStep = null
    this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0 })

    let cx = this.x
    let cy = this.y
    for (const stroke of strokes) {
      this.enqueueLinearMove(cx, cy, stroke[0].x, stroke[0].y, DEFAULT_MOVE_SPEED_STEPS, false)
      cx = stroke[0].x
      cy = stroke[0].y
      this.queue.push({ kind: 'pen', position: 'down', duration: PEN_ACTION_SEC, elapsed: 0 })
      for (let i = 1; i < stroke.length; i++) {
        this.enqueueLinearMove(cx, cy, stroke[i].x, stroke[i].y, DEFAULT_PRINT_SPEED_STEPS, true)
        cx = stroke[i].x
        cy = stroke[i].y
      }
      this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0 })
    }

    const home = this.getHomeCoordinates()
    this.enqueueLinearMove(cx, cy, home.x, home.y, DEFAULT_MOVE_SPEED_STEPS, false, undefined, true)
    this.addLog(`Printing registration marks (${minX.toFixed(1)}, ${minY.toFixed(1)}) -> (${maxX.toFixed(1)}, ${maxY.toFixed(1)})`)
    this.startLoop()
    this.emitSnapshot()
  }

  stopTrace() {
    if (!this.tracing) return
    this.clearQueue()
    this.currentStep = null
    this.activeInkStroke = null
    const home = this.getHomeCoordinates()
    this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0 })
    this.enqueueLinearMove(this.x, this.y, home.x, home.y, DEFAULT_MOVE_SPEED_STEPS, false, undefined, true)
    this.returningHome = true
    this.addLog('Trace stopped — returning home')
    this.startLoop()
    this.emitSnapshot()
  }

  startDrawing(speed = DEFAULT_PRINT_SPEED_STEPS): { id: number } {
    if (this.isBusyForNewCommand()) {
      throw new Error('Mural is busy')
    }
    if (!this.loadedCommandsText.trim()) {
      throw new Error('No drawing commands uploaded')
    }

    const drawSpeed = clamp(Math.round(speed), 200, 2000)
    const travelSpeed = Math.max(drawSpeed, DEFAULT_MOVE_SPEED_STEPS)
    const lines = this.loadedCommandsText.split('\n')

    this.clearQueue()
    this.currentStep = null
    this.paused = false
    this.returningHome = false

    let cx = this.x
    let cy = this.y
    let penDown = false
    let bodyCmdIndex = 0
    let totalDistance = 0
    let maxY = this.loadedHeight

    for (const raw of lines) {
      const line = raw.trim()
      if (!line || line.startsWith('d') || line.startsWith('h')) continue
      bodyCmdIndex++

      if (line === 'p0') {
        penDown = false
        this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0, commandIndex: bodyCmdIndex })
        continue
      }
      if (line === 'p1') {
        penDown = true
        this.queue.push({ kind: 'pen', position: 'down', duration: PEN_ACTION_SEC, elapsed: 0, commandIndex: bodyCmdIndex })
        continue
      }
      if (line.startsWith('c ')) {
        const curve = parseCurveCommand(line)
        if (!curve) continue
        const p0 = { x: cx, y: cy }
        const arcLen = cubicArcLength(p0, curve.c1, curve.c2, curve.end)
        if (arcLen >= 1e-4) {
          const avgSteps = arcLen * stepsPerMm(this.geometry)
          const duration = Math.max(0.015, avgSteps / (penDown ? drawSpeed : travelSpeed))
          this.queue.push({
            kind: 'curve',
            p0,
            c1: curve.c1,
            c2: curve.c2,
            p3: curve.end,
            duration,
            elapsed: 0,
            penDown,
            distance: arcLen,
            commandIndex: bodyCmdIndex,
          })
          totalDistance += arcLen
        }
        cx = curve.end.x
        cy = curve.end.y
        maxY = Math.max(maxY, cy)
        continue
      }

      const parts = line.split(/\s+/)
      if (parts.length !== 2) continue
      const nx = parseFloat(parts[0])
      const ny = parseFloat(parts[1])
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue
      const tx = clamp(nx, 0, this.geometry.width)
      const ty = Math.max(0, ny)
      const dist = Math.hypot(tx - cx, ty - cy)
      if (dist >= 1e-4) {
        const moveSteps = Math.max(1, dist * stepsPerMm(this.geometry))
        const duration = Math.max(0.008, moveSteps / (penDown ? drawSpeed : travelSpeed))
        this.queue.push({
          kind: 'move',
          x0: cx,
          y0: cy,
          x1: tx,
          y1: ty,
          duration,
          elapsed: 0,
          penDown,
          distance: dist,
          commandIndex: bodyCmdIndex,
        })
        totalDistance += dist
      }
      cx = tx
      cy = ty
      maxY = Math.max(maxY, ty)
    }

    // Lift pen and return home at the end of the drawing.
    const home = this.getHomeCoordinates()
    this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0, commandIndex: bodyCmdIndex })
    this.enqueueLinearMove(cx, cy, home.x, home.y, travelSpeed, false, bodyCmdIndex, true)

    const id = this.nextDrawingId++
    this.runCtx = {
      id,
      speed: drawSpeed,
      totalDistance: Math.max(1, totalDistance),
      doneDistance: 0,
      width: this.geometry.width,
      height: Math.max(maxY, 100),
      commandIndex: 0,
      stopped: false,
      wasPenDownBeforePause: false,
      statusAccum: 0,
    }
    this.addLog(`Started drawing #${id} at ${drawSpeed} steps/s (${this.queue.length} ops)`)
    this.startLoop()
    this.emitSnapshot()
    this.emitCurrentDrawingStatus()
    return { id }
  }

  pauseDrawing(id: number) {
    if (!this.runCtx || this.runCtx.id !== id) {
      throw new Error('No matching drawing is running')
    }
    if (this.paused || this.returningHome) return
    this.paused = true
    this.runCtx.wasPenDownBeforePause = this.penPosition === 'down'
    this.penPosition = 'up'
    this.penAngle = PUSHER_ANGLES.up
    this.activeInkStroke = null
    this.leftSpeed = 0
    this.rightSpeed = 0
    this.addLog(`Paused drawing #${id}`)
    this.emitSnapshot()
    this.emitCurrentDrawingStatus()
  }

  resumeDrawing(id: number) {
    if (!this.runCtx || this.runCtx.id !== id) {
      throw new Error('No matching drawing is running')
    }
    if (!this.paused) return
    this.paused = false
    if (this.runCtx.wasPenDownBeforePause) {
      this.penPosition = 'down'
      this.penAngle = PUSHER_ANGLES.down
    }
    this.addLog(`Resumed drawing #${id}`)
    this.startLoop()
    this.emitSnapshot()
    this.emitCurrentDrawingStatus()
  }

  stopDrawing(id: number) {
    if (!this.runCtx || this.runCtx.id !== id) {
      throw new Error('No matching drawing is running')
    }
    this.runCtx.stopped = true
    this.paused = false
    this.returningHome = true
    this.activeInkStroke = null
    this.clearQueue()
    this.currentStep = null
    this.queue.push({ kind: 'pen', position: 'up', duration: PEN_ACTION_SEC, elapsed: 0, commandIndex: this.runCtx.commandIndex })
    const home = this.getHomeCoordinates()
    this.enqueueLinearMove(this.x, this.y, home.x, home.y, DEFAULT_MOVE_SPEED_STEPS, false, this.runCtx.commandIndex, true)
    this.addLog(`Stopped drawing #${id} — returning home`)
    this.startLoop()
    this.emitSnapshot()
    this.emitCurrentDrawingStatus()
  }

  getDebugInfo(sinceSeq: number, phase: string): FirmwareDebug {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const target =
      this.currentStep?.kind === 'move'
        ? beltLengths(this.geometry, this.currentStep.x1, this.currentStep.y1, this.gamma)
        : null
    return {
      uptimeMs: Math.max(0, Math.round(now - this.createdAt)),
      phase,
      freeHeap: 210_000,
      motion: {
        moving: this.currentStep !== null || this.hasQueuedSteps() || this.jogLeftSpeed !== 0 || this.jogRightSpeed !== 0,
        homed: this.homed,
        x: this.x,
        y: this.y,
        leftPos: Math.round(this.leftSteps),
        leftTarget: Math.round(target ? target.left : this.leftSteps),
        leftSpeed: this.leftSpeed,
        rightPos: Math.round(this.rightSteps),
        rightTarget: Math.round(target ? target.right : this.rightSteps),
        rightSpeed: this.rightSpeed,
      },
      lines: this.logs.filter((l) => l.seq > sinceSeq),
    }
  }

  // -------------------------------------------------------------------------
  // Simulation clock & stepping
  // -------------------------------------------------------------------------

  private startLoop() {
    if (this.rafId !== null || typeof requestAnimationFrame === 'undefined') return
    this.lastFrameMs = performance.now()
    const tick = (now: number) => {
      this.rafId = null
      const dtReal = Math.min(0.1, Math.max(0, (now - this.lastFrameMs) / 1000))
      this.lastFrameMs = now
      this.step(dtReal)
      if (this.needsLoop()) {
        this.rafId = requestAnimationFrame(tick)
      }
    }
    this.rafId = requestAnimationFrame(tick)
  }

  private stopLoop() {
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  private needsLoop(): boolean {
    if (this.jogLeftSpeed !== 0 || this.jogRightSpeed !== 0) return true
    if (this.paused) return false
    return this.currentStep !== null || this.hasQueuedSteps()
  }

  private appendInkPoint(x: number, y: number) {
    if (this.totalInkPoints >= MAX_STROKE_POINTS) return
    if (!this.activeInkStroke) {
      this.activeInkStroke = {
        color: this.penColor,
        widthMm: this.penWidthMm,
        points: [this.x, this.y, x, y],
      }
      this.inkStrokes.push(this.activeInkStroke)
      this.totalInkPoints += 2
      this.inkVersion++
      return
    }
    const pts = this.activeInkStroke.points
    const lx = pts[pts.length - 2]
    const ly = pts[pts.length - 1]
    if (Math.hypot(x - lx, y - ly) < 0.05) return
    pts.push(x, y)
    this.totalInkPoints++
    this.inkVersion++
  }

  private advancePosition(nx: number, ny: number, recordInk: boolean) {
    if (recordInk) {
      this.appendInkPoint(nx, ny)
    } else {
      this.activeInkStroke = null
    }
    this.x = nx
    this.y = ny
  }

  private solveKinematicsAtCurrentPosition(dtElapsed: number) {
    const prevLeft = this.leftSteps
    const prevRight = this.rightSteps
    const solved = beltLengths(this.geometry, this.x, this.y, this.gamma)
    this.gamma = solved.gamma
    this.leftSteps = solved.left
    this.rightSteps = solved.right
    this.leftLoad = solved.leftLoad
    this.rightLoad = solved.rightLoad
    if (dtElapsed > 1e-5) {
      this.leftSpeed = (this.leftSteps - prevLeft) / dtElapsed
      this.rightSpeed = (this.rightSteps - prevRight) / dtElapsed
    }
  }

  private emitCurrentDrawingStatus() {
    const ctx = this.runCtx
    if (!ctx) return
    const progress = ctx.totalDistance > 0 ? Math.min(100, Math.round((ctx.doneDistance / ctx.totalDistance) * 100)) : 0
    this.emitDrawingEvent({
      id: ctx.id,
      progress,
      commandIndex: ctx.commandIndex,
      x: this.x,
      y: this.y,
      penDown: this.penPosition === 'down',
      width: ctx.width,
      height: ctx.height,
      paused: this.paused,
      returningHome: this.returningHome,
    })
  }

  /** Advances the virtual bot simulation by `dtRealSec` seconds (scaled by `speedMultiplier` for queued ops). */
  step(dtRealSec: number) {
    if (dtRealSec <= 0) return

    // Belt jogging runs in real time (not speed-multiplied) so manual jog stays controllable.
    if (this.jogLeftSpeed !== 0 || this.jogRightSpeed !== 0) {
      this.applyBeltStepDelta(this.jogLeftSpeed * dtRealSec, this.jogRightSpeed * dtRealSec)
      this.leftSpeed = this.jogLeftSpeed
      this.rightSpeed = this.jogRightSpeed
      this.emitSnapshot()
      return
    }

    if (this.paused) return

    let remaining = dtRealSec * this.speedMultiplier
    let changed = false
    let positionMoved = false
    let opsBudget = 25_000

    while (remaining > 1e-6 && opsBudget-- > 0) {
      if (!this.currentStep) {
        this.currentStep = this.dequeueStep()
        if (!this.currentStep) break
        if (this.currentStep.kind === 'move' && this.currentStep.returningHome) {
          this.returningHome = true
          this.activeInkStroke = null
        }
      }

      const step = this.currentStep
      const stepLeft = Math.max(0, step.duration - step.elapsed)
      const advance = Math.min(remaining, stepLeft)
      step.elapsed += advance
      remaining -= advance
      changed = true

      const frac = step.duration > 0 ? clamp(step.elapsed / step.duration, 0, 1) : 1

      if (step.kind === 'pen') {
        if (frac >= 1) {
          this.penPosition = step.position
          this.penAngle = PUSHER_ANGLES[step.position]
          if (step.position !== 'down') this.activeInkStroke = null
          if (this.runCtx && step.commandIndex !== undefined) {
            this.runCtx.commandIndex = step.commandIndex
          }
          this.currentStep = null
        }
      } else if (step.kind === 'move') {
        const nx = step.x0 + (step.x1 - step.x0) * frac
        const ny = step.y0 + (step.y1 - step.y0) * frac
        const prevFrac = step.duration > 0 ? clamp((step.elapsed - advance) / step.duration, 0, 1) : 0
        if (this.runCtx && !step.returningHome) {
          this.runCtx.doneDistance += step.distance * (frac - prevFrac)
        }
        this.advancePosition(nx, ny, step.penDown)
        positionMoved = true
        if (frac >= 1) {
          if (this.runCtx && step.commandIndex !== undefined) {
            this.runCtx.commandIndex = step.commandIndex
          }
          this.currentStep = null
        }
      } else if (step.kind === 'curve') {
        const prevFrac = step.duration > 0 ? clamp((step.elapsed - advance) / step.duration, 0, 1) : 0
        if (this.runCtx) {
          this.runCtx.doneDistance += step.distance * (frac - prevFrac)
        }
        // Sample intermediate curve points when fast-forwarding so curves look smooth in ink!
        if (step.penDown && frac - prevFrac > 0.08) {
          const sub = Math.min(16, Math.ceil((frac - prevFrac) / 0.06))
          for (let s = 1; s < sub; s++) {
            const st = prevFrac + ((frac - prevFrac) * s) / sub
            const mid = evalCubic(step.p0, step.c1, step.c2, step.p3, st)
            this.appendInkPoint(mid.x, mid.y)
          }
        }
        const pt = evalCubic(step.p0, step.c1, step.c2, step.p3, frac)
        this.advancePosition(pt.x, pt.y, step.penDown)
        positionMoved = true
        if (frac >= 1) {
          if (this.runCtx && step.commandIndex !== undefined) {
            this.runCtx.commandIndex = step.commandIndex
          }
          this.currentStep = null
        }
      }
    }

    if (positionMoved) {
      this.solveKinematicsAtCurrentPosition(Math.max(dtRealSec * this.speedMultiplier, 1e-4))
    }

    // Queue finished?
    if (!this.currentStep && !this.hasQueuedSteps()) {
      this.leftSpeed = 0
      this.rightSpeed = 0
      this.activeInkStroke = null

      if (this.tracing) {
        this.tracing = false
        this.returningHome = false
        this.addLog('Trace complete — back at home')
        changed = true
      }

      if (this.runCtx) {
        const finished = this.runCtx
        this.runCtx = null
        this.paused = false
        this.returningHome = false
        const end: DrawingEnd = {
          id: finished.id,
          stopped: finished.stopped,
          atHome: true,
        }
        this.lastDrawing = end
        this.addLog(finished.stopped ? `Drawing #${finished.id} stopped at home` : `Drawing #${finished.id} finished at home`)
        this.emitSnapshot()
        this.emitDrawingEvent({ done: true, ...end })
        return
      }
    }

    if (this.runCtx) {
      this.runCtx.statusAccum += dtRealSec
      if (this.runCtx.statusAccum >= STATUS_INTERVAL_SEC) {
        this.runCtx.statusAccum = 0
        this.emitCurrentDrawingStatus()
      }
    }

    if (changed) {
      this.emitSnapshot()
    }
  }
}

export const virtualBot = new VirtualBot()
