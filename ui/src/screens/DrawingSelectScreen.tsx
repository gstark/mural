import { useEffect, useMemo, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { showErrorAlert } from '../components/AlertModal'
import { libraryFileUrl, listLibrary, type LibraryMeta } from '../library'
import { formatPaperSize, type PaperConfig } from '../paper'

interface Props {
  paper: PaperConfig | null
  onOpenPaper: () => void
  onNewSvg: () => void
  onNewImage: () => void
  onOpen: (meta: LibraryMeta) => void
  onHomeAgain: () => Promise<void>
}

// The drawing step starts at the library: saved drawings first, a new upload one tap away.
export function DrawingSelectScreen({ paper, onOpenPaper, onNewSvg, onNewImage, onOpen, onHomeAgain }: Props) {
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

  return (
    <Card title="What should Mural draw?" subtitle="Pick a saved drawing, or upload a new one.">
      <div className="flex items-center justify-between gap-2 rounded-control border border-line bg-well/50 px-3 py-2 text-sm">
        <span className="text-muted truncate">
          Surface:{' '}
          <span className="text-ink font-medium">
            {paper ? `Paper (${formatPaperSize(paper)})` : 'Full wall'}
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

      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={onNewSvg}>
          New SVG
        </Button>
        <Button variant="secondary" onClick={onNewImage}>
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
          className="w-full rounded-control bg-well border border-line px-4 py-3 text-ink placeholder:text-muted"
        />
      )}

      {entries === null && <p className="text-muted">Loading saved drawings…</p>}
      {entries !== null && entries.length === 0 && (
        <p className="text-muted">
          No saved drawings yet. Each drawing you send to Mural is saved here, with its settings.
        </p>
      )}
      {entries !== null && entries.length > 0 && shown.length === 0 && <p className="text-muted">No drawing matches.</p>}

      {shown.length > 0 && (
        <ul className="grid grid-cols-2 sm:grid-cols-3 gap-3" aria-label="Saved drawings">
          {shown.map((meta) => (
            <li key={meta.id}>
              <button
                onClick={() => onOpen(meta)}
                className="w-full text-left rounded-control border border-line bg-wall hover:border-nail overflow-hidden"
              >
                <span className="block bg-white aspect-square">
                  <img
                    src={libraryFileUrl(meta, 'thumb.png')}
                    alt=""
                    className="w-full h-full object-contain"
                    loading="lazy"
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
