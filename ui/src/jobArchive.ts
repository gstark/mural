// Self-contained .mural.zip offline job archive builder and reader.
// Packages drawing instructions, pin distance, paper config, pen spec, speed, and an optional
// preview image into a standard ZIP archive (DEFLATE via Web CompressionStream when available,
// STORE fallback) with zero third-party dependencies so the ESP32 bundle stays small.

import { clonePaperConfig, computePaperLayout, formatDimensions, formatDual, formatPaperSummary, isPaperConfig, type PaperConfig } from './paper'
import { formatPenSpec, normalizePenSpec, type PenSpec } from './penWidth'
import { formatPenLabel } from './penKit'
import type { MultiPassLayer } from './multiPass'
import type { RenderLayerRole } from './types'

export const JOB_ARCHIVE_VERSION = 1

export interface MuralJobManifestLayer {
  id: string
  passIndex: number
  file: string
  pen: PenSpec
  role: RenderLayerRole
  commandCount: number
  commandBytes: number
  strokeCount: number
  distance: number
  drawDistance: number
  penLiftCount: number
}

export interface MuralJobManifest {
  version: typeof JOB_ARCHIVE_VERSION
  createdAt: string
  name: string
  topDistance: number
  safeXFraction: number
  safeYFraction: number
  paper: PaperConfig | null
  penSpec: PenSpec | null
  penWidthMm: number | null
  speed: number
  rendererId: string | null
  inputType: 'svg' | 'raster' | null
  hasPreview: boolean
  commandCount: number
  commandBytes: number
  /** Present when the archive contains multiple ordered pen passes. */
  layers?: MuralJobManifestLayer[]
}

export interface MuralJobArchiveInput {
  name: string
  topDistance: number
  safeXFraction?: number
  safeYFraction?: number
  paper: PaperConfig | null
  penSpec?: PenSpec | null
  penWidthMm?: number | null
  speed: number
  rendererId?: string | null
  inputType?: 'svg' | 'raster' | null
  commands: string
  /** Optional multi-pass layers (when length > 1, all passes are packaged in passes/*.txt). */
  layers?: MultiPassLayer[] | null
  previewDataUrl?: string | null
}

export interface LoadedMuralJob {
  manifest: MuralJobManifest
  commands: string
  /** Populated when the archive includes multiple ordered pen passes. */
  layers: MultiPassLayer[] | null
  previewDataUrl: string | null
}

// ---------------------------------------------------------------------------
// Minimal standards-compliant ZIP writer / reader (STORE + DEFLATE)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

async function transformStreamBytes(
  data: Uint8Array,
  stream: TransformStream<Uint8Array, Uint8Array>,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter()
  const writePromise = writer.write(data).then(() => writer.close())
  writePromise.catch(() => {})
  const chunks: Uint8Array[] = []
  const reader = stream.readable.getReader()
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  await writePromise
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null
  try {
    return await transformStreamBytes(
      data,
      new CompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>,
    )
  } catch {
    return null
  }
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot decompress deflated ZIP archives')
  }
  return transformStreamBytes(
    data,
    new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>,
  )
}

function dosTimestamp(date: Date): { time: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear())
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f)
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f)
  return { time, dosDate }
}

interface ZipInputEntry {
  name: string
  data: Uint8Array
  compress?: boolean
}

export async function createZipBytes(entries: ZipInputEntry[], now = new Date()): Promise<Uint8Array> {
  const encoder = new TextEncoder()
  const { time, dosDate } = dosTimestamp(now)

  const prepared: {
    nameBytes: Uint8Array
    method: number
    crc: number
    payload: Uint8Array
    uncompressedSize: number
    localOffset: number
  }[] = []

  let localTotal = 0
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const crc = crc32(entry.data)
    let method = 0
    let payload = entry.data
    if (entry.compress !== false && entry.data.byteLength > 64) {
      const deflated = await deflateRaw(entry.data)
      if (deflated && deflated.byteLength < entry.data.byteLength) {
        method = 8
        payload = deflated
      }
    }
    prepared.push({
      nameBytes,
      method,
      crc,
      payload,
      uncompressedSize: entry.data.byteLength,
      localOffset: localTotal,
    })
    localTotal += 30 + nameBytes.byteLength + payload.byteLength
  }

  let centralSize = 0
  for (const item of prepared) {
    centralSize += 46 + item.nameBytes.byteLength
  }

  const out = new Uint8Array(localTotal + centralSize + 22)
  const view = new DataView(out.buffer)
  let pos = 0

  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true)
    view.setUint16(pos + 4, 20, true) // version needed: 2.0
    view.setUint16(pos + 6, 0x0800, true) // UTF-8 filename flag
    view.setUint16(pos + 8, item.method, true)
    view.setUint16(pos + 10, time, true)
    view.setUint16(pos + 12, dosDate, true)
    view.setUint32(pos + 14, item.crc, true)
    view.setUint32(pos + 18, item.payload.byteLength, true)
    view.setUint32(pos + 22, item.uncompressedSize, true)
    view.setUint16(pos + 26, item.nameBytes.byteLength, true)
    view.setUint16(pos + 28, 0, true)
    out.set(item.nameBytes, pos + 30)
    out.set(item.payload, pos + 30 + item.nameBytes.byteLength)
    pos += 30 + item.nameBytes.byteLength + item.payload.byteLength
  }

  const centralOffset = pos
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true)
    view.setUint16(pos + 4, 20, true) // version made by
    view.setUint16(pos + 6, 20, true) // version needed
    view.setUint16(pos + 8, 0x0800, true) // UTF-8
    view.setUint16(pos + 10, item.method, true)
    view.setUint16(pos + 12, time, true)
    view.setUint16(pos + 14, dosDate, true)
    view.setUint32(pos + 16, item.crc, true)
    view.setUint32(pos + 20, item.payload.byteLength, true)
    view.setUint32(pos + 24, item.uncompressedSize, true)
    view.setUint16(pos + 28, item.nameBytes.byteLength, true)
    view.setUint16(pos + 30, 0, true)
    view.setUint16(pos + 32, 0, true)
    view.setUint16(pos + 34, 0, true)
    view.setUint16(pos + 36, 0, true)
    view.setUint32(pos + 38, 0, true)
    view.setUint32(pos + 42, item.localOffset, true)
    out.set(item.nameBytes, pos + 46)
    pos += 46 + item.nameBytes.byteLength
  }

  // End of Central Directory Record
  view.setUint32(pos, 0x06054b50, true)
  view.setUint16(pos + 4, 0, true)
  view.setUint16(pos + 6, 0, true)
  view.setUint16(pos + 8, prepared.length, true)
  view.setUint16(pos + 10, prepared.length, true)
  view.setUint32(pos + 12, centralSize, true)
  view.setUint32(pos + 16, centralOffset, true)
  view.setUint16(pos + 20, 0, true)

  return out
}

export async function readZipBytes(buffer: ArrayBuffer | Uint8Array): Promise<Map<string, Uint8Array>> {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (bytes.byteLength < 22) {
    throw new Error('Archive is too small to be a valid ZIP file')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoder = new TextDecoder()

  // Scan backwards for End of Central Directory signature (0x06054b50).
  const minEocd = Math.max(0, bytes.byteLength - 22 - 65535)
  let eocdPos = -1
  for (let i = bytes.byteLength - 22; i >= minEocd; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdPos = i
      break
    }
  }
  if (eocdPos < 0) {
    throw new Error('File is not a valid ZIP archive')
  }

  const entryCount = view.getUint16(eocdPos + 10, true)
  const centralSize = view.getUint32(eocdPos + 12, true)
  const centralOffset = view.getUint32(eocdPos + 16, true)
  if (centralOffset + centralSize > bytes.byteLength) {
    throw new Error('ZIP central directory is truncated')
  }

  const result = new Map<string, Uint8Array>()
  let pos = centralOffset
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory entry')
    }
    const method = view.getUint16(pos + 10, true)
    const expectedCrc = view.getUint32(pos + 16, true)
    const compressedSize = view.getUint32(pos + 20, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const localOffset = view.getUint32(pos + 42, true)

    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen))
    pos += 46 + nameLen + extraLen + commentLen

    if (localOffset + 30 > bytes.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error(`Corrupt ZIP local header for "${name}"`)
    }
    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new Error(`Truncated ZIP payload for "${name}"`)
    }
    const rawSlice = bytes.subarray(dataStart, dataEnd)

    let unpacked: Uint8Array
    if (method === 0) {
      unpacked = rawSlice.slice()
    } else if (method === 8) {
      unpacked = await inflateRaw(rawSlice)
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for "${name}"`)
    }

    if (crc32(unpacked) !== expectedCrc) {
      throw new Error(`Checksum mismatch in archive entry "${name}"`)
    }
    result.set(name, unpacked)
  }

  return result
}

// ---------------------------------------------------------------------------
// Mural job archive serialization / deserialization
// ---------------------------------------------------------------------------

function dataUrlToPngBytes(dataUrl: string | null | undefined): Uint8Array | null {
  if (!dataUrl || !dataUrl.startsWith('data:image/')) return null
  const comma = dataUrl.indexOf(',')
  if (comma < 0) return null
  const header = dataUrl.slice(0, comma)
  if (!header.includes(';base64')) return null
  try {
    const bin = atob(dataUrl.slice(comma + 1))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes.byteLength > 0 ? bytes : null
  } catch {
    return null
  }
}

function pngBytesToDataUrl(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return `data:image/png;base64,${btoa(binary)}`
}

export function jobArchiveFilename(name: string, topDistance: number): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const slug = base || 'mural-job'
  return `${slug}-${Math.round(topDistance)}mm.mural.zip`
}

function buildReadmeText(manifest: MuralJobManifest): string {
  const lines = [
    `Mural Offline Job: ${manifest.name}`,
    `Created: ${manifest.createdAt}`,
    `Pin distance: ${formatDual(manifest.topDistance, 'mm')}`,
    `Surface: ${manifest.paper ? `Paper (${formatPaperSummary(manifest.paper)})` : 'Full wall'}`,
  ]
  if (manifest.paper) {
    const safeWidth = manifest.topDistance * (1 - 2 * manifest.safeXFraction)
    const layout = computePaperLayout(
      manifest.paper,
      manifest.topDistance,
      safeWidth,
      manifest.safeXFraction,
      manifest.safeYFraction,
    )
    lines.push(`Paper top edge below nail line: ${formatDual(layout.wallTopBelowNailsMm, 'in')}`)
    lines.push(`Paper inward from each nail: ${formatDual(layout.wallLeftFromLeftNailMm, 'in')}`)
    lines.push(`Diagonal nail to top corner: ${formatDual(layout.wallDiagonalToTopCornerMm, 'in')}`)
    if (layout.hasInsetCanvas) {
      lines.push(
        `Drawing area inside paper: ${formatDimensions(layout.canvasWidth, layout.canvasHeight, 'in')} (${formatDimensions(layout.canvasWidth, layout.canvasHeight, 'mm')})`,
      )
    }
  }
  if (manifest.layers && manifest.layers.length > 1) {
    lines.push(`Multi-pen passes (${manifest.layers.length}, lightest/broadest -> darkest/finest):`)
    for (const layer of manifest.layers) {
      const label = formatPenLabel(layer.pen)
      lines.push(
        `  Pass ${layer.passIndex + 1}: ${label} (${formatPenSpec(layer.pen)}, ${layer.pen.color ?? '#181818'}) — ${layer.role}, ${layer.strokeCount} strokes (${Math.max(1, Math.round(layer.commandBytes / 1024))} KB)`,
      )
    }
  } else if (manifest.penSpec || manifest.penWidthMm) {
    lines.push(`Pen: ${formatPenSpec(manifest.penSpec, manifest.penWidthMm ?? undefined)}`)
  }
  lines.push(`Speed: ${manifest.speed} steps/s`)
  lines.push(`Commands: ${manifest.commandCount} lines (${Math.round(manifest.commandBytes / 1024)} KB)`)
  lines.push('')
  lines.push(
    manifest.layers && manifest.layers.length > 1
      ? 'Load this .zip file on Mural\'s landing page to run each pass in order, swapping pens at the home position between passes.'
      : 'Load this .zip file directly on Mural\'s landing page to configure the wall and upload the drawing.',
  )
  return lines.join('\n') + '\n'
}

function passArchiveFilename(layer: MultiPassLayer, index: number): string {
  const slug = formatPenLabel(layer.pen)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const num = String(index + 1).padStart(2, '0')
  return `passes/pass-${num}-${slug || 'pen'}.txt`
}

export async function createJobArchive(input: MuralJobArchiveInput): Promise<{
  blob: Blob
  filename: string
  manifest: MuralJobManifest
}> {
  const encoder = new TextEncoder()
  const hasMultiLayers = Boolean(input.layers && input.layers.length > 1)
  const primaryCommands = hasMultiLayers ? input.layers![0].commands : input.commands
  const commandBytes = encoder.encode(primaryCommands)
  const previewBytes = dataUrlToPngBytes(input.previewDataUrl)
  const commandCount = primaryCommands.length === 0 ? 0 : primaryCommands.split('\n').length
  const safeXFraction = input.safeXFraction ?? 0.2
  const safeYFraction = input.safeYFraction ?? 0.25

  const layerManifests: MuralJobManifestLayer[] | undefined = hasMultiLayers
    ? []
    : undefined
  const passEntries: ZipInputEntry[] = []

  if (hasMultiLayers && input.layers) {
    for (let i = 0; i < input.layers.length; i++) {
      const layer = input.layers[i]
      const file = passArchiveFilename(layer, i)
      const bytes = encoder.encode(layer.commands)
      passEntries.push({ name: file, data: bytes })
      layerManifests!.push({
        id: layer.id,
        passIndex: i,
        file,
        pen: normalizePenSpec(layer.pen),
        role: layer.role,
        commandCount: layer.commands.length === 0 ? 0 : layer.commands.split('\n').length,
        commandBytes: bytes.byteLength,
        strokeCount: layer.strokeCount,
        distance: layer.distance,
        drawDistance: layer.drawDistance,
        penLiftCount: layer.penLiftCount,
      })
    }
  }

  const firstPenSpec = hasMultiLayers
    ? normalizePenSpec(input.layers![0].pen)
    : input.penSpec
      ? normalizePenSpec(input.penSpec)
      : null

  const manifest: MuralJobManifest = {
    version: JOB_ARCHIVE_VERSION,
    createdAt: new Date().toISOString(),
    name: input.name.trim() || 'Mural drawing',
    topDistance: Math.round(input.topDistance),
    safeXFraction,
    safeYFraction,
    paper: input.paper ? clonePaperConfig(input.paper) : null,
    penSpec: firstPenSpec,
    penWidthMm: input.penWidthMm ?? firstPenSpec?.tipWidthMm ?? null,
    speed: Math.round(input.speed),
    rendererId: input.rendererId ?? null,
    inputType: input.inputType ?? null,
    hasPreview: previewBytes !== null,
    commandCount,
    commandBytes: commandBytes.byteLength,
    ...(layerManifests ? { layers: layerManifests } : {}),
  }

  const entries: ZipInputEntry[] = [
    { name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)) },
    { name: 'commands.txt', data: commandBytes },
    ...passEntries,
    { name: 'README.txt', data: encoder.encode(buildReadmeText(manifest)) },
  ]
  if (previewBytes) {
    // PNG is already compressed; store it directly.
    entries.push({ name: 'preview.png', data: previewBytes, compress: false })
  }

  const zipBytes = await createZipBytes(entries)
  const blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' })
  return {
    blob,
    filename: jobArchiveFilename(manifest.name, manifest.topDistance),
    manifest,
  }
}

export async function parseJobArchive(input: ArrayBuffer | Uint8Array | Blob): Promise<LoadedMuralJob> {
  const buffer = input instanceof Blob ? await input.arrayBuffer() : input
  const files = await readZipBytes(buffer)

  // Allow archives unzipped & re-zipped inside a single top-level folder.
  const findEntry = (basename: string): Uint8Array | undefined => {
    const direct = files.get(basename)
    if (direct) return direct
    for (const [key, val] of files.entries()) {
      if (key.endsWith(`/${basename}`) && !key.startsWith('__MACOSX/')) return val
    }
    return undefined
  }

  const manifestBytes = findEntry('manifest.json')
  if (!manifestBytes) {
    throw new Error('Archive is missing manifest.json')
  }
  const commandsBytes = findEntry('commands.txt')
  if (!commandsBytes || commandsBytes.byteLength === 0) {
    throw new Error('Archive is missing commands.txt')
  }

  const decoder = new TextDecoder()
  let raw: unknown
  try {
    raw = JSON.parse(decoder.decode(manifestBytes))
  } catch {
    throw new Error('manifest.json is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('manifest.json has an invalid format')
  }
  const obj = raw as Record<string, unknown>
  if (obj.version !== JOB_ARCHIVE_VERSION) {
    throw new Error(`Unsupported job archive version: ${String(obj.version)}`)
  }
  if (
    typeof obj.topDistance !== 'number' ||
    !Number.isFinite(obj.topDistance) ||
    obj.topDistance < 100 ||
    obj.topDistance > 20000
  ) {
    throw new Error('manifest.json has an invalid pin distance')
  }

  let paper: PaperConfig | null = null
  if (obj.paper !== null && obj.paper !== undefined) {
    if (!isPaperConfig(obj.paper)) {
      throw new Error('manifest.json has an invalid paper configuration')
    }
    paper = obj.paper
  }

  const commands = decoder.decode(commandsBytes)
  const previewBytes = findEntry('preview.png')
  const previewDataUrl = previewBytes ? pngBytesToDataUrl(previewBytes) : null

  const penSpec =
    obj.penSpec && typeof obj.penSpec === 'object'
      ? normalizePenSpec(obj.penSpec as Partial<PenSpec>)
      : null
  const penWidthMm =
    typeof obj.penWidthMm === 'number' && Number.isFinite(obj.penWidthMm) && obj.penWidthMm > 0
      ? obj.penWidthMm
      : (penSpec?.tipWidthMm ?? null)
  const speed =
    typeof obj.speed === 'number' && Number.isFinite(obj.speed) && obj.speed >= 100 && obj.speed <= 3000
      ? Math.round(obj.speed)
      : 650

  const validRoles = new Set<RenderLayerRole>(['wash', 'color', 'shadow', 'detail', 'accent', 'mono'])
  let parsedLayers: MultiPassLayer[] | null = null
  let manifestLayers: MuralJobManifestLayer[] | undefined

  if (Array.isArray(obj.layers) && obj.layers.length > 1) {
    parsedLayers = []
    manifestLayers = []
    for (let i = 0; i < obj.layers.length; i++) {
      const rawLayer = obj.layers[i] as Record<string, unknown>
      if (!rawLayer || typeof rawLayer !== 'object' || typeof rawLayer.file !== 'string') {
        throw new Error(`manifest.json has an invalid layer entry at index ${i}`)
      }
      const layerBytes = findEntry(rawLayer.file)
      if (!layerBytes || layerBytes.byteLength === 0) {
        throw new Error(`Archive is missing pass file "${rawLayer.file}"`)
      }
      const layerCommands = decoder.decode(layerBytes)
      const pen = normalizePenSpec(rawLayer.pen as Partial<PenSpec>)
      const role: RenderLayerRole =
        typeof rawLayer.role === 'string' && validRoles.has(rawLayer.role as RenderLayerRole)
          ? (rawLayer.role as RenderLayerRole)
          : 'color'
      const id = typeof rawLayer.id === 'string' && rawLayer.id.trim() ? rawLayer.id : `pass-${i}`
      const strokeCount = typeof rawLayer.strokeCount === 'number' && Number.isFinite(rawLayer.strokeCount) ? rawLayer.strokeCount : 0
      const distance = typeof rawLayer.distance === 'number' && Number.isFinite(rawLayer.distance) ? rawLayer.distance : 0
      const drawDistance = typeof rawLayer.drawDistance === 'number' && Number.isFinite(rawLayer.drawDistance) ? rawLayer.drawDistance : 0
      const penLiftCount = typeof rawLayer.penLiftCount === 'number' && Number.isFinite(rawLayer.penLiftCount) ? rawLayer.penLiftCount : 0

      parsedLayers.push({
        id,
        passIndex: i,
        pen,
        role,
        commands: layerCommands,
        distance,
        drawDistance,
        penLiftCount,
        commandBytes: layerBytes.byteLength,
        strokeCount,
      })
      manifestLayers.push({
        id,
        passIndex: i,
        file: rawLayer.file,
        pen,
        role,
        commandCount: layerCommands.split('\n').length,
        commandBytes: layerBytes.byteLength,
        strokeCount,
        distance,
        drawDistance,
        penLiftCount,
      })
    }
  }

  const manifest: MuralJobManifest = {
    version: JOB_ARCHIVE_VERSION,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : new Date().toISOString(),
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Mural drawing',
    topDistance: Math.round(obj.topDistance),
    safeXFraction:
      typeof obj.safeXFraction === 'number' && obj.safeXFraction > 0 && obj.safeXFraction < 0.45
        ? obj.safeXFraction
        : 0.2,
    safeYFraction:
      typeof obj.safeYFraction === 'number' && obj.safeYFraction > 0 && obj.safeYFraction < 0.5
        ? obj.safeYFraction
        : 0.25,
    paper,
    penSpec,
    penWidthMm,
    speed,
    rendererId: typeof obj.rendererId === 'string' ? obj.rendererId : null,
    inputType: obj.inputType === 'svg' || obj.inputType === 'raster' ? obj.inputType : null,
    hasPreview: previewDataUrl !== null,
    commandCount: commands.split('\n').length,
    commandBytes: commandsBytes.byteLength,
    ...(manifestLayers ? { layers: manifestLayers } : {}),
  }

  return { manifest, commands, layers: parsedLayers, previewDataUrl }
}
