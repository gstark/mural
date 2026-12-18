import { useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { LibraryThumbnail } from '../components/LibraryThumbnail'
import { showAlert, showConfirm, showPrompt } from '../components/AlertModal'
import { deleteLibraryEntry, libraryFileUrl, renameLibraryEntry, type LibraryMeta } from '../library'
import { formatPenSpec } from '../penWidth'
import { RENDERERS } from '../renderers/index'

interface Props {
  meta: LibraryMeta
  /** True when cached commands on Mural match the current wall width (skips render & upload) */
  canSkipRender: boolean
  /** Uses cached commands when ready, otherwise renders with the saved settings and sends it to Mural */
  onDraw: (meta: LibraryMeta) => Promise<void>
  /** Opens the preview with the saved settings; saving there updates this entry */
  onEdit: (meta: LibraryMeta) => Promise<void>
  onChanged: (meta: LibraryMeta | null) => void
  onBack: () => void
}

function formatDate(iso: string): string {
  const d = new Date(iso)
  return isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function LibraryEntryScreen({ meta, canSkipRender, onDraw, onEdit, onChanged, onBack }: Props) {
  const [busy, setBusy] = useState(false)
  const style = RENDERERS.find((r) => r.id === meta.rendererId)?.label

  async function run(action: () => Promise<void>) {
    setBusy(true)
    try {
      await action()
    } catch (e) {
      await showAlert(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  async function handleRename() {
    const raw = await showPrompt('Name of this drawing', meta.name, { confirmLabel: 'Rename' })
    const name = raw?.trim()
    if (!name || name === meta.name) return
    await run(async () => {
      await renameLibraryEntry(meta, name)
      onChanged({ ...meta, name })
    })
  }

  async function handleDelete() {
    if (!(await showConfirm(`Delete "${meta.name}" from the library?`, { confirmLabel: 'Delete', danger: true }))) return
    await run(async () => {
      await deleteLibraryEntry(meta)
      onChanged(null)
    })
  }

  return (
    <Card title={meta.name}>
      <div className="space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_440px] lg:gap-8 lg:items-start">
        <div className="bg-paper rounded-control border border-line overflow-hidden lg:sticky lg:top-16">
          <LibraryThumbnail
            src={libraryFileUrl(meta, 'thumb.png')}
            alt={`Preview of ${meta.name}`}
            className="w-full max-h-64 sm:max-h-80 lg:max-h-[min(66dvh,680px)] object-contain"
            eager
          />
        </div>

        <div className="min-w-0 space-y-4 lg:border-l lg:border-line lg:pl-8">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted">Saved</dt>
            <dd className="text-ink">{formatDate(meta.created)}</dd>
            <dt className="text-muted">Source</dt>
            <dd className="text-ink">{meta.type === 'svg' ? 'SVG' : 'Image'}</dd>
            {style && (
              <>
                <dt className="text-muted">Style</dt>
                <dd className="text-ink">{style}</dd>
              </>
            )}
            {(meta.penSpec !== undefined || meta.penWidthMm !== undefined) && (
              <>
                <dt className="text-muted">Pen</dt>
                <dd className="text-ink">{formatPenSpec(meta.penSpec, meta.penWidthMm)}</dd>
              </>
            )}
            {canSkipRender && (
              <>
                <dt className="text-muted">Ready</dt>
                <dd className="text-ink">Cached on Mural (skips render &amp; upload)</dd>
              </>
            )}
          </dl>

          <div className="space-y-3">
            <Button onClick={() => run(() => onDraw(meta))} disabled={busy}>
              {busy ? 'Working…' : 'Draw with saved settings'}
            </Button>
            <Button variant="secondary" onClick={() => run(() => onEdit(meta))} disabled={busy}>
              Edit settings
            </Button>
            <div className="grid grid-cols-3">
              <Button variant="quiet" onClick={handleRename} disabled={busy} className="!px-2">
                Rename
              </Button>
              <a
                href={libraryFileUrl(meta, meta.source)}
                download={`${meta.name}.${meta.source.split('.').pop()}`}
                className="min-h-12 flex items-center justify-center rounded-control px-2 text-marker font-medium hover:bg-well"
              >
                Download
              </a>
              <Button variant="quiet" onClick={handleDelete} disabled={busy} className="!px-2 !text-caution">
                Delete
              </Button>
            </div>
            <Button variant="quiet" onClick={onBack} disabled={busy}>
              Back to all drawings
            </Button>
          </div>
        </div>
      </div>
    </Card>
  )
}
