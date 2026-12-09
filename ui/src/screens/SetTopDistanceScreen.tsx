import { useEffect, useState } from 'react'
import { setTopDistance } from '../api'
import type { BackendState } from '../types'
import { showErrorAlert } from '../components/AlertModal'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { ChoiceOption } from '../components/ChoiceOption'
import { ToolsModal } from '../components/ToolsModal'
import { addDebugEntry } from '../debugLog'
import { DEFAULT_WALL_COLOR, loadPlaces, markUsed, newPlace, savePlaces, type Place } from '../places'
import { PaperSetupPanel } from '../components/PaperSetupPanel'
import type { PaperConfig } from '../paper'

interface Props {
  /** Top distance saved on the board, or -1 / undefined when there is none */
  savedTopDistance?: number
  /** The distance that is selected or typed, or null while there is none */
  onDistanceChange?: (distance: number | null) => void
  onPaperChange?: (paper: PaperConfig | null) => void
  onDone: (state: BackendState) => void
}

const NEW = 'new'

function parseDistance(text: string): number | null {
  const mm = Number(text)
  return Number.isInteger(mm) && mm > 0 && mm <= 20000 ? mm : null
}

export function SetTopDistanceScreen({ savedTopDistance, onDistanceChange, onPaperChange, onDone }: Props) {
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>(NEW)
  const [newName, setNewName] = useState('')
  const [newDistance, setNewDistance] = useState('')
  const [newColor, setNewColor] = useState(DEFAULT_WALL_COLOR)
  const [newPaper, setNewPaper] = useState<PaperConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)

  useEffect(() => {
    loadPlaces()
      .then((list) => {
        setPlaces(list)
        if (list.length > 0) setSelected(list[0].id)
        else if (savedTopDistance && savedTopDistance > 0) setNewDistance(String(savedTopDistance))
      })
      .catch((e) => {
        setPlaces([])
        setLoadError(e instanceof Error ? e.message : String(e))
      })
  }, [savedTopDistance])

  const list = places ?? []
  const place = list.find((p) => p.id === selected) ?? null
  const distance = selected === NEW ? parseDistance(newDistance) : (place?.distance ?? null)
  const activePaper = selected === NEW ? newPaper : (place?.paper ?? null)

  // The wall diagram follows the selection.
  useEffect(() => {
    onDistanceChange?.(distance)
  }, [distance, onDistanceChange])

  useEffect(() => {
    onPaperChange?.(activePaper)
  }, [activePaper, onPaperChange])

  async function store(next: Place[]) {
    setPlaces(next)
    try {
      await savePlaces(next)
    } catch (e) {
      // The list is a convenience: a failed save must not stop the setup.
      addDebugEntry('ui', `Saving walls failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  async function handleUse() {
    if (distance === null) return
    setBusy(true)
    if (selected === NEW) {
      const name = newName.trim() || `Wall ${list.length + 1}`
      await store([newPlace(name, distance, newColor, newPaper), ...list])
    } else {
      await store(markUsed(list, selected))
    }
    onPaperChange?.(activePaper)
    try {
      onDone(await setTopDistance(distance))
    } catch (err) {
      setBusy(false)
      await showErrorAlert(`Could not set the distance: ${err}`)
    }
  }

  function handlePaperEdit(nextPaper: PaperConfig | null) {
    if (selected === NEW) {
      setNewPaper(nextPaper)
      return
    }
    if (!place) return
    const next = list.map((q) => (q.id === place.id ? { ...q, paper: nextPaper } : q))
    void store(next)
  }

  async function handleRename(p: Place) {
    const name = window.prompt('Name of this wall', p.name)?.trim()
    if (!name || name === p.name) return
    await store(list.map((q) => (q.id === p.id ? { ...q, name } : q)))
  }

  // The picker sends a change for each step of a drag: the list is saved once, when it closes.
  function handleColorChange(p: Place, wallColor: string) {
    setPlaces(list.map((q) => (q.id === p.id ? { ...q, wallColor } : q)))
  }

  async function handleDelete(p: Place) {
    if (!window.confirm(`Delete "${p.name}" from the saved walls?`)) return
    const next = list.filter((q) => q.id !== p.id)
    setSelected(next[0]?.id ?? NEW)
    await store(next)
  }

  const useLabel =
    selected === NEW
      ? distance === null
        ? 'Enter a distance'
        : `Save and use ${distance} mm`
      : `Use ${place?.name ?? 'this wall'}`

  return (
    <>
      <Card
        title="Where is Mural hanging?"
        subtitle="Pick a saved wall, or add a new one. The distance is between the two nails, in millimeters."
      >
        {places === null ? (
          <p className="text-muted">Loading saved walls…</p>
        ) : (
          <div role="radiogroup" aria-label="Walls" className="space-y-2">
            {list.map((p) => (
              <ChoiceOption key={p.id} checked={selected === p.id} onSelect={() => setSelected(p.id)}>
                <span className="font-semibold text-ink truncate">{p.name}</span>
                <span className="text-muted tabular-nums whitespace-nowrap">{p.distance} mm</span>
              </ChoiceOption>
            ))}
            <ChoiceOption checked={selected === NEW} onSelect={() => setSelected(NEW)}>
              <span className="font-semibold text-ink">New wall</span>
            </ChoiceOption>
          </div>
        )}

        {loadError && (
          <p className="text-sm text-caution">Saved walls are not available: {loadError}</p>
        )}

        {selected === NEW && places !== null && (
          <div className="grid grid-cols-[1fr_8rem_4rem] gap-3">
            <label className="space-y-1.5">
              <span className="text-sm text-muted">Name</span>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={`Wall ${list.length + 1}`}
                className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 placeholder:text-muted"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-sm text-muted">Distance (mm)</span>
              <input
                type="number"
                inputMode="numeric"
                value={newDistance}
                onChange={(e) => setNewDistance(e.target.value)}
                placeholder="1500"
                className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 tabular-nums placeholder:text-muted"
              />
            </label>
            <WallColorInput value={newColor} onChange={setNewColor} />
          </div>
        )}

        {place && (
          <div className="flex items-end gap-2">
            <WallColorInput
              value={place.wallColor ?? DEFAULT_WALL_COLOR}
              onChange={(color) => handleColorChange(place, color)}
              onBlur={() => store(list)}
            />
            <Button variant="quiet" fullWidth={false} onClick={() => handleRename(place)} disabled={busy}>
              Rename
            </Button>
            <Button variant="quiet" fullWidth={false} onClick={() => handleDelete(place)} disabled={busy} className="!text-caution">
              Delete
            </Button>
          </div>
        )}

        {places !== null && (
          <PaperSetupPanel
            paper={activePaper}
            onChange={handlePaperEdit}
            topDistance={distance}
          />
        )}

        <Button onClick={handleUse} disabled={busy || distance === null}>
          {busy ? 'Setting…' : useLabel}
        </Button>
        <Button variant="quiet" onClick={() => setToolsOpen(true)}>
          Motor tools
        </Button>
      </Card>

      <ToolsModal isOpen={toolsOpen} onClose={() => setToolsOpen(false)} />
    </>
  )
}

function WallColorInput({ value, onChange, onBlur }: { value: string; onChange: (color: string) => void; onBlur?: () => void }) {
  return (
    <label className="space-y-1.5">
      <span className="text-sm text-muted">Color</span>
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        aria-label="Wall color"
        className="block h-[3.125rem] w-16 cursor-pointer bg-well border border-line rounded-control p-1"
      />
    </label>
  )
}
