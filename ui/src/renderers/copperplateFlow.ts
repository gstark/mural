import { rasterizeImage } from '../rasterControl'
import { enabledKitPenSpecs } from '../penKit'
import {
  computeImageBoundsMm,
  listenForRendererResult,
  pageStep,
  type ExecuteOpts,
  type RendererDefinition,
  type RendererParam,
} from './index'
import { toneFromParams } from './tone'

const COPPERPLATE_TONE_PARAMS: RendererParam[] = [
  { type: 'row', items: [
    { type: 'slider', id: 'brightness', label: 'Brightness', min: -100, max: 100, step: 5, default: 0 },
    { type: 'slider', id: 'contrast', label: 'Contrast', min: -100, max: 100, step: 5, default: 0 },
  ]},
  { type: 'row', items: [
    { type: 'slider', id: 'blackPoint', label: 'Black Point', min: 0, max: 90, step: 5, default: 5 },
    { type: 'slider', id: 'whitePoint', label: 'White Point', min: 10, max: 100, step: 5, default: 90 },
    { type: 'slider', id: 'gamma', label: 'Gamma', min: 0.3, max: 3, step: 0.1, default: 0.9 },
  ]},
]

async function execute({
  imageState,
  params,
  penWidthMm,
  penSpec,
  penKit,
  paperLayout,
  backendState,
  onProgress,
  worker,
}: ExecuteOpts) {
  if (!imageState) throw new Error('copperplateFlow requires imageState')
  await pageStep(onProgress, 'Loading image')
  const imageData = await rasterizeImage(imageState)
  const resultPromise = listenForRendererResult(worker, onProgress)

  const rawBounds = computeImageBoundsMm(imageState, imageData)
  const heightMm = rawBounds.heightMm
  const imageLeft = paperLayout ? Math.max(0, Math.min(paperLayout.canvasWidth, rawBounds.imageLeft)) : rawBounds.imageLeft
  const imageTop = paperLayout ? Math.max(0, Math.min(paperLayout.canvasHeight, rawBounds.imageTop)) : rawBounds.imageTop
  const imageRight = paperLayout ? Math.max(imageLeft, Math.min(paperLayout.canvasWidth, rawBounds.imageRight)) : rawBounds.imageRight
  const imageBottom = paperLayout ? Math.max(imageTop, Math.min(paperLayout.canvasHeight, rawBounds.imageBottom)) : rawBounds.imageBottom
  const maxBytes = Math.round((backendState.freeKb ?? 2600) * 1024 * 0.94)

  const num = (id: string, fallback: number) => Number(params[id] ?? fallback)
  const surface = penSpec?.surface ?? 'paper'
  const kitSpecs = penKit?.multiPenEnabled ? enabledKitPenSpecs(penKit, surface) : []
  const useMultiPen = Boolean(penKit?.multiPenEnabled && kitSpecs.length > 0)

  worker.postMessage(
    {
      type: 'renderCopperplateFlow',
      imageData,
      widthMm: imageState.width,
      heightMm,
      homeX: backendState.homeX ?? 0,
      homeY: backendState.homeY ?? 0,
      ...toneFromParams(params),
      detailBoost: num('detailBoost', 0.22),
      densityScale: num('densityScale', 1.2),
      flowSmoothness: num('flowSmoothness', 1.0),
      backgroundAngleDeg: num('backgroundAngleDeg', -30),
      protectHighlights: Boolean(params['protectHighlights'] ?? true),
      plateBorder: Boolean(params['plateBorder'] ?? false),
      penWidthMm: penSpec?.tipWidthMm ?? penWidthMm,
      penSpec,
      ...(useMultiPen
        ? {
            penSpecs: kitSpecs,
            penSelectionMode: penKit!.selectionMode,
            maxPens: penKit!.maxPens,
            colorSaturation: penKit!.colorSaturation,
          }
        : {}),
      maxBytes,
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

export const copperplateFlowRenderer: RendererDefinition = {
  id: 'copperplateFlow',
  label: 'Copperplate Flow',
  description: 'Contour-following engraved lines with optional multi-color and mixed-tip passes',
  inputType: 'raster',
  params: [
    { type: 'row', items: [
      { type: 'slider', id: 'densityScale', label: 'Line Density', min: 0.6, max: 1.5, step: 0.05, default: 1.2 },
      { type: 'slider', id: 'flowSmoothness', label: 'Flow Smoothness', min: 0.5, max: 2.0, step: 0.1, default: 1.0 },
    ]},
    { type: 'row', items: [
      { type: 'slider', id: 'detailBoost', label: 'Edge Detail Boost', min: 0, max: 0.5, step: 0.02, default: 0.22 },
      { type: 'slider', id: 'backgroundAngleDeg', label: 'Background Sweep (°)', min: -90, max: 90, step: 15, default: -30 },
    ]},
    ...COPPERPLATE_TONE_PARAMS,
    { type: 'row', items: [
      { type: 'checkbox', id: 'protectHighlights', label: 'Protect Specular Glints', default: true },
      { type: 'checkbox', id: 'plateBorder', label: 'Archival Frame Border', default: false },
    ]},
  ],
  usesPenWidth: true,
  supportsMultiPen: true,
  execute,
}
