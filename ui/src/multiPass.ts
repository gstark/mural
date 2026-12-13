import { DEFAULT_INK_COLOR, formatPenSpec, normalizePenSpec, type PenSpec } from './penWidth'
import type { RenderLayer, RenderLayerRole } from './types'

export interface MultiPassLayer {
  id: string
  passIndex: number
  pen: PenSpec
  role: RenderLayerRole
  /** Serialized Mural commands (already translated to wall coordinates when in Paper mode). */
  commands: string
  distance: number
  drawDistance: number
  penLiftCount: number
  commandBytes: number
  strokeCount: number
}

export interface MultiPassJob {
  name: string
  layers: MultiPassLayer[]
  activePassIndex: number
  completedIndices: number[]
  skippedIndices: number[]
}

export const LAYER_ROLE_LABELS: Record<RenderLayerRole, string> = {
  wash: 'Wash',
  color: 'Color',
  shadow: 'Shadow',
  detail: 'Detail',
  accent: 'Accent',
  mono: 'Mono',
}

export function createMultiPassJob(
  name: string,
  layers: MultiPassLayer[],
): MultiPassJob {
  return {
    name: name.trim() || 'Mural drawing',
    layers: layers.map((l, idx) => ({
      ...l,
      passIndex: idx,
      pen: normalizePenSpec(l.pen),
    })),
    activePassIndex: 0,
    completedIndices: [],
    skippedIndices: [],
  }
}

export function multiPassLayersFromRenderLayers(
  layers: RenderLayer[],
  transformCommands?: (raw: string) => string,
): MultiPassLayer[] {
  const encoder = new TextEncoder()
  return layers.map((l, idx) => {
    const raw = l.commands.join('\n')
    const commands = transformCommands ? transformCommands(raw) : raw
    return {
      id: l.id,
      passIndex: idx,
      pen: normalizePenSpec(l.pen),
      role: l.role,
      commands,
      distance: l.distance,
      drawDistance: l.drawDistance,
      penLiftCount: l.penLiftCount,
      commandBytes: encoder.encode(commands).byteLength,
      strokeCount: l.strokeCount,
    }
  })
}

export function currentPassLayer(job: MultiPassJob | null): MultiPassLayer | null {
  if (!job || job.layers.length === 0) return null
  return job.layers[job.activePassIndex] ?? null
}

/** Finds the next pass after `afterIndex` that is neither completed nor skipped (or wraps to any remaining). */
export function nextRemainingPassIndex(job: MultiPassJob, afterIndex = job.activePassIndex): number | null {
  const done = new Set([...job.completedIndices, ...job.skippedIndices])
  for (let i = afterIndex + 1; i < job.layers.length; i++) {
    if (!done.has(i)) return i
  }
  for (let i = 0; i <= afterIndex && i < job.layers.length; i++) {
    if (!done.has(i)) return i
  }
  return null
}

export function markPassCompleted(job: MultiPassJob, index = job.activePassIndex): MultiPassJob {
  const completed = job.completedIndices.includes(index)
    ? job.completedIndices
    : [...job.completedIndices, index].sort((a, b) => a - b)
  const skipped = job.skippedIndices.filter((i) => i !== index)
  return {
    ...job,
    completedIndices: completed,
    skippedIndices: skipped,
  }
}

export function markPassSkipped(job: MultiPassJob, index = job.activePassIndex): MultiPassJob {
  if (job.completedIndices.includes(index)) return job
  const skipped = job.skippedIndices.includes(index)
    ? job.skippedIndices
    : [...job.skippedIndices, index].sort((a, b) => a - b)
  return {
    ...job,
    skippedIndices: skipped,
  }
}

export function selectPassIndex(job: MultiPassJob, nextIndex: number): MultiPassJob {
  if (nextIndex < 0 || nextIndex >= job.layers.length) return job
  return {
    ...job,
    activePassIndex: nextIndex,
  }
}

export function passDisplayName(layer: MultiPassLayer): string {
  return layer.pen.name?.trim() || formatPenSpec(layer.pen)
}

export function passColorHex(layer: MultiPassLayer): string {
  return layer.pen.color ?? DEFAULT_INK_COLOR
}

export function isJobComplete(job: MultiPassJob): boolean {
  return nextRemainingPassIndex(job, -1) === null
}
