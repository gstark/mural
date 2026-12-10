import type { Phase, UiPhase } from './types'

// One route per screen. The board's phase decides which step the UI may show.
export const ROUTES: Record<Exclude<UiPhase, 'loading'>, string> = {
  SetTopDistance: '/distance',
  DrawingSurface: '/surface',
  RetractBelts: '/belts',
  ExtendToHome: '/home',
  InputSelect: '/drawing',
  PaperValidate: '/drawing/paper',
  LibraryEntry: '/drawing/saved',
  SvgSelect: '/drawing/svg',
  RasterSelect: '/drawing/image',
  ChooseRenderer: '/drawing/style',
  DrawingPreview: '/drawing/preview',
  UploadProgress: '/drawing/upload',
  PenCalibration: '/pen',
  BeginDrawing: '/draw',
  DrawingBegan: '/draw/started',
}

export type StepKey = 'distance' | 'surface' | 'belts' | 'home' | 'drawing' | 'pen' | 'draw'

export const STEPS: { key: StepKey; name: string }[] = [
  { key: 'distance', name: 'Distance' },
  { key: 'surface', name: 'Surface' },
  { key: 'belts', name: 'Belts' },
  { key: 'home', name: 'Home' },
  { key: 'drawing', name: 'Drawing' },
  { key: 'pen', name: 'Pen' },
  { key: 'draw', name: 'Draw' },
]

export function stepOf(phase: UiPhase): StepKey | null {
  switch (phase) {
    case 'SetTopDistance':
      return 'distance'
    case 'DrawingSurface':
      return 'surface'
    case 'RetractBelts':
      return 'belts'
    case 'ExtendToHome':
      return 'home'
    case 'PenCalibration':
      return 'pen'
    case 'BeginDrawing':
    case 'DrawingBegan':
      return 'draw'
    case 'loading':
      return null
    default:
      return 'drawing'
  }
}

/** The screen the board's phase starts on. SvgSelect is the board's "pick a drawing" phase.
 *  drawing: a drawing runs, so the step starts on the status screen. */
export function entryPhase(phase: Phase, drawing = false): UiPhase {
  if (phase === 'BeginDrawing' && drawing) return 'DrawingBegan'
  return phase === 'SvgSelect' ? 'InputSelect' : phase
}

export function phaseForPath(path: string): UiPhase | null {
  const hit = Object.entries(ROUTES).find(([, route]) => route === path)
  return hit ? (hit[0] as UiPhase) : null
}
