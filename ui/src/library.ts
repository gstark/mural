// Drawing library on the board's SD card. The firmware only stores and serves files
// (see src/library.h); everything else happens here.
import type { AffineTransform } from './svgControl'
import type { RendererParamValue } from './renderers/index'
import type { BackendState } from './types'
import type { PenSpec } from './penWidth'
import type { PenKitConfig } from './penKit'
import type { RenderLayer } from './types'
import { addDebugEntry } from './debugLog'
import { getMockState, isMockMode, selectMockLibraryCommands } from './api'

export interface LibraryMeta {
  id: string
  name: string
  /** ISO date from the browser: the ESP32 has no clock */
  created: string
  /** Revision token bumped when thumb.png or source is replaced, enabling immutable HTTP caching */
  thumbVersion?: string
  type: 'svg' | 'raster'
  /** File name of the original inside the entry, e.g. source.svg */
  source: string
  rendererId: string
  params: Record<string, RendererParamValue>
  /** Physical drawing pen tip size [mm] used for tone matching and preview */
  penWidthMm?: number
  /** Full physical pen specification (style, tip size, chisel nib, surface) */
  penSpec?: PenSpec
  /** Multi-pen / color kit settings when rendered with multiple pens */
  penKit?: PenKitConfig
  transform: AffineTransform
  /** safeWidth [mm] for which /library/<id>/commands is cached on the SD card */
  commandsSafeWidth?: number
  /** Canvas geometry key (wall width or paper canvas rect) for cached /commands invalidation */
  commandsCanvasKey?: string
}

export interface SaveToLibraryOptions {
  /** safeWidth [mm] of the freshly uploaded /commands to cache into /library/<id>/commands */
  commandsSafeWidth?: number
  /** Canvas geometry key for cached /commands invalidation */
  commandsCanvasKey?: string
  /** Only update meta.json (and cache /commands); keep existing source and thumbnail on SD */
  skipSource?: boolean
  /** Mock-mode only: cached commands text */
  commands?: string
}

/** True when this entry has cached commands on Mural that match the current wall/paper canvas. */
export function hasMatchingCachedCommands(
  meta: LibraryMeta,
  safeWidth: number | undefined,
  commandsInRam?: boolean,
  canvasKey?: string,
): boolean {
  if (commandsInRam || safeWidth === undefined || meta.commandsSafeWidth === undefined) return false
  if (canvasKey !== undefined && meta.commandsCanvasKey !== undefined) {
    return meta.commandsCanvasKey === canvasKey
  }
  // If paper mode is active (canvasKey starts with "paper:"), entries without a matching paper key must re-render.
  if (canvasKey !== undefined && canvasKey.startsWith('paper:')) {
    return false
  }
  return Math.abs(meta.commandsSafeWidth - safeWidth) < 0.5
}

/** What the preview screen hands over when the user accepts a drawing. */
export interface LibrarySaveRequest {
  save: boolean
  previewDataUrl: string | null
  rendererId: string
  params: Record<string, RendererParamValue>
  penWidthMm?: number
  penSpec?: PenSpec
  penKit?: PenKitConfig
  /** Ordered per-pen passes when the accepted drawing has multiple pens. */
  layers?: RenderLayer[]
}

const THUMB_WIDTH = 320

interface MockLibraryEntry {
  meta: LibraryMeta
  source: File
  sourceUrl: string
  thumbUrl: string | null
  commands: string | null
}

const mockLibrary = new Map<string, MockLibraryEntry>()

export function libraryFileUrl(meta: LibraryMeta, file: string): string {
  if (isMockMode()) {
    const entry = mockLibrary.get(meta.id)
    if (!entry) return ''
    if (file === 'thumb.png') return entry.thumbUrl ?? ''
    if (file === meta.source) return entry.sourceUrl
    return ''
  }
  const version = meta.thumbVersion ?? meta.created
  if (version && (file === 'thumb.png' || file === meta.source)) {
    return `/lib/${meta.id}/${file}?v=${encodeURIComponent(version)}`
  }
  return `/lib/${meta.id}/${file}`
}

export function newLibraryId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** "Cat.svg" -> "Cat" */
export function nameFromFile(file: File): string {
  return file.name.replace(/\.[^.]+$/, '') || 'Drawing'
}

function sourceFileName(file: File, type: LibraryMeta['type']): string {
  const ext = file.name.match(/\.([A-Za-z0-9]{1,4})$/)?.[1]?.toLowerCase()
  return `source.${ext ?? (type === 'svg' ? 'svg' : 'png')}`
}

/** Scales the preview to a small PNG on a white background. */
async function makeThumbnail(previewDataUrl: string): Promise<Blob> {
  const img = new Image()
  img.src = previewDataUrl
  await img.decode()
  const scale = THUMB_WIDTH / img.naturalWidth
  const canvas = document.createElement('canvas')
  canvas.width = THUMB_WIDTH
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Thumbnail failed'))), 'image/png'),
  )
}

async function check(res: Response, what: string) {
  if (!res.ok) throw new Error(`${what} failed: ${res.status} ${await res.text()}`)
}

export async function listLibrary(): Promise<LibraryMeta[]> {
  if (isMockMode()) {
    return Array.from(mockLibrary.values(), (e) => e.meta).sort((a, b) => b.created.localeCompare(a.created))
  }
  const res = await fetch('/libraryList')
  await check(res, 'Library list')
  const entries = (await res.json()) as LibraryMeta[]
  return entries.sort((a, b) => b.created.localeCompare(a.created))
}

export async function saveToLibrary(
  file: File | null,
  type: LibraryMeta['type'],
  transform: AffineTransform,
  request: LibrarySaveRequest,
  /** The entry being edited: it is overwritten, and keeps its id, name and date. */
  existing: LibraryMeta | null = null,
  options?: SaveToLibraryOptions,
): Promise<LibraryMeta> {
  const skipSource = options?.skipSource === true && existing !== null
  if (!skipSource && !file) {
    throw new Error('Library save requires a source file')
  }
  const sourceName = skipSource ? existing.source : sourceFileName(file!, type)
  const thumbVersion = skipSource ? existing.thumbVersion : newLibraryId()
  const meta: LibraryMeta = {
    id: existing?.id ?? newLibraryId(),
    name: existing?.name ?? nameFromFile(file!),
    created: existing?.created ?? new Date().toISOString(),
    ...(thumbVersion !== undefined ? { thumbVersion } : {}),
    type,
    source: sourceName,
    rendererId: request.rendererId,
    params: request.params,
    ...(request.penWidthMm !== undefined ? { penWidthMm: request.penWidthMm } : {}),
    ...(request.penSpec !== undefined ? { penSpec: request.penSpec } : {}),
    ...(request.penKit?.multiPenEnabled ? { penKit: request.penKit } : {}),
    transform,
    ...(options?.commandsSafeWidth !== undefined ? { commandsSafeWidth: options.commandsSafeWidth } : {}),
    ...(options?.commandsCanvasKey !== undefined ? { commandsCanvasKey: options.commandsCanvasKey } : {}),
  }
  if (isMockMode()) {
    const prev = mockLibrary.get(meta.id)
    const sourceFile = skipSource ? prev?.source : file!
    if (!sourceFile) throw new Error('Library save failed: missing source in mock library')
    const sourceUrl = skipSource && prev ? prev.sourceUrl : URL.createObjectURL(sourceFile)
    let thumbUrl = prev?.thumbUrl ?? null
    if (!skipSource && request.previewDataUrl) {
      const nextThumbUrl = URL.createObjectURL(await makeThumbnail(request.previewDataUrl))
      if (prev?.thumbUrl) URL.revokeObjectURL(prev.thumbUrl)
      thumbUrl = nextThumbUrl
    }
    if (!skipSource && prev?.sourceUrl) URL.revokeObjectURL(prev.sourceUrl)
    const commands = options?.commandsSafeWidth !== undefined
      ? (options.commands ?? prev?.commands ?? '')
      : (prev?.commands ?? null)
    mockLibrary.set(meta.id, { meta, source: sourceFile, sourceUrl, thumbUrl, commands })
    addDebugEntry('ui', `${existing ? 'Updated' : 'Saved'} "${meta.name}" in the library (${meta.id})`)
    return meta
  }
  // The thumbnail goes before the source: it is small, so it is on the SD card in the first moment
  // of the save. Mural writes nothing while it draws, and a large source can take 15 s.
  const form = new FormData()
  form.append('meta', new Blob([JSON.stringify(meta)], { type: 'application/json' }), 'meta.json')
  if (!skipSource) {
    if (request.previewDataUrl) {
      form.append('thumb', await makeThumbnail(request.previewDataUrl), 'thumb.png')
    }
    form.append('source', file!, meta.source)
  }
  const query = new URLSearchParams({ id: meta.id })
  if (options?.commandsSafeWidth !== undefined) query.set('saveCommands', '1')
  const res = await fetch(`/librarySave?${query.toString()}`, { method: 'POST', body: form })
  await check(res, 'Library save')
  addDebugEntry('ui', `${existing ? 'Updated' : 'Saved'} "${meta.name}" in the library (${meta.id})`)
  return meta
}

/** Selects the cached /library/<id>/commands file on Mural, skipping rendering and uploading. */
export async function selectLibraryCommands(meta: LibraryMeta): Promise<BackendState> {
  if (isMockMode()) {
    const entry = mockLibrary.get(meta.id)
    if (!entry || entry.commands === null) {
      throw new Error('Select failed: 404 No cached commands')
    }
    return selectMockLibraryCommands(entry.commands)
  }
  const res = await fetch('/librarySelect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: meta.id }).toString(),
  })
  await check(res, 'Selecting saved drawing')
  return (await res.json()) as BackendState
}

export async function renameLibraryEntry(meta: LibraryMeta, name: string): Promise<void> {
  if (isMockMode()) {
    const entry = mockLibrary.get(meta.id)
    if (!entry) throw new Error('Rename failed: 400 Bad rename request')
    entry.meta = { ...entry.meta, name }
    return
  }
  const res = await fetch('/libraryRename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: meta.id, name }).toString(),
  })
  await check(res, 'Rename')
}

export async function deleteLibraryEntry(meta: LibraryMeta): Promise<void> {
  if (isMockMode()) {
    const entry = mockLibrary.get(meta.id)
    if (!entry) throw new Error('Delete failed: 400 Bad delete request')
    URL.revokeObjectURL(entry.sourceUrl)
    if (entry.thumbUrl) URL.revokeObjectURL(entry.thumbUrl)
    mockLibrary.delete(meta.id)
    return
  }
  const res = await fetch('/libraryDelete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: meta.id }).toString(),
  })
  await check(res, 'Delete')
}

/** Downloads the original from the board as a File, named after the entry. */
export async function fetchLibrarySource(meta: LibraryMeta): Promise<File> {
  if (isMockMode()) {
    const entry = mockLibrary.get(meta.id)
    if (!entry) throw new Error('Loading the original failed: 404 Not found')
    const ext = meta.source.split('.').pop()
    return new File([entry.source], `${meta.name}.${ext}`, { type: entry.source.type })
  }
  const res = await fetch(libraryFileUrl(meta, meta.source))
  await check(res, 'Loading the original')
  const blob = await res.blob()
  const ext = meta.source.split('.').pop()
  return new File([blob], `${meta.name}.${ext}`, { type: blob.type })
}
