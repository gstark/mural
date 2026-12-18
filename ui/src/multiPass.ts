import { DEFAULT_INK_COLOR, formatPenSpec, normalizePenSpec, type PenSpec } from './penWidth'
import { formatPenLabel, penKitOriginLabel } from './penKit'
import type { DrawingEnd, RenderLayer, RenderLayerRole } from './types'
import { parseCurveCommand } from './simulation/cubicCurve'

export interface PassSimSegment {
  /** Inclusive start event index in the stitched timeline. */
  startEvent: number
  /** Exclusive end event index in the stitched timeline. */
  endEvent: number
  color: string
  widthMm: number
  label: string
}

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
  return formatPenLabel(layer.pen)
}

export function passColorHex(layer: MultiPassLayer): string {
  return layer.pen.color ?? DEFAULT_INK_COLOR
}

export function isJobComplete(job: MultiPassJob): boolean {
  return nextRemainingPassIndex(job, -1) === null
}

/** The job includes the current pass if it finished successfully. */
export function passEndTitle(job: MultiPassJob, end: DrawingEnd): string {
  const total = job.layers.length
  const pass = `Pass ${job.activePassIndex + 1} of ${total}`
  if (end.stopped) return end.atHome ? `${pass} stopped at home` : `${pass} stopped`
  if (end.error || !end.atHome) return `${pass} failed`
  if (!isJobComplete(job)) return `${pass} finished — swap pen`
  const skipped = job.skippedIndices.length
  if (!skipped) return `All ${total} passes complete!`
  const finished = job.completedIndices.length
  return `${finished} ${finished === 1 ? 'pass' : 'passes'} finished, ${skipped} skipped`
}

const OLED_LINE_CHARS = 21

function toOledAscii(text: string): string {
  return text
    .replace(/[·•–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function fitOledLine(text: string, maxChars = OLED_LINE_CHARS): string {
  const clean = toOledAscii(text)
  if (clean.length <= maxChars) return clean
  return clean.slice(0, maxChars).trimEnd()
}

function shortOledKitTag(kitName: string): string {
  const clean = toOledAscii(kitName)
  if (/^staedtler\s+322/i.test(clean)) return 'S322'
  if (/^sharpie/i.test(clean)) return 'Sharpie'
  if (clean.length <= 8) return clean
  return clean.split(' ')[0].slice(0, 8)
}

/**
 * Formats a concise two-line ASCII prompt (<= 21 chars per line) for the 128x32 OLED
 * so the pen swap or load instruction reads cleanly without clipping.
 */
export function oledSwapPromptLines(
  job: MultiPassJob,
  passIndex = job.activePassIndex,
  options?: { swap?: boolean },
): [string, string] {
  const layer = job.layers[passIndex] ?? job.layers[job.activePassIndex]
  const total = Math.max(1, job.layers.length)
  const passNum = (layer?.passIndex ?? passIndex) + 1
  const isSwap =
    options?.swap ??
    (passIndex > 0 || job.completedIndices.length > 0 || job.skippedIndices.length > 0)
  const line1 = fitOledLine(`${isSwap ? 'SWAP PEN' : 'LOAD PEN'} ${passNum}/${total}`)
  if (!layer) return [line1, '']

  const tip = `${Number(layer.pen.tipWidthMm.toFixed(2))}mm`
  const kit = penKitOriginLabel(layer.pen)
  const rawName = toOledAscii(layer.pen.name?.trim() || formatPenSpec(layer.pen))
  const name = kit === 'Sharpie Creative' ? rawName.replace(/^sharpie\s+/i, '') : rawName
  if (!name) return [line1, fitOledLine(tip)]

  if (kit) {
    const tag = shortOledKitTag(kit)
    const withTip = `${tag} ${name} ${tip}`
    if (withTip.length <= OLED_LINE_CHARS) return [line1, withTip]
    const withTag = `${tag} ${name}`
    if (withTag.length <= OLED_LINE_CHARS) return [line1, withTag]
    const budget = Math.max(1, OLED_LINE_CHARS - tag.length - tip.length - 2)
    return [line1, `${tag} ${name.slice(0, budget).trimEnd()} ${tip}`]
  }

  if (name.toLowerCase().includes(tip.toLowerCase())) {
    return [line1, fitOledLine(name)]
  }
  const combined = `${name} ${tip}`
  if (combined.length <= OLED_LINE_CHARS) {
    return [line1, combined]
  }
  const budget = Math.max(1, OLED_LINE_CHARS - tip.length - 1)
  return [line1, `${name.slice(0, budget).trimEnd()} ${tip}`]
}

/**
 * Stitches multiple ordered passes (in wall coordinates) into a single combined command array
 * with pen-up returns to wall home between passes, plus matching per-pass color/width segments
 * for DrawingSimulation and total drawing-time estimation.
 */
export function buildStitchedMultiPassSimulation(
  passes: ReadonlyArray<{ pen: PenSpec; commands: string | string[] }>,
  wallHomeX: number,
  wallHomeY: number,
  fallbackHeight: number,
  translateCommands?: (raw: string) => string,
): { commands: string[]; passSegments: PassSimSegment[] } {
  const homeLine = `${wallHomeX.toFixed(1)} ${wallHomeY.toFixed(1)}`
  const body: string[] = []
  const passSegments: PassSimSegment[] = []
  let totalDist = 0
  let maxHeight = fallbackHeight
  let eventCursor = 0

  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i]
    const rawStr = Array.isArray(pass.commands) ? pass.commands.join('\n') : pass.commands
    const translated = translateCommands ? translateCommands(rawStr) : rawStr
    const lines = translated.split('\n')

    if (lines[0]?.startsWith('d')) {
      const d = parseFloat(lines[0].slice(1))
      if (Number.isFinite(d)) totalDist += d
    }
    if (lines[1]?.startsWith('h')) {
      const h = parseFloat(lines[1].slice(1))
      if (Number.isFinite(h) && h > maxHeight) maxHeight = h
    }

    const startEvent = eventCursor
    for (let j = 2; j < lines.length; j++) {
      const line = lines[j]
      if (!line || line[0] === 'd' || line[0] === 'h') continue
      body.push(line)
      eventCursor++
    }
    if (i < passes.length - 1) {
      body.push('p0', homeLine)
      eventCursor += 2
    }
    passSegments.push({
      startEvent,
      endEvent: eventCursor,
      color: pass.pen.color ?? DEFAULT_INK_COLOR,
      widthMm: pass.pen.tipWidthMm,
      label: `Pass ${i + 1} of ${passes.length} · ${formatPenLabel(pass.pen)}`,
    })
  }

  return {
    commands: [`d${totalDist.toFixed(1)}`, `h${maxHeight.toFixed(1)}`, ...body],
    passSegments,
  }
}

/**
 * Converts a Mural command file (straight lines and native cubic Beziers) into an SVG path `d`
 * string of pen-down strokes for live DrawingMap completed-pass underlays.
 */
export function commandsToSvgPath(commands: string | string[]): { d: string; maxY: number } {
  const lines = Array.isArray(commands) ? commands : commands.split('\n')
  const parts: string[] = []
  const r = (v: number) => Math.round(v * 10) / 10
  let penDown = false
  let curX = NaN
  let curY = NaN
  let penX = NaN
  let penY = NaN
  let maxY = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line || line[0] === 'd' || line[0] === 'h') continue
    if (line[0] === 'p') {
      penDown = line[1] === '1'
      if (!penDown) {
        penX = NaN
        penY = NaN
      }
      continue
    }
    if (line[0] === 'c') {
      const curve = parseCurveCommand(line)
      if (!curve) continue
      if (penDown && Number.isFinite(curX) && Number.isFinite(curY)) {
        if (curX !== penX || curY !== penY) parts.push(`M${r(curX)} ${r(curY)}`)
        parts.push(
          `C${r(curve.c1.x)} ${r(curve.c1.y)} ${r(curve.c2.x)} ${r(curve.c2.y)} ${r(curve.end.x)} ${r(curve.end.y)}`,
        )
        penX = curve.end.x
        penY = curve.end.y
        if (curY > maxY) maxY = curY
        if (curve.c1.y > maxY) maxY = curve.c1.y
        if (curve.c2.y > maxY) maxY = curve.c2.y
        if (curve.end.y > maxY) maxY = curve.end.y
      }
      curX = curve.end.x
      curY = curve.end.y
      continue
    }
    const space = line.indexOf(' ')
    if (space < 0) continue
    const x = parseFloat(line.slice(0, space))
    const y = parseFloat(line.slice(space + 1))
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    if (penDown && Number.isFinite(curX) && Number.isFinite(curY)) {
      if (curX !== penX || curY !== penY) parts.push(`M${r(curX)} ${r(curY)}`)
      parts.push(`L${r(x)} ${r(y)}`)
      penX = x
      penY = y
      if (curY > maxY) maxY = curY
      if (y > maxY) maxY = y
    }
    curX = x
    curY = y
  }

  return { d: parts.join(''), maxY }
}
