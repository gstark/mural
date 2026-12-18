import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { LibraryThumbnail } from '../components/LibraryThumbnail'
import { showAlert } from '../components/AlertModal'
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
  onNewFile: (file: File) => Promise<void>
  onOpen: (meta: LibraryMeta) => void
}

// The drawing step starts at the library: saved drawings first, a new upload one tap away.
export function DrawingSelectScreen({
  paper,
  resumableJob = null,
  onResumeJob,
  onDismissResumableJob,
  onOpenPaper,
  onNewFile,
  onOpen,
}: Props) {
  const [entries, setEntries] = useState<LibraryMeta[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [openingFile, setOpeningFile] = useState(false)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const refreshLibrary = useCallback(() => {
    setLoadError(null)
    setEntries(null)
    listLibrary()
      .then(setEntries)
      .catch((e) => {
        setEntries([])
        setLoadError(e instanceof Error ? e.message : 'Could not load saved drawings')
      })
  }, [])

  useEffect(() => {
    refreshLibrary()
  }, [refreshLibrary])

  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase()
    return (entries ?? []).filter((e) => !f || e.name.toLowerCase().includes(f))
  }, [entries, filter])

  async function handlePickedFile(file: File | null | undefined) {
    if (!file) return
    setOpeningFile(true)
    try {
      await onNewFile(file)
    } catch (err) {
      await showAlert(`Could not open "${file.name}": ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setOpeningFile(false)
    }
  }

  const resumeNextIdx = resumableJob ? nextRemainingPassIndex(resumableJob, -1) : null
  const resumeNextLayer = resumableJob && resumeNextIdx !== null ? resumableJob.layers[resumeNextIdx] : null

  return (
    <Card title="What should Mural draw?" subtitle="Pick a saved drawing, or choose an SVG or image file.">
      {resumableJob && resumeNextLayer && resumeNextIdx !== null && onResumeJob && (
        <div className="rounded-control border border-marker/70 bg-marker/10 p-3.5 space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-marker">Resume multi-pass drawing</p>
              <p className="font-semibold text-ink truncate">{resumableJob.name}</p>
              <p className="text-xs text-muted">
                {resumableJob.completedIndices.length} of {resumableJob.layers.length} passes done, Mural is still homed
              </p>
            </div>
            {onDismissResumableJob && (
              <button
                type="button"
                onClick={onDismissResumableJob}
                className="min-h-8 px-2 text-xs text-muted hover:text-ink shrink-0"
              >
                Dismiss
              </button>
            )}
          </div>
          <div className="flex items-center gap-2.5 rounded-control border border-line bg-plaster px-3 py-2 text-xs">
            <span
              className="w-5 h-5 rounded-full border border-ink/25 shrink-0"
              style={{ backgroundColor: passColorHex(resumeNextLayer) }}
            />
            <div className="min-w-0 flex-1">
              <p className="font-medium text-ink truncate">
                Next: Pass {resumeNextIdx + 1}, {passDisplayName(resumeNextLayer)}{' '}
                <span className="text-muted font-normal">({LAYER_ROLE_LABELS[resumeNextLayer.role]})</span>
              </p>
              <p className="text-xs text-muted">{formatPenSpec(resumeNextLayer.pen)}</p>
            </div>
          </div>
          <Button onClick={() => onResumeJob(resumableJob, resumeNextIdx)}>
            Upload &amp; swap pen for Pass {resumeNextIdx + 1} ({passDisplayName(resumeNextLayer)})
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
          className="min-h-8 px-2 text-marker font-medium whitespace-nowrap hover:underline"
        >
          {paper ? 'Check corners / change' : 'Paper mode'}
        </button>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => {
          void handlePickedFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
        <button
          type="button"
          disabled={openingFile}
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            void handlePickedFile(e.dataTransfer.files?.[0])
          }}
          className={`min-h-12 rounded-control px-5 py-3 text-sm sm:text-base font-semibold border transition-colors shrink-0 disabled:opacity-40 ${
            dragging
              ? 'border-marker bg-marker/15 text-ink border-dashed'
              : 'bg-marker text-marker-ink border-marker hover:bg-marker-strong'
          }`}
        >
          {openingFile ? 'Opening file…' : 'New drawing (SVG or image)'}
        </button>
        {entries !== null && entries.length > 6 && (
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter saved drawings"
            aria-label="Filter saved drawings by name"
            className="w-full sm:flex-1 rounded-control bg-well border border-line px-4 py-3 text-ink placeholder:text-muted"
          />
        )}
      </div>

      {loadError && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-caution/40 bg-caution/10 px-3.5 py-2.5 text-sm text-caution" role="alert">
          <span>Could not load saved drawings ({loadError}).</span>
          <Button variant="secondary" fullWidth={false} onClick={refreshLibrary} className="min-h-9 py-1.5 px-3 text-xs">
            Retry
          </Button>
        </div>
      )}
      {entries === null && !loadError && <p className="text-muted">Loading saved drawings…</p>}
      {entries !== null && !loadError && entries.length === 0 && (
        <p className="text-muted">
          No saved drawings yet. Choose or drop an SVG or image above to get started.
        </p>
      )}
      {entries !== null && entries.length > 0 && shown.length === 0 && (
        <div className="flex items-center gap-3 text-sm text-muted">
          <span>No drawing matches &ldquo;{filter}&rdquo;.</span>
          <button
            type="button"
            onClick={() => setFilter('')}
            className="text-marker font-medium hover:underline"
          >
            Clear filter
          </button>
        </div>
      )}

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
    </Card>
  )
}
