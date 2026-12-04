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
  /** 'lift' on a board with the horn-lift pen mechanism (MKS DLC32 variant). Not sent by other boards. */
  penMode?: 'lift'
  /** Horn lift: servo angle of the stop of the pen holder. -1 when not found yet. */
  penStop?: number
  /** Horn lift: the servo angle now. */
  penAngle?: number
}

/** fit: a fixed servo angle to push the horn on. It needs no stop. */
export type PenPosition = 'up' | 'load' | 'down' | 'fit'

/** Top left, top right, bottom left, bottom right */
export type DrawingCorner = 'tl' | 'tr' | 'bl' | 'br'


/** Internal UI phase — extends backend phases with SVG pipeline sub-states */
export type UiPhase =
  | 'loading'
  | Phase
  | 'InputSelect'
  | 'LibraryEntry'
  | 'RasterSelect'
  | 'ChooseRenderer'
  | 'DrawingPreview'
  | 'UploadProgress'
  | 'DrawingBegan'

export type InfillDensity = 0 | 1 | 2 | 3 | 4

export interface RenderResult {
  commands: string[]
  svgJson: string
  distance: number
  drawDistance: number
  penLiftCount: number
  /** Zig-zag only: how far the print is from the image, 0 (equal) to 1. */
  toneError?: number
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
  type: 'progress' | 'log' | 'vectorizer' | 'renderer'
  payload: unknown
}
