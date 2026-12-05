import { rasterizeImage } from '../rasterControl'
import { computeImageBoundsMm, listenForRendererResult, pageStep, type ExecuteOpts, type RendererDefinition } from './index'
import { TONE_PARAMS, toneFromParams } from './tone'

async function execute({ imageState, params, penWidthMm, backendState, onProgress, worker }: ExecuteOpts) {
  if (!imageState) throw new Error('rasterZigZag requires imageState')
  await pageStep(onProgress, 'Loading image')
  const imageData = await rasterizeImage(imageState)
  const resultPromise = listenForRendererResult(worker, onProgress)

  const { heightMm, imageLeft, imageTop, imageRight, imageBottom } = computeImageBoundsMm(imageState, imageData)

  worker.postMessage(
    {
      type: 'renderRasterZigZag',
      imageData,
      widthMm: imageState.width,
      heightMm,
      homeX: backendState.homeX ?? 0,
      homeY: backendState.homeY ?? 0,
      lineSpacing: Number(params['lineSpacing'] ?? 8),
      amplitude: Number(params['amplitude'] ?? 3),
      ...toneFromParams(params),
      angle: Number(params['angle'] ?? 0),
      continuousPath: Boolean(params['continuousPath'] ?? false),
      liftOnBackground: Boolean(params['liftOnBackground'] ?? false),
      modulation: params['modulation'] === 'frequency' ? 'frequency' : 'amplitude',
      matchTones: Boolean(params['matchTones'] ?? true),
      penWidthMm,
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
  description: 'Converts a photo to zig-zag scan lines. Darker areas get taller zig-zags, or more zig-zags',
  inputType: 'raster',
  params: [
    {
      type: 'select',
      id: 'modulation',
      label: 'Darker Means',
      options: [
        { value: 'amplitude', label: 'Taller zig-zags' },
        { value: 'frequency', label: 'More zig-zags' },
      ],
      default: 'amplitude',
    },
    { type: 'row', items: [
      { type: 'slider', id: 'lineSpacing', label: 'Spacing (mm)', min: 1, max: 20, step: 1, default: 5 },
      { type: 'slider', id: 'amplitude', label: 'Amplitude (mm)', min: 0.5, max: 10, step: 0.5, default: 3 },
    ]},
    ...TONE_PARAMS,
    { type: 'row', items: [
      { type: 'slider', id: 'angle', label: 'Angle (°)', min: -90, max: 90, step: 15, default: 0 },
      { type: 'checkbox', id: 'liftOnBackground', label: 'Lift On Background', default: false },
      { type: 'checkbox', id: 'continuousPath', label: 'Link Scan Lines', default: true },
    ]},
    { type: 'checkbox', id: 'matchTones', label: 'Match Image Tones (uses the pen width)', default: true },
  ],
  usesPenWidth: true,
  execute,
}
