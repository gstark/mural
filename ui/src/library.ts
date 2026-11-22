// Drawing library on the board's SD card. The firmware only stores and serves files
// (see src/library.h); everything else happens here.
import type { AffineTransform } from './svgControl'
import type { RendererParamValue } from './renderers/index'
import { addDebugEntry } from './debugLog'

export interface LibraryMeta {
  id: string
  name: string
  /** ISO date from the browser: the ESP32 has no clock */
  created: string
  type: 'svg' | 'raster'
  /** File name of the original inside the entry, e.g. source.svg */
  source: string
  rendererId: string
  params: Record<string, RendererParamValue>
  transform: AffineTransform
}

/** What the preview screen hands over when the user accepts a drawing. */
export interface LibrarySaveRequest {
  save: boolean
  previewDataUrl: string | null
  rendererId: string
  params: Record<string, RendererParamValue>
}

const THUMB_WIDTH = 320

export function libraryFileUrl(meta: LibraryMeta, file: string): string {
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
  const res = await fetch('/libraryList')
  await check(res, 'Library list')
  const entries = (await res.json()) as LibraryMeta[]
  return entries.sort((a, b) => b.created.localeCompare(a.created))
}

export async function saveToLibrary(
  file: File,
  type: LibraryMeta['type'],
  transform: AffineTransform,
  request: LibrarySaveRequest,
  /** The entry being edited: it is overwritten, and keeps its id, name and date. */
  existing: LibraryMeta | null = null,
): Promise<LibraryMeta> {
  const meta: LibraryMeta = {
    id: existing?.id ?? newLibraryId(),
    name: existing?.name ?? nameFromFile(file),
    created: existing?.created ?? new Date().toISOString(),
    type,
    source: sourceFileName(file, type),
    rendererId: request.rendererId,
    params: request.params,
    transform,
  }
  const form = new FormData()
  form.append('meta', new Blob([JSON.stringify(meta)], { type: 'application/json' }), 'meta.json')
  form.append('source', file, meta.source)
  if (request.previewDataUrl) {
    form.append('thumb', await makeThumbnail(request.previewDataUrl), 'thumb.png')
  }
  const res = await fetch(`/librarySave?id=${meta.id}`, { method: 'POST', body: form })
  await check(res, 'Library save')
  addDebugEntry('ui', `${existing ? 'Updated' : 'Saved'} "${meta.name}" in the library (${meta.id})`)
  return meta
}

export async function renameLibraryEntry(meta: LibraryMeta, name: string): Promise<void> {
  const res = await fetch('/libraryRename', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: meta.id, name }).toString(),
  })
  await check(res, 'Rename')
}

export async function deleteLibraryEntry(meta: LibraryMeta): Promise<void> {
  const res = await fetch('/libraryDelete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id: meta.id }).toString(),
  })
  await check(res, 'Delete')
}

/** Downloads the original from the board as a File, named after the entry. */
export async function fetchLibrarySource(meta: LibraryMeta): Promise<File> {
  const res = await fetch(libraryFileUrl(meta, meta.source))
  await check(res, 'Loading the original')
  const blob = await res.blob()
  const ext = meta.source.split('.').pop()
  return new File([blob], `${meta.name}.${ext}`, { type: blob.type })
}
