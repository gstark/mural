import type { RendererParam, RendererParamValue } from './index'

/** Brightness, contrast, levels and gamma: the tone settings of every photo renderer. */
export const TONE_PARAMS: RendererParam[] = [
  { type: 'row', items: [
    { type: 'slider', id: 'brightness', label: 'Brightness', min: -100, max: 100, step: 5, default: 0 },
    { type: 'slider', id: 'contrast', label: 'Contrast', min: -100, max: 100, step: 5, default: 0 },
  ]},
  { type: 'row', items: [
    { type: 'slider', id: 'blackPoint', label: 'Black Point', min: 0, max: 90, step: 5, default: 0 },
    { type: 'slider', id: 'whitePoint', label: 'White Point', min: 10, max: 100, step: 5, default: 100 },
    { type: 'slider', id: 'gamma', label: 'Gamma', min: 0.3, max: 3, step: 0.1, default: 1 },
  ]},
]

export function toneFromParams(params: Record<string, RendererParamValue>) {
  return {
    brightness: Number(params['brightness'] ?? 0),
    contrast: Number(params['contrast'] ?? 0),
    blackPoint: Number(params['blackPoint'] ?? 0) / 100,
    whitePoint: Number(params['whitePoint'] ?? 100) / 100,
    gamma: Number(params['gamma'] ?? 1),
  }
}
