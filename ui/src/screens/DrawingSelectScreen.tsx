import { useEffect, useMemo, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { LibraryThumbnail } from '../components/LibraryThumbnail'
import { showErrorAlert } from '../components/AlertModal'
import { libraryFileUrl, listLibrary, type LibraryMeta } from '../library'
import { formatPaperSummary, type PaperConfig } from '../paper'
import { formatPenSpec } from '../penWidth'
import {
  LAYER_ROLE_LABELS,
  nextRemainingPassIndex,
  passColorHex,
  passDisplayName,
  type MultiPassJob,
} from '../multiPass'

interface Props {
  paper: PaperConfig | null
  /** Saved in-progress multi-pass job recovered from IndexedDB after a reload while homed. */
  resumableJob?: MultiPassJob | null
  onResumeJob?: (job: MultiPassJob, nextPassIndex: number) => void
  onDismissResumableJob?: () => void
  onOpenPaper: () => void
  onNewSvg: () => void
  onNewImage: () => void
  onOpen: (meta: LibraryMeta) => void
  onHomeAgain: () => Promise<void>
}

// The drawing step starts at the library: saved drawings first, a new upload one tap away.
export function DrawingSelectScreen({
  paper,
  resumableJob = null,
  onResumeJob,
  onDismissResumableJob,
  onOpenPaper,
  onNewSvg,
  onNewImage,
  onOpen,
  onHomeAgain,
}: Props) {
  const [entries, setEntries] = useState<LibraryMeta[] | null>(null)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    listLibrary()
      .then(setEntries)
      .catch((e) => {
        setEntries([])
        void showErrorAlert(e instanceof Error ? e.message : 'Could not load the library')
      })
  }, [])

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return (entries ?? []).filter((e) => !f || e.name.toLowerCase().includes(f))
  }, [entries, filter])

  async function handleHomeAgain() {
    setBusy(true)
    try {
      await onHomeAgain()
    } finally {
      setBusy(false)
    }
  }

  const resumeNextIdx = resumableJob ? nextRemainingPassIndex(resumableJob, -1) : null
  const resumeNextLayer = resumableJob && resumeNextIdx !== null ? resumableJob.layers[resumeNextIdx] : null

  return (
    <Card title="What should Mural draw?" subtitle="Pick a saved drawing, or upload a new one.">
      {resumableJob && resumeNextLayer && resumeNextIdx !== null && onResumeJob && (
        <div className="rounded-control border border-marker/70 bg-marker/10 p-3.5 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-marker">
                Resume multi-pass drawing
              </p>
              <p className="font-semibold text-ink truncate">{resumableJob.name}</p>
              <p className="text-xs text-muted">
                {resumableJob.completedIndices.length} of {resumableJob.layers.length} passes done · Mural is still homed
              </p>
            </div>
            {onDismissResumableJob && (
              <button
                type="button"
                onClick={onDismissResumableJob}
                className="text-xs text-muted hover:text-ink shrink-0"
              >
                Dismiss
              </button>
            )}
          </div>
          <div className="flex items-center gap-2.5 rounded-[6px] border border-line bg-plaster px-2.5 py-2 text-xs">
            <span
              className="w-5 h-5 rounded-full border border-ink/25 shrink-0"
              style={{ backgroundColor: passColorHex(resumeNextLayer) }}
            />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink truncate">
                Next: Pass {resumeNextIdx + 1} · {passDisplayName(resumeNextLayer)}{' '}
                <span className="text-muted font-normal">({LAYER_ROLE_LABELS[resumeNextLayer.role]})</span>
              </p>
              <p className="text-[11px] text-muted">{formatPenSpec(resumeNextLayer.pen)}</p>
            </div>
          </div>
          <Button onClick={() => onResumeJob(resumableJob, resumeNextIdx)}>
            Upload & swap pen for Pass {resumeNextIdx + 1} ({passDisplayName(resumeNextLayer)})
          </Button>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 rounded-control border border-line bg-well/50 px-3 py-2 text-sm">
        <span className="text-muted truncate">
          Surface:{' '}
          <span className="text-ink font-medium">
            {paper ? `Paper (${formatPaperSummary(paper)})` : 'Full wall'}
          </span>
        </span>
        <button
          type="button"
          onClick={onOpenPaper}
          className="text-marker font-medium whitespace-nowrap hover:underline"
        >
          {paper ? 'Check corners / change' : 'Paper mode'}
        </button>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:shrink-0">
          <Button variant="secondary" fullWidth={false} onClick={onNewSvg} className="w-full sm:w-auto">
            New SVG
          </Button>
          <Button variant="secondary" fullWidth={false} onClick={onNewImage} className="w-full sm:w-auto">
            New image
          </Button>
        </div>
        {entries !== null && entries.length > 6 && (
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter by name"
            aria-label="Filter saved drawings by name"
            className="w-full sm:flex-1 rounded-control bg-well border border-line px-4 py-3 text-ink placeholder:text-muted"
          />
        )}
      </div>

      {entries === null && <p className="text-muted">Loading saved drawings…</p>}
      {entries !== null && entries.length === 0 && (
        <p className="text-muted">
          No saved drawings yet. Each drawing you send to Mural is saved here, with its settings.
        </p>
      )}
      {entries !== null && entries.length > 0 && shown.length === 0 && <p className="text-muted">No drawing matches.</p>}

      {shown.length > 0 && (
        <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6 gap-3 sm:gap-4" aria-label="Saved drawings">
          {shown.map((meta) => (
            <li key={meta.id}>
              <button
                onClick={() => onOpen(meta)}
                className="w-full text-left rounded-control border border-line bg-wall hover:border-nail overflow-hidden"
              >
                <span className="block bg-white aspect-square">
                  <LibraryThumbnail
                    src={libraryFileUrl(meta, 'thumb.png')}
                    alt=""
                    className="w-full h-full object-contain"
                  />
                </span>
                <span className="block px-3 py-2 text-sm font-medium text-ink truncate">{meta.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Button variant="quiet" onClick={handleHomeAgain} disabled={busy}>
        {busy ? 'Working…' : 'Home again'}
      </Button>
    </Card>
  )
}
