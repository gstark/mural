import { rasterizeImage } from '../rasterControl'
import { computeImageBoundsMm, listenForRendererResult, pageStep, type ExecuteOpts, type RendererDefinition } from './index'

async function execute({ imageState, params, backendState, onProgress, worker }: ExecuteOpts) {
  if (!imageState) throw new Error('finiteCurve requires imageState')
  await pageStep(onProgress, 'Loading image')
  const imageData = await rasterizeImage(imageState)
  const resultPromise = listenForRendererResult(worker, onProgress)

  const { heightMm } = computeImageBoundsMm(imageState, imageData)

  worker.postMessage(
    {
      type: 'renderFiniteCurve',
      imageData,
      widthMm: imageState.width,
      heightMm,
      homeX: backendState.homeX ?? 0,
      homeY: backendState.homeY ?? 0,
      resolution: Number(params['resolution'] ?? 45),
      contrast: Number(params['contrast'] ?? 50),
      // The engine skips a pixel only when its shade is above the cutoff. At 255 it skips nothing,
      // and it fills transparent areas. A saved value from the old 255 maximum still arrives here.
      whiteCutoff: Math.min(254, Number(params['whiteCutoff'] ?? 240)),
      invert: Boolean(params['invert'] ?? false),
    },
    [imageData.data.buffer],
  )
  return resultPromise
}

export const finiteCurveRenderer: RendererDefinition = {
  id: 'finiteCurve',
  label: 'Finitecurve.com',
  description: 'One continuous stippled line, denser where the image is darker',
  inputType: 'raster',
  params: [
    { type: 'row', items: [
      { type: 'slider', id: 'resolution', label: 'Resolution', min: 30, max: 100, step: 1, default: 45 },
      { type: 'slider', id: 'contrast', label: 'Contrast', min: 0, max: 100, step: 1, default: 50 },
    ]},
    { type: 'row', items: [
      { type: 'slider', id: 'whiteCutoff', label: 'White Cutoff', min: 0, max: 254, step: 1, default: 240 },
      { type: 'checkbox', id: 'invert', label: 'Invert', default: false },
    ]},
  ],
  execute,
}
