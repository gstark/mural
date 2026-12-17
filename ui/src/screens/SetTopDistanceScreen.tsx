import { useEffect, useMemo, useState } from 'react'
import { setTopDistance } from '../api'
import type { BackendState } from '../types'
import { showErrorAlert } from '../components/AlertModal'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { ChoiceOption } from '../components/ChoiceOption'
import { ToolsModal } from '../components/ToolsModal'
import { PaperPlacementInstructions } from '../components/PaperSetupPanel'
import { addDebugEntry } from '../debugLog'
import { DEFAULT_WALL_COLOR, loadPlaces, markUsed, newPlace, savePlaces, type Place } from '../places'
import {
  computePaperLayout,
  DEFAULT_PAPER,
  evaluatePaperKinematics,
  formatDual,
  formatPaperSize,
  loadSavedPaperUnit,
  optimalPinDistance,
  optimalTopOffsetMm,
  type PaperConfig,
} from '../paper'

interface Props {
  /** Surface mode chosen on Step 1 */
  surfaceMode: 'wall' | 'paper'
  /** Paper configuration chosen on Step 1 when surfaceMode === 'paper' */
  paper: PaperConfig | null
  /** Top distance saved on the board, or -1 / undefined when there is none */
  savedTopDistance?: number
  safeXFraction?: number
  safeYFraction?: number
  /** The distance that is selected or typed, or null while there is none */
  onDistanceChange?: (distance: number | null) => void
  onBack: () => void
  onDone: (state: BackendState, place: Place) => void
}

const NEW = 'new'

type PaperDistanceMode = 'choose' | 'optimal' | 'custom'

function parseDistance(text: string): number | null {
  const mm = Number(text)
  return Number.isInteger(mm) && mm > 0 && mm <= 20000 ? mm : null
}

function samePaper(a: PaperConfig | null | undefined, b: PaperConfig): boolean {
  if (!a) return false
  if (
    Math.abs(a.widthMm - b.widthMm) >= 0.2 ||
    Math.abs(a.heightMm - b.heightMm) >= 0.2 ||
    Math.abs(a.marginMm - b.marginMm) >= 0.2 ||
    Math.abs(a.topOffsetMm - b.topOffsetMm) >= 0.5
  ) {
    return false
  }
  const da = a.drawArea ?? null
  const db = b.drawArea ?? null
  if (da === null && db === null) return true
  if (da === null || db === null) return false
  const sameOpt = (x?: number, y?: number) =>
    (x === undefined && y === undefined) || (x !== undefined && y !== undefined && Math.abs(x - y) < 0.2)
  return (
    Math.abs(da.widthMm - db.widthMm) < 0.2 &&
    Math.abs(da.heightMm - db.heightMm) < 0.2 &&
    sameOpt(da.offsetXMm, db.offsetXMm) &&
    sameOpt(da.offsetYMm, db.offsetYMm)
  )
}

export function SetTopDistanceScreen({
  surfaceMode,
  paper,
  savedTopDistance,
  safeXFraction = 0.2,
  safeYFraction = 0.25,
  onDistanceChange,
  onBack,
  onDone,
}: Props) {
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>(NEW)
  const [paperDistanceMode, setPaperDistanceMode] = useState<PaperDistanceMode>('choose')
  const [newName, setNewName] = useState('')
  const [newDistance, setNewDistance] = useState('')
  const [newColor, setNewColor] = useState(DEFAULT_WALL_COLOR)
  const [busy, setBusy] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)

  const unit = useMemo(loadSavedPaperUnit, [])
  const activePaper = surfaceMode === 'paper' ? (paper ?? DEFAULT_PAPER) : null
  const optimalDistance = useMemo(
    () => (activePaper ? optimalPinDistance(activePaper, safeXFraction, safeYFraction) : null),
    [activePaper, safeXFraction, safeYFraction],
  )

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

  const distance = useMemo(() => {
    if (surfaceMode === 'paper') {
      if (paperDistanceMode === 'choose') return null
      if (paperDistanceMode === 'optimal') return optimalDistance
    }
    return selected === NEW ? parseDistance(newDistance) : (place?.distance ?? null)
  }, [surfaceMode, paperDistanceMode, optimalDistance, selected, newDistance, place])

  // Auto-compute optimal drop for the chosen paper at the active pin distance.
  const resolvedPaper = useMemo<PaperConfig | null>(() => {
    if (!activePaper) return null
    if (distance === null) return activePaper
    return {
      ...activePaper,
      topOffsetMm: optimalTopOffsetMm(activePaper, distance, safeXFraction, safeYFraction),
    }
  }, [activePaper, distance, safeXFraction, safeYFraction])

  const previewInfo = useMemo(() => {
    if (!resolvedPaper || distance === null) return null
    const safeWidth = distance * (1 - 2 * safeXFraction)
    return {
      layout: computePaperLayout(resolvedPaper, distance, safeWidth, safeXFraction, safeYFraction),
      kinematics: evaluatePaperKinematics(resolvedPaper, distance, safeXFraction, safeYFraction),
    }
  }, [resolvedPaper, distance, safeXFraction, safeYFraction])

  // The wall diagram follows the active distance.
  useEffect(() => {
    onDistanceChange?.(distance)
  }, [distance, onDistanceChange])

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
    let chosen: Place
    const paperToSave = surfaceMode === 'paper' ? resolvedPaper : null

    if (surfaceMode === 'paper' && paperDistanceMode === 'optimal' && resolvedPaper) {
      const existing = list.find((p) => p.distance === distance && samePaper(p.paper, resolvedPaper))
      if (existing) {
        const updated = markUsed(list, existing.id)
        chosen = updated.find((p) => p.id === existing.id) ?? existing
        await store(updated)
      } else {
        const fallbackName = `${formatPaperSize(resolvedPaper, unit)} ${
          resolvedPaper.widthMm >= resolvedPaper.heightMm ? 'landscape' : 'portrait'
        }`
        chosen = newPlace(fallbackName, distance, DEFAULT_WALL_COLOR, resolvedPaper)
        await store([chosen, ...list])
      }
    } else if (selected === NEW) {
      const fallbackName = paperToSave
        ? `${formatPaperSize(paperToSave, unit)} ${paperToSave.widthMm >= paperToSave.heightMm ? 'landscape' : 'portrait'}`
        : `Wall ${list.length + 1}`
      chosen = newPlace(newName.trim() || fallbackName, distance, newColor, paperToSave)
      await store([chosen, ...list])
    } else {
      const updated = markUsed(list, selected).map((p) =>
        p.id === selected ? { ...p, paper: paperToSave } : p,
      )
      chosen = updated.find((p) => p.id === selected) ?? { ...place!, paper: paperToSave }
      await store(updated)
    }

    try {
      onDone(await setTopDistance(distance), chosen)
    } catch (err) {
      setBusy(false)
      await showErrorAlert(`Could not set the distance: ${err}`)
    }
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

  // -------------------------------------------------------------------------
  // Paper mode: Phase 1 — choose between computed optimal or custom distance
  // -------------------------------------------------------------------------
  if (surfaceMode === 'paper' && activePaper && optimalDistance !== null && paperDistanceMode === 'choose') {
    const sheetLabel = formatPaperSize(activePaper, unit)
    return (
      <>
        <Card
          title="Pin distance"
          subtitle={`How should Mural set the nail spacing for your ${sheetLabel} sheet?`}
        >
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => setPaperDistanceMode('optimal')}
              className="w-full rounded-control px-5 py-6 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center"
            >
              <p className="text-base font-semibold text-ink">
                Compute optimal pin distance ·{' '}
                <span className="tabular-nums">{optimalDistance} mm</span>
              </p>
              <p className="text-sm text-muted mt-1">
                {formatDual(optimalDistance, unit)} between nails for best belt angles and no speed throttling
              </p>
            </button>
            <button
              type="button"
              onClick={() => setPaperDistanceMode('custom')}
              className="w-full rounded-control px-5 py-6 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center"
            >
              <p className="text-base font-semibold text-ink">Specify my own pin distance</p>
              <p className="text-sm text-muted mt-1">
                Use nails already on your wall or enter a custom distance
              </p>
            </button>
          </div>
          <Button variant="secondary" onClick={onBack}>
            Back
          </Button>
          <Button variant="quiet" onClick={() => setToolsOpen(true)}>
            Motor tools
          </Button>
        </Card>
        <ToolsModal isOpen={toolsOpen} onClose={() => setToolsOpen(false)} />
      </>
    )
  }

  // -------------------------------------------------------------------------
  // Paper mode: Phase 2a — confirm computed optimal pin distance & placement
  // -------------------------------------------------------------------------
  if (surfaceMode === 'paper' && activePaper && optimalDistance !== null && paperDistanceMode === 'optimal') {
    const sheetLabel = formatPaperSize(activePaper, unit)

    return (
      <>
        <Card
          title={`Optimal pin distance: ${optimalDistance} mm`}
          subtitle={`Place the nails ${formatDual(optimalDistance, unit)} apart, then hang your ${sheetLabel} sheet using the measurements below.`}
        >
          {previewInfo && (
            <PaperPlacementInstructions
              layout={previewInfo.layout}
              unit={unit}
              kinematics={previewInfo.kinematics}
            />
          )}

          <Button onClick={handleUse} disabled={busy}>
            {busy ? 'Setting…' : `Use ${optimalDistance} mm`}
          </Button>
          <Button variant="secondary" onClick={() => setPaperDistanceMode('choose')} disabled={busy}>
            Back
          </Button>
          <Button variant="quiet" onClick={() => setToolsOpen(true)}>
            Motor tools
          </Button>
        </Card>
        <ToolsModal isOpen={toolsOpen} onClose={() => setToolsOpen(false)} />
      </>
    )
  }

  // -------------------------------------------------------------------------
  // Wall mode OR Paper mode Phase 2b (Specify own pin distance)
  // -------------------------------------------------------------------------
  const isPaperCustom = surfaceMode === 'paper' && activePaper !== null
  const useLabel =
    selected === NEW
      ? distance === null
        ? 'Enter a distance'
        : `Save and use ${distance} mm`
      : `Use ${place?.name ?? 'this wall'}`

  const namePlaceholder = isPaperCustom
    ? `${formatPaperSize(activePaper, unit)} ${activePaper.widthMm >= activePaper.heightMm ? 'landscape' : 'portrait'}`
    : `Wall ${list.length + 1}`

  return (
    <>
      <Card
        title={isPaperCustom ? 'Specify pin distance' : 'Where is Mural hanging?'}
        subtitle={
          isPaperCustom
            ? `Pick a saved wall or enter your nail spacing in millimeters. Mural optimizes the paper drop automatically for ${formatPaperSize(activePaper, unit)}.`
            : 'Pick a saved wall, or enter the distance between the two nails in millimeters.'
        }
      >
        {places === null ? (
          <p className="text-muted">Loading saved walls…</p>
        ) : (
          <div role="radiogroup" aria-label="Walls" className="space-y-2">
            {list.map((p) => (
              <ChoiceOption key={p.id} checked={selected === p.id} onSelect={() => setSelected(p.id)}>
                <span className="min-w-0">
                  <span className="block font-semibold text-ink truncate">{p.name}</span>
                  {!isPaperCustom && p.paper && (
                    <span className="block text-xs text-muted truncate">
                      Last used with {formatPaperSize(p.paper)} paper
                    </span>
                  )}
                </span>
                <span className="text-muted tabular-nums whitespace-nowrap">{p.distance} mm</span>
              </ChoiceOption>
            ))}
            <ChoiceOption checked={selected === NEW} onSelect={() => setSelected(NEW)}>
              <span className="font-semibold text-ink">
                {isPaperCustom ? 'Custom distance' : 'New wall'}
              </span>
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
                placeholder={namePlaceholder}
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
                placeholder={optimalDistance ? String(optimalDistance) : '1500'}
                className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 tabular-nums placeholder:text-muted"
              />
            </label>
            <WallColorInput value={newColor} onChange={setNewColor} />
          </div>
        )}

        {isPaperCustom && previewInfo && (
          <div className="space-y-2">
            <PaperPlacementInstructions
              layout={previewInfo.layout}
              unit={unit}
              kinematics={previewInfo.kinematics}
            />
            {optimalDistance !== null && distance !== optimalDistance && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                <span>
                  Optimal pin distance for this sheet:{' '}
                  <strong className="text-ink tabular-nums">{formatDual(optimalDistance, 'mm')}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setPaperDistanceMode('optimal')}
                  className="font-medium text-marker hover:underline"
                >
                  Switch to {optimalDistance} mm
                </button>
              </div>
            )}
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
            <Button
              variant="quiet"
              fullWidth={false}
              onClick={() => handleDelete(place)}
              disabled={busy}
              className="!text-caution"
            >
              Delete
            </Button>
          </div>
        )}

        <Button onClick={handleUse} disabled={busy || distance === null}>
          {busy ? 'Setting…' : useLabel}
        </Button>
        <Button
          variant="secondary"
          onClick={() => (isPaperCustom ? setPaperDistanceMode('choose') : onBack())}
          disabled={busy}
        >
          Back
        </Button>
        <Button variant="quiet" onClick={() => setToolsOpen(true)}>
          Motor tools
        </Button>
      </Card>

      <ToolsModal isOpen={toolsOpen} onClose={() => setToolsOpen(false)} />
    </>
  )
}

function WallColorInput({
  value,
  onChange,
  onBlur,
}: {
  value: string
  onChange: (color: string) => void
  onBlur?: () => void
}) {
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
