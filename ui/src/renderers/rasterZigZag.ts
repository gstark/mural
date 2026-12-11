import { rasterizeImage } from '../rasterControl'
import { computeImageBoundsMm, listenForRendererResult, pageStep, type ExecuteOpts, type RendererDefinition, type RendererParamValue } from './index'
import { TONE_PARAMS, toneFromParams } from './tone'

/** Migrates legacy saved zig-zag params (amplitude in mm, missing new fields) cleanly. */
export function normalizeZigZagParams(raw: Record<string, RendererParamValue>): Record<string, RendererParamValue> {
  const lineSpacing = Math.max(1, Math.min(20, Number(raw['lineSpacing'] ?? 5)))
  const rawMod = String(raw['modulation'] ?? 'hybrid')
  const modulation = rawMod === 'amplitude' || rawMod === 'frequency' || rawMod === 'hybrid' ? rawMod : 'hybrid'
  const maxAmplitudeRatio =
    raw['maxAmplitudeRatio'] !== undefined
      ? Math.max(0.35, Math.min(0.95, Number(raw['maxAmplitudeRatio'])))
      : raw['amplitude'] !== undefined
        ? Math.max(0.35, Math.min(0.95, Math.round((Number(raw['amplitude']) / lineSpacing) * 20) / 20))
        : 0.75

  return {
    ...raw,
    modulation,
    lineSpacing,
    maxAmplitudeRatio,
    minPitchScale: Math.max(0.8, Math.min(2.2, Number(raw['minPitchScale'] ?? 1.0))),
    detailBoost: Math.max(0, Math.min(0.6, Number(raw['detailBoost'] ?? 0.15))),
    whiteLiftThreshold: Math.max(0.01, Math.min(0.2, Number(raw['whiteLiftThreshold'] ?? 0.06))),
  }
}

async function execute({ imageState, params, penWidthMm, penSpec, paperLayout, backendState, onProgress, worker }: ExecuteOpts) {
  if (!imageState) throw new Error('rasterZigZag requires imageState')
  await pageStep(onProgress, 'Loading image')
  const imageData = await rasterizeImage(imageState)
  const resultPromise = listenForRendererResult(worker, onProgress)

  const rawBounds = computeImageBoundsMm(imageState, imageData)
  const heightMm = rawBounds.heightMm
  // In Paper mode, clip bounds to the printable paper rectangle before generating strokes so
  // off-paper strokes aren't generated or counted against byte/time budgets.
  const imageLeft = paperLayout ? Math.max(0, Math.min(paperLayout.canvasWidth, rawBounds.imageLeft)) : rawBounds.imageLeft
  const imageTop = paperLayout ? Math.max(0, Math.min(paperLayout.canvasHeight, rawBounds.imageTop)) : rawBounds.imageTop
  const imageRight = paperLayout ? Math.max(imageLeft, Math.min(paperLayout.canvasWidth, rawBounds.imageRight)) : rawBounds.imageRight
  const imageBottom = paperLayout ? Math.max(imageTop, Math.min(paperLayout.canvasHeight, rawBounds.imageBottom)) : rawBounds.imageBottom
  const normalized = normalizeZigZagParams(params)
  const lineSpacing = Number(normalized['lineSpacing'])
  const maxAmplitudeRatio = Number(normalized['maxAmplitudeRatio'])
  // Both Wall and Paper mode use the same 6% safety headroom; Paper-mode coordinate growth
  // is measured directly inside the worker via paperOffsetX/paperOffsetY.
  const maxBytes = Math.round((backendState.freeKb ?? 2600) * 1024 * 0.94)

  worker.postMessage(
    {
      type: 'renderRasterZigZag',
      imageData,
      widthMm: imageState.width,
      heightMm,
      homeX: backendState.homeX ?? 0,
      homeY: backendState.homeY ?? 0,
      lineSpacing,
      amplitude: lineSpacing * maxAmplitudeRatio,
      maxAmplitudeRatio,
      minPitchScale: Number(normalized['minPitchScale']),
      ...toneFromParams(normalized),
      detailBoost: Number(normalized['detailBoost']),
      angle: Number(normalized['angle'] ?? 0),
      continuousPath: Boolean(normalized['continuousPath'] ?? true),
      liftOnBackground: Boolean(normalized['liftOnBackground'] ?? true),
      whiteLiftThreshold: Number(normalized['whiteLiftThreshold']),
      modulation: normalized['modulation'] as 'hybrid' | 'amplitude' | 'frequency',
      matchTones: Boolean(normalized['matchTones'] ?? true),
      penWidthMm: penSpec?.tipWidthMm ?? penWidthMm,
      penSpec,
      maxBytes,
      paperOffsetX: paperLayout?.canvasLeft,
      paperOffsetY: paperLayout?.canvasTop,
      paperCanvasWidth: paperLayout?.canvasWidth,
      paperCanvasHeight: paperLayout?.canvasHeight,
      skipSvgJson: true,
      imageLeft,
      imageTop,
      imageRight,
      imageBottom,
    },
    [imageData.data.buffer],
  )
  return resultPromise
}

export const rasterZigZagRenderer: RendererDefinition = {
  id: 'rasterZigZag',
  label: 'Raster Zig-Zag',
  description: 'Pen-aware zig-zag halftoning with coupled amplitude + pitch modulation and asymmetric half-band detail',
  inputType: 'raster',
  params: [
    {
      type: 'select',
      id: 'modulation',
      label: 'Modulation',
      options: [
        { value: 'hybrid', label: 'Hybrid (Auto AM + FM — best quality)' },
        { value: 'amplitude', label: 'Pen-scaled Amplitude (AM)' },
        { value: 'frequency', label: 'Pen-scaled Frequency (FM)' },
      ],
      default: 'hybrid',
    },
    { type: 'row', items: [
      { type: 'slider', id: 'lineSpacing', label: 'Line Spacing (mm)', min: 1, max: 20, step: 0.5, default: 5 },
      { type: 'slider', id: 'maxAmplitudeRatio', label: 'Max Amplitude (× spacing)', min: 0.35, max: 0.95, step: 0.05, default: 0.75 },
    ]},
    { type: 'row', items: [
      { type: 'slider', id: 'minPitchScale', label: 'Min Pitch Density', min: 0.8, max: 2.2, step: 0.05, default: 1.0 },
      { type: 'slider', id: 'detailBoost', label: 'Edge Detail Boost', min: 0, max: 0.6, step: 0.05, default: 0.15 },
    ]},
    ...TONE_PARAMS,
    { type: 'row', items: [
      { type: 'slider', id: 'angle', label: 'Scan Angle (°)', min: -90, max: 90, step: 15, default: 0 },
      { type: 'slider', id: 'whiteLiftThreshold', label: 'Highlight Lift Cutoff', min: 0.01, max: 0.2, step: 0.01, default: 0.06, disabledWhen: { id: 'liftOnBackground', value: false } },
    ]},
    { type: 'row', items: [
      { type: 'checkbox', id: 'liftOnBackground', label: 'Lift On Highlights / Background', default: true },
      { type: 'checkbox', id: 'continuousPath', label: 'Link Scan Lines', default: true },
    ]},
    { type: 'checkbox', id: 'matchTones', label: 'Physics Tone Calibration (matches pen tip & style)', default: true },
  ],
  usesPenWidth: true,
  execute,
}
