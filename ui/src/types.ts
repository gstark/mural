export type Phase =
  | 'RetractBelts'
  | 'SetTopDistance'
  | 'ExtendToHome'
  | 'PenCalibration'
  | 'SvgSelect'
  | 'BeginDrawing'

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
  startedHoming?: boolean
  homed?: boolean
  freeKb?: number
  /** Saved on the board, survives a restart. -1 when never set. */
  savedTopDistance?: number
  /** Servo angle saved on the board, survives a restart. -1 when never set. */
  savedPenDistance?: number
}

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
}

export interface WorkerMessage {
  type: 'status' | 'log' | 'vectorizer' | 'renderer'
  payload: unknown
}
