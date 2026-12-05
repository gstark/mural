import { rasterizeImage } from '../rasterControl'
import {
  computeImageBoundsMm,
  listenForRendererResult,
  pageStep,
  type ExecuteOpts,
  type RendererDefinition,
  type RendererParam,
  type RendererParamValue,
} from './index'
import { TONE_PARAMS, toneFromParams } from './tone'

type Params = Record<string, RendererParamValue>

/** The photo styles that the worker makes from strokes. See worker/src/rasterStyles.ts. */
function styleExecutor(options: (params: Params) => Record<string, RendererParamValue>) {
  return async function execute({ imageState, params, backendState, onProgress, worker }: ExecuteOpts) {
    if (!imageState) throw new Error('This renderer requires imageState')
    await pageStep(onProgress, 'Loading image')
    const imageData = await rasterizeImage(imageState)
    const resultPromise = listenForRendererResult(worker, onProgress)
    const { heightMm } = computeImageBoundsMm(imageState, imageData)
    worker.postMessage(
      {
        type: 'renderRasterStyle',
        imageData,
        widthMm: imageState.width,
        heightMm,
        homeX: backendState.homeX ?? 0,
        homeY: backendState.homeY ?? 0,
        tone: toneFromParams(params),
        options: options(params),
      },
      [imageData.data.buffer],
    )
    return resultPromise
  }
}

const num = (params: Params, id: string, fallback: number) => Number(params[id] ?? fallback)

const HATCH_PARAMS: RendererParam[] = [
  { type: 'row', items: [
    { type: 'slider', id: 'spacing', label: 'Spacing (mm)', min: 2, max: 12, step: 0.5, default: 4 },
    { type: 'slider', id: 'layers', label: 'Layers', min: 1, max: 4, step: 1, default: 4 },
    { type: 'slider', id: 'joinGap', label: 'Join Gaps (mm)', min: 0, max: 20, step: 1, default: 6 },
  ]},
]

export const spiralRenderer: RendererDefinition = {
  id: 'spiral',
  label: 'Squiggle Spiral',
  description: 'One spiral from the center out. Darker areas get taller zig-zags',
  inputType: 'raster',
  params: [
    { type: 'row', items: [
      { type: 'slider', id: 'spacing', label: 'Spacing (mm)', min: 2, max: 15, step: 0.5, default: 5 },
      { type: 'slider', id: 'amplitude', label: 'Amplitude (mm)', min: 0.5, max: 7, step: 0.1, default: 2.2 },
    ]},
    { type: 'checkbox', id: 'autoCenter', label: 'Center On Subject', default: true },
    { type: 'row', items: [
      { type: 'slider', id: 'centerX', label: 'Center X (%)', min: 0, max: 100, step: 1, default: 50, disabledWhen: { id: 'autoCenter', value: true } },
      { type: 'slider', id: 'centerY', label: 'Center Y (%)', min: 0, max: 100, step: 1, default: 50, disabledWhen: { id: 'autoCenter', value: true } },
    ]},
    ...TONE_PARAMS,
  ],
  execute: styleExecutor((p) => ({
    style: 'spiral',
    spacing: num(p, 'spacing', 5),
    amplitude: num(p, 'amplitude', 2.2),
    autoCenter: Boolean(p['autoCenter'] ?? true),
    centerX: num(p, 'centerX', 50) / 100,
    centerY: num(p, 'centerY', 50) / 100,
  })),
}

export const hatchRenderer: RendererDefinition = {
  id: 'hatch',
  label: 'Tonal Hatching',
  description: 'Straight lines in layers. Each darker tone adds a layer at a new angle',
  inputType: 'raster',
  params: [...HATCH_PARAMS, ...TONE_PARAMS],
  execute: styleExecutor((p) => ({
    style: 'hatch',
    spacing: num(p, 'spacing', 4),
    layers: num(p, 'layers', 4),
    joinGap: num(p, 'joinGap', 6),
  })),
}

export const edgesRenderer: RendererDefinition = {
  id: 'edges',
  label: 'Edges + Hatching',
  description: 'Outlines like a sketch, with hatching for the dark areas',
  inputType: 'raster',
  params: [
    { type: 'row', items: [
      { type: 'slider', id: 'edgeThreshold', label: 'Edge Threshold', min: 1, max: 30, step: 1, default: 5 },
      { type: 'slider', id: 'edgeSmoothing', label: 'Edge Smoothing (mm)', min: 0.5, max: 4, step: 0.25, default: 1 },
      { type: 'slider', id: 'minEdgeLength', label: 'Shortest Edge (mm)', min: 2, max: 40, step: 1, default: 8 },
    ]},
    { type: 'row', items: [
      { type: 'slider', id: 'spacing', label: 'Spacing (mm)', min: 2, max: 12, step: 0.5, default: 5 },
      { type: 'slider', id: 'layers', label: 'Hatch Layers', min: 0, max: 4, step: 1, default: 3 },
      { type: 'slider', id: 'joinGap', label: 'Join Gaps (mm)', min: 0, max: 20, step: 1, default: 7 },
    ]},
    ...TONE_PARAMS,
  ],
  execute: styleExecutor((p) => ({
    style: 'edges',
    // The slider is in hundredths of darkness per mm.
    edgeThreshold: num(p, 'edgeThreshold', 5) / 100,
    edgeSmoothing: num(p, 'edgeSmoothing', 1),
    minEdgeLength: num(p, 'minEdgeLength', 8),
    spacing: num(p, 'spacing', 5),
    layers: num(p, 'layers', 3),
    joinGap: num(p, 'joinGap', 7),
  })),
}

export const contoursRenderer: RendererDefinition = {
  id: 'contours',
  label: 'Contour Lines',
  description: 'Lines of equal darkness, like a topographic map',
  inputType: 'raster',
  params: [
    { type: 'row', items: [
      { type: 'slider', id: 'levels', label: 'Levels', min: 2, max: 16, step: 1, default: 8 },
      { type: 'slider', id: 'smoothing', label: 'Smoothing (mm)', min: 0.5, max: 8, step: 0.5, default: 2.5 },
      { type: 'slider', id: 'minLength', label: 'Shortest Line (mm)', min: 2, max: 50, step: 1, default: 10 },
    ]},
    ...TONE_PARAMS,
  ],
  execute: styleExecutor((p) => ({
    style: 'contours',
    levels: num(p, 'levels', 8),
    smoothing: num(p, 'smoothing', 2.5),
    minLength: num(p, 'minLength', 10),
  })),
}
