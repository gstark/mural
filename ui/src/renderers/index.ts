import type { BackendState, InfillDensity, RenderProgress, RenderResult } from '../types'
import type { SvgState } from '../svgControl'
import type { RasterImageState } from '../rasterControl'
import type { PenSpec } from '../penWidth'
import type { PenKitConfig } from '../penKit'
import type { PaperLayout } from '../paper'

export type RendererParamValue = number | boolean | string

export type RendererParamLeaf =
  | {
      type: 'slider'
      id: string
      label: string
      min: number
      max: number
      step: number
      default: number
      disabledWhen?: { id: string; value: RendererParamValue }
    }
  | { type: 'checkbox'; id: string; label: string; default: boolean; disabledWhen?: { id: string; value: RendererParamValue } }
  | {
      type: 'select'
      id: string
      label: string
      options: { value: string; label: string }[]
      default: string
    }

export type RendererParam =
  | RendererParamLeaf
  | { type: 'row'; items: RendererParamLeaf[] }

export interface ExecuteOpts {
  svgState?: SvgState
  imageState?: RasterImageState
  params: Record<string, RendererParamValue>
  /** Width of the line that the pen draws [mm], from the preview screen. */
  penWidthMm: number
  /** Full physical pen specification (style, tip width, chisel nib, surface absorbency). */
  penSpec?: PenSpec
  /** Multi-pen / color kit configuration for color-capable renderers. */
  penKit?: PenKitConfig
  /** Active Paper-mode layout when printing on paper (null on full wall). */
  paperLayout?: PaperLayout | null
  backendState: BackendState
  onProgress: (progress: RenderProgress) => void
  worker: Worker
}

export interface RendererDefinition {
  id: string
  label: string
  description?: string
  inputType: 'svg' | 'raster'
  params: RendererParam[]
  /** The render depends on the pen width, so a new pen width needs a new render. */
  usesPenWidth?: boolean
  /** Renderer can plan multi-color / mixed-tip passes from the Pen Kit. */
  supportsMultiPen?: boolean
  execute(opts: ExecuteOpts): Promise<RenderResult>
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Compute where the image content actually lives within the canvas (mm),
 * accounting for any pan/zoom/crop the user applied.
 * heightMm is derived from imageData pixel height to account for canvas expansion
 * when the image is shifted down (t[5] > 0).
 */
export function computeImageBoundsMm(imageState: RasterImageState, imageData: ImageData) {
  const t = imageState.transform
  const W = imageState.width
  const H = imageState.height
  const heightMm = imageData.height * (H / imageState.naturalHeight)
  return {
    heightMm,
    imageLeft: Math.max(0, t[4] * W),
    imageTop: Math.max(0, t[5] * H),
    imageRight: Math.min(W, (t[4] + t[0]) * W),
    imageBottom: Math.min(heightMm, (t[5] + t[3]) * H),
  }
}

export function getInfillDensity(params: Record<string, RendererParamValue>): InfillDensity {
  const v = Number(params['infillDensity'] ?? 0)
  if (v === 0 || v === 1 || v === 2 || v === 3 || v === 4) return v
  throw new Error('Invalid infill density')
}

/** Resolves when the browser has drawn the page, or after 100 ms in a tab that does not draw. */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 100)
    requestAnimationFrame(() =>
      setTimeout(() => {
        clearTimeout(timer)
        resolve()
      }, 0),
    )
  })
}

/** Reports a step that runs on the page itself. The page cannot draw during such a step, so this
 *  waits until the label is on the screen. */
export async function pageStep(onProgress: (progress: RenderProgress) => void, label: string): Promise<void> {
  onProgress({ label, step: 0, steps: 0, fraction: null })
  await nextPaint()
}

export function listenForRendererResult(
  worker: Worker,
  onProgress: (progress: RenderProgress) => void,
): Promise<RenderResult> {
  return new Promise((resolve, reject) => {
    worker.onmessage = (e: MessageEvent) => {
      const { type, payload } = e.data as { type: string; payload: unknown }
      if (type === 'progress') onProgress(payload as RenderProgress)
      else if (type === 'renderer') resolve(payload as RenderResult)
      else if (type === 'log') console.log(`Worker: ${payload}`)
    }
    worker.onerror = (e) => reject(e)
  })
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

import { pathTracingRenderer } from './pathTracing'
import { outlineTraceRenderer } from './outlineTrace'
import { rasterZigZagRenderer } from './rasterZigZag'
import { copperplateFlowRenderer } from './copperplateFlow'
import { finiteCurveRenderer } from './finiteCurve'
import { spiralRenderer, hatchRenderer, edgesRenderer, contoursRenderer } from './rasterStyles'

export const RENDERERS: RendererDefinition[] = [
  pathTracingRenderer,
  outlineTraceRenderer,
  rasterZigZagRenderer,
  copperplateFlowRenderer,
  finiteCurveRenderer,
  spiralRenderer,
  hatchRenderer,
  edgesRenderer,
  contoursRenderer,
]

export function getRenderersByInputType(type: 'svg' | 'raster'): RendererDefinition[] {
  return RENDERERS.filter((r) => r.inputType === type)
}
