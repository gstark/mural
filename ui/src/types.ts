import type { PenSpec } from './penWidth'

export type Phase =
  | 'RetractBelts'
  | 'SetTopDistance'
  | 'ExtendToHome'
  | 'PenCalibration'
  | 'SvgSelect'
  | 'BeginDrawing'

/** How a drawing ended. */
export interface DrawingEnd {
  /** Board-issued ID of the drawing. */
  id: number
  /** The drawing did not finish: someone stopped it, or Mural could not make a move. */
  stopped: boolean
  /** False when the move to the home position failed. */
  atHome: boolean
  /** Why Mural could not make a move. Absent when every move worked, after a finish or a stop. */
  error?: string
}

export interface BackendState {
  phase: Phase
  topDistance?: number
  pulleyDiameter?: number
  safeWidth?: number
  safeXFraction: number
  safeYFraction: number
  homeX?: number
  homeY?: number
  moving?: boolean
  /** Mural is tracing the drawing frame with the pen up. */
  tracing?: boolean
  startedHoming?: boolean
  homed?: boolean
  /** True when drawing commands have already been uploaded and verified on the board. */
  commandsReady?: boolean
  /** The Home button runs: the board is at RetractBelts or ExtendToHome, and goes back to this step. */
  homingReturn?: Phase
  /** A drawing runs. The board then only reports, see drawingStatus.ts. */
  drawing?: boolean
  /** Board-issued ID of the drawing that runs. Absent when no drawing runs. */
  drawingId?: number
  /** How the last drawing ended, while no drawing runs. Absent before the first drawing. */
  lastDrawing?: DrawingEnd
  freeKb?: number
  /** No SD card: the drawing goes to RAM. Only a small drawing fits, and a restart erases it. */
  commandsInRam?: boolean
  /** Saved on the board, survives a restart. -1 when never set. */
  savedTopDistance?: number
  /** Servo angle saved on the board, survives a restart. -1 when never set. */
  savedPenDistance?: number
  /** The pen is fixed and a servo pusher lifts the bot. There is no pen calibration. */
  pusherPen?: boolean
}

/** Pusher pen positions: up (bot off wall), insert (toes level with pen tip), down (draw). */
export type PenPosition = 'up' | 'insert' | 'down'

/** Top left, top right, bottom left, bottom right */
export type DrawingCorner = 'tl' | 'tr' | 'bl' | 'br'


/** Internal UI phase — extends backend phases with SVG pipeline sub-states */
export type UiPhase =
  | 'loading'
  | Phase
  | 'DrawingSurface'
  | 'InputSelect'
  | 'PaperValidate'
  | 'LibraryEntry'
  | 'RasterSelect'
  | 'ChooseRenderer'
  | 'DrawingPreview'
  | 'UploadProgress'
  | 'DrawingBegan'

export type InfillDensity = 0 | 1 | 2 | 3 | 4

export interface PrintScoreBreakdown {
  total: number
  toneFar: number
  toneNear: number
  ssim: number
  stripe: number
  highlight: number
  soak: number
  maxDose: number
  soakFraction: number
  colorError?: number
}

export type RenderLayerRole = 'wash' | 'color' | 'shadow' | 'detail' | 'accent' | 'mono'

export interface RenderLayer {
  id: string
  passIndex: number
  pen: PenSpec
  role: RenderLayerRole
  commands: string[]
  distance: number
  drawDistance: number
  penLiftCount: number
  commandBytes: number
  strokeCount: number
  exceedsByteLimit: boolean
}

export interface RenderResult {
  commands: string[]
  svgJson: string
  distance: number
  drawDistance: number
  penLiftCount: number
  /** Ordered per-pen passes for multi-color / mixed-tip drawings. */
  layers?: RenderLayer[]
  /** Zig-zag / Copperplate: composite perceptual error, 0 (equal) to 1. */
  toneError?: number
  /** Zig-zag / Copperplate: detailed multi-scale perceptual score breakdown. */
  scoreBreakdown?: PrintScoreBreakdown
  /** Exact serialized byte size of commands.join('\n'). */
  commandBytes?: number
  /** True when the ESP32 byte limit forced a wider minimum half-wave. */
  byteLimited?: boolean
  /** True when the output still exceeds the storage byte budget after retries. */
  exceedsByteLimit?: boolean
}

/** Where a render is. The worker counts its steps (step and steps are 0 for a step of the page),
 *  and fraction is the part of the step that is done, or null when the step cannot count its work. */
export interface RenderProgress {
  label: string
  step: number
  steps: number
  fraction: number | null
}

export interface WorkerMessage {
  type: 'progress' | 'log' | 'vectorizer' | 'renderer' | 'optimizeProgress' | 'optimizeResult' | 'commandPreview' | 'previewError'
  payload: unknown
}
