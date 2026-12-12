import { useEffect, useMemo, useState } from 'react'
import { setTopDistance } from '../api'
import type { BackendState } from '../types'
import { showErrorAlert } from '../components/AlertModal'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { ChoiceOption } from '../components/ChoiceOption'
import { ToolsModal } from '../components/ToolsModal'
import { addDebugEntry } from '../debugLog'
import { DEFAULT_WALL_COLOR, loadPlaces, markUsed, newPlace, savePlaces, type Place } from '../places'
import {
  cleanDecimal,
  computePaperLayout,
  DEFAULT_PAPER,
  evaluatePaperKinematics,
  formatDual,
  formatPaperSize,
  formatUnitValue,
  loadSavedPaperUnit,
  mmToUnit,
  optimalPinDistance,
  optimalTopOffsetMm,
  PAPER_PRESETS,
  PAPER_UNITS,
  savePaperUnit,
  unitToMm,
  type PaperConfig,
  type PaperUnit,
} from '../paper'

interface Props {
  /** Top distance saved on the board, or -1 / undefined when there is none */
  savedTopDistance?: number
  /** The distance that is selected or typed, or null while there is none */
  onDistanceChange?: (distance: number | null) => void
  onDone: (state: BackendState, place: Place) => void
}

const NEW = 'new'

type SurfaceMode = 'paper' | 'wall'

function parseDistance(text: string): number | null {
  const mm = Number(text)
  return Number.isInteger(mm) && mm > 0 && mm <= 20000 ? mm : null
}

function DecimalInput({
  label,
  valueMm,
  unit,
  minMm,
  maxMm,
  onChangeMm,
}: {
  label: string
  valueMm: number
  unit: PaperUnit
  minMm: number
  maxMm: number
  onChangeMm: (mm: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const displayed = draft !== null ? draft : formatUnitValue(valueMm, unit)
  const minVal = minMm === 0 ? 0 : Math.floor(mmToUnit(minMm, unit) * 10000) / 10000
  const maxVal = Math.ceil(mmToUnit(maxMm, unit) * 10000) / 10000

  return (
    <label className="space-y-1">
      <span className="text-xs text-muted">
        {label} ({unit})
      </span>
      <input
        type="number"
        inputMode="decimal"
        step="any"
        min={minVal}
        max={maxVal}
        value={displayed}
        onFocus={() => setDraft(formatUnitValue(valueMm, unit))}
        onBlur={() => setDraft(null)}
        onChange={(e) => {
          const raw = e.target.value
          setDraft(raw)
          const parsed = parseFloat(raw)
          if (!Number.isFinite(parsed)) return
          const mm = cleanDecimal(unitToMm(parsed, unit))
          if (mm >= minMm && mm <= maxMm) onChangeMm(mm)
        }}
        className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
      />
    </label>
  )
}

export function SetTopDistanceScreen({ savedTopDistance, onDistanceChange, onDone }: Props) {
  const [places, setPlaces] = useState<Place[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string>(NEW)
  const [newMode, setNewMode] = useState<SurfaceMode>('paper')
  const [newName, setNewName] = useState('')
  const [newDistance, setNewDistance] = useState('')
  const [distanceEdited, setDistanceEdited] = useState(false)
  const [newColor, setNewColor] = useState(DEFAULT_WALL_COLOR)
  const [unit, setUnit] = useState<PaperUnit>(loadSavedPaperUnit)
  const [newPaper, setNewPaper] = useState<PaperConfig>(() => ({
    ...DEFAULT_PAPER,
    widthMm: Math.max(DEFAULT_PAPER.widthMm, DEFAULT_PAPER.heightMm),
    heightMm: Math.min(DEFAULT_PAPER.widthMm, DEFAULT_PAPER.heightMm),
  }))
  const [busy, setBusy] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)

  const optimalDistance = useMemo(
    () => (newMode === 'paper' ? optimalPinDistance(newPaper) : null),
    [newMode, newPaper],
  )

  useEffect(() => {
    loadPlaces()
      .then((list) => {
        setPlaces(list)
        if (list.length > 0) setSelected(list[0].id)
        else if (savedTopDistance && savedTopDistance > 0) {
          setNewMode('wall')
          setNewDistance(String(savedTopDistance))
        }
      })
      .catch((e) => {
        setPlaces([])
        setLoadError(e instanceof Error ? e.message : String(e))
      })
  }, [savedTopDistance])

  // Keep the distance box seeded with the optimal pin spacing until the user types their own.
  useEffect(() => {
    if (selected === NEW && newMode === 'paper' && optimalDistance !== null && !distanceEdited) {
      setNewDistance(String(optimalDistance))
    }
  }, [selected, newMode, optimalDistance, distanceEdited])

  const list = places ?? []
  const place = list.find((p) => p.id === selected) ?? null
  const distance = selected === NEW ? parseDistance(newDistance) : (place?.distance ?? null)

  // Compute optimal topOffsetMm live for a new paper setup at the selected pin distance.
  const effectivePaper = useMemo<PaperConfig | null>(() => {
    if (selected === NEW) {
      if (newMode !== 'paper') return null
      if (distance === null) return newPaper
      return { ...newPaper, topOffsetMm: optimalTopOffsetMm(newPaper, distance) }
    }
    return place?.paper ?? null
  }, [selected, newMode, newPaper, distance, place])

  const previewInfo = useMemo(() => {
    if (!effectivePaper || distance === null) return null
    const safeWidth = distance * 0.6
    return {
      layout: computePaperLayout(effectivePaper, distance, safeWidth, 0.2, 0.25),
      kinematics: evaluatePaperKinematics(effectivePaper, distance, 0.2, 0.25),
    }
  }, [effectivePaper, distance])

  // The wall diagram follows the selection.
  useEffect(() => {
    onDistanceChange?.(distance)
  }, [distance, onDistanceChange])

  function handleUnitChange(next: PaperUnit) {
    setUnit(next)
    savePaperUnit(next)
  }

  const isLandscape = newPaper.widthMm > newPaper.heightMm
  const maxMarginMm = Math.max(0, Math.min(150, (Math.min(newPaper.widthMm, newPaper.heightMm) - 10) / 2))

  function selectPreset(presetId: string) {
    if (presetId === 'custom') {
      setNewPaper((prev) => ({ ...prev, presetId: 'custom' }))
      setDistanceEdited(false)
      return
    }
    const preset = PAPER_PRESETS.find((p) => p.id === presetId)
    if (!preset) return
    const w = isLandscape ? Math.max(preset.widthMm, preset.heightMm) : Math.min(preset.widthMm, preset.heightMm)
    const h = isLandscape ? Math.min(preset.widthMm, preset.heightMm) : Math.max(preset.widthMm, preset.heightMm)
    setNewPaper((prev) => ({
      ...prev,
      widthMm: cleanDecimal(w),
      heightMm: cleanDecimal(h),
      presetId: preset.id,
    }))
    setDistanceEdited(false)
  }

  function setOrientation(landscape: boolean) {
    const short = Math.min(newPaper.widthMm, newPaper.heightMm)
    const long = Math.max(newPaper.widthMm, newPaper.heightMm)
    setNewPaper((prev) => ({
      ...prev,
      widthMm: landscape ? long : short,
      heightMm: landscape ? short : long,
    }))
    setDistanceEdited(false)
  }

  function handleSelectMode(mode: SurfaceMode) {
    setNewMode(mode)
    if (mode === 'paper') {
      setDistanceEdited(false)
    } else if (newDistance === String(optimalDistance)) {
      setNewDistance('')
    }
  }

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
    if (selected === NEW) {
      const paperToSave = newMode === 'paper' ? effectivePaper : null
      const fallbackName = paperToSave
        ? `${formatPaperSize(paperToSave, unit)} ${paperToSave.widthMm >= paperToSave.heightMm ? 'landscape' : 'portrait'}`
        : `Wall ${list.length + 1}`
      const name = newName.trim() || fallbackName
      chosen = newPlace(name, distance, newColor, paperToSave)
      await store([chosen, ...list])
    } else {
      const updated = markUsed(list, selected)
      chosen = updated.find((p) => p.id === selected) ?? place!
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

  const useLabel =
    selected === NEW
      ? distance === null
        ? 'Enter a distance'
        : `Save and use ${distance} mm`
      : `Use ${place?.name ?? 'this wall'}`

  const namePlaceholder =
    newMode === 'paper'
      ? `${formatPaperSize(newPaper, unit)} ${isLandscape ? 'landscape' : 'portrait'}`
      : `Wall ${list.length + 1}`

  return (
    <>
      <Card
        title="Where is Mural hanging?"
        subtitle="Pick a saved setup, or create a new one for Paper or On wall. The distance is between the two nails, in millimeters."
      >
        {places === null ? (
          <p className="text-muted">Loading saved walls…</p>
        ) : (
          <div role="radiogroup" aria-label="Walls" className="space-y-2">
            {list.map((p) => (
              <ChoiceOption key={p.id} checked={selected === p.id} onSelect={() => setSelected(p.id)}>
                <span className="min-w-0">
                  <span className="block font-semibold text-ink truncate">{p.name}</span>
                  {p.paper && (
                    <span className="block text-xs text-muted truncate">
                      Paper · {formatPaperSize(p.paper)}
                    </span>
                  )}
                </span>
                <span className="text-muted tabular-nums whitespace-nowrap">{p.distance} mm</span>
              </ChoiceOption>
            ))}
            <ChoiceOption checked={selected === NEW} onSelect={() => setSelected(NEW)}>
              <span className="font-semibold text-ink">New setup</span>
            </ChoiceOption>
          </div>
        )}

        {loadError && (
          <p className="text-sm text-caution">Saved walls are not available: {loadError}</p>
        )}

        {selected === NEW && places !== null && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <span className="text-sm text-muted">Drawing surface</span>
              <div role="radiogroup" aria-label="Drawing surface" className="grid grid-cols-2 gap-2">
                <ChoiceOption checked={newMode === 'paper'} onSelect={() => handleSelectMode('paper')}>
                  <span>
                    <span className="block font-semibold text-ink">Paper</span>
                    <span className="block text-xs text-muted">Optimal pins &amp; drop</span>
                  </span>
                </ChoiceOption>
                <ChoiceOption checked={newMode === 'wall'} onSelect={() => handleSelectMode('wall')}>
                  <span>
                    <span className="block font-semibold text-ink">On wall</span>
                    <span className="block text-xs text-muted">Full safe width</span>
                  </span>
                </ChoiceOption>
              </div>
            </div>

            {newMode === 'paper' && (
              <div className="space-y-3 rounded-control border border-line bg-wall/60 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-muted">Units</span>
                  <div
                    role="group"
                    aria-label="Measurement units"
                    className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs"
                  >
                    {PAPER_UNITS.map((u) => (
                      <button
                        key={u}
                        type="button"
                        aria-pressed={unit === u}
                        onClick={() => handleUnitChange(u)}
                        className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
                          unit === u ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                        }`}
                      >
                        {u}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                  <label className="space-y-1">
                    <span className="text-xs text-muted">Paper size</span>
                    <select
                      aria-label="Paper size"
                      value={newPaper.presetId ?? 'custom'}
                      onChange={(e) => selectPreset(e.target.value)}
                      className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm"
                    >
                      {PAPER_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                      <option value="custom">Custom size</option>
                    </select>
                  </label>
                  <div className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs h-[38px] items-center">
                    <button
                      type="button"
                      onClick={() => setOrientation(false)}
                      className={`px-2.5 py-1.5 rounded-control font-medium ${
                        !isLandscape ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                      }`}
                    >
                      Portrait
                    </button>
                    <button
                      type="button"
                      onClick={() => setOrientation(true)}
                      className={`px-2.5 py-1.5 rounded-control font-medium ${
                        isLandscape ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                      }`}
                    >
                      Landscape
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <DecimalInput
                    label="Width"
                    valueMm={newPaper.widthMm}
                    unit={unit}
                    minMm={50}
                    maxMm={5000}
                    onChangeMm={(mm) => {
                      setNewPaper((prev) => ({ ...prev, widthMm: mm, presetId: 'custom' }))
                      setDistanceEdited(false)
                    }}
                  />
                  <DecimalInput
                    label="Height"
                    valueMm={newPaper.heightMm}
                    unit={unit}
                    minMm={50}
                    maxMm={5000}
                    onChangeMm={(mm) => {
                      setNewPaper((prev) => ({ ...prev, heightMm: mm, presetId: 'custom' }))
                      setDistanceEdited(false)
                    }}
                  />
                  <DecimalInput
                    label="Margin"
                    valueMm={newPaper.marginMm}
                    unit={unit}
                    minMm={0}
                    maxMm={maxMarginMm}
                    onChangeMm={(mm) => {
                      setNewPaper((prev) => ({ ...prev, marginMm: mm }))
                      setDistanceEdited(false)
                    }}
                  />
                </div>

                {optimalDistance !== null && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-line/70 text-xs">
                    <span className="text-muted">
                      Optimal pin distance:{' '}
                      <strong className="text-ink tabular-nums">{formatDual(optimalDistance, 'mm')}</strong>
                    </span>
                    {distance !== optimalDistance && (
                      <button
                        type="button"
                        onClick={() => {
                          setNewDistance(String(optimalDistance))
                          setDistanceEdited(false)
                        }}
                        className="font-medium text-marker hover:underline"
                      >
                        Use {optimalDistance} mm
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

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
                  onChange={(e) => {
                    setNewDistance(e.target.value)
                    setDistanceEdited(true)
                  }}
                  placeholder={optimalDistance ? String(optimalDistance) : '1500'}
                  className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 tabular-nums placeholder:text-muted"
                />
              </label>
              <WallColorInput value={newColor} onChange={setNewColor} />
            </div>
          </div>
        )}

        {previewInfo && (
          <div className="rounded-control border border-line bg-well/50 px-3.5 py-2.5 space-y-1 text-xs">
            <p className="text-ink">
              Top of paper:{' '}
              <strong className="tabular-nums">{formatDual(previewInfo.layout.wallTopBelowNailsMm, unit)}</strong> below
              the nail line
              {previewInfo.layout.wallLeftFromLeftNailMm >= 0 && (
                <>
                  {' '}
                  · diagonal{' '}
                  <strong className="tabular-nums">
                    {formatDual(previewInfo.layout.wallDiagonalToTopCornerMm, unit)}
                  </strong>{' '}
                  from each nail
                </>
              )}
              .
            </p>
            {!previewInfo.layout.fitsSafeWidth ? (
              <p className="text-caution">
                Sheet is wider than Mural&apos;s safe width ({formatDual(previewInfo.layout.safeWidth, unit)}). Optimal
                pin distance is {previewInfo.kinematics.optimalTopDistance} mm.
              </p>
            ) : previewInfo.kinematics.isOptimalZone ? (
              <p className="text-ok">
                Optimal zone: no load speed throttling, max bot tilt {previewInfo.kinematics.maxTiltDeg.toFixed(0)}°.
              </p>
            ) : (
              <p className="text-warn">
                Custom spacing: max belt load {previewInfo.kinematics.maxLoad.toFixed(2)}×, max bot tilt{' '}
                {previewInfo.kinematics.maxTiltDeg.toFixed(0)}° (optimal is{' '}
                {previewInfo.kinematics.optimalTopDistance} mm).
              </p>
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
            <Button variant="quiet" fullWidth={false} onClick={() => handleDelete(place)} disabled={busy} className="!text-caution">
              Delete
            </Button>
          </div>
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
