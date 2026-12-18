import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { setTopDistance } from '../api'
import type { BackendState } from '../types'
import { showAlert, showConfirm } from '../components/AlertModal'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { Disclosure } from '../components/Disclosure'
import { Sheet } from '../components/Sheet'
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

const OPTIMAL_KEY = '__optimal__'
const CUSTOM_KEY = '__custom__'

function parseDistance(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const mm = Number(trimmed)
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
  const unit = useMemo(loadSavedPaperUnit, [])
  const activePaper = surfaceMode === 'paper' ? (paper ?? DEFAULT_PAPER) : null
  const optimalDistance = useMemo(
    () => (activePaper ? optimalPinDistance(activePaper, safeXFraction, safeYFraction) : null),
    [activePaper, safeXFraction, safeYFraction],
  )

  const [places, setPlaces] = useState<Place[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [previewKey, setPreviewKey] = useState<string>(() => (optimalDistance !== null ? OPTIMAL_KEY : CUSTOM_KEY))

  // Custom distance inputs
  const [customName, setCustomName] = useState('')
  const [customDistance, setCustomDistance] = useState('')
  const [customColor, setCustomColor] = useState(DEFAULT_WALL_COLOR)
  const [customError, setCustomError] = useState<string | null>(null)

  // Edit saved definition modal state
  const [editingPlace, setEditingPlace] = useState<Place | null>(null)
  const [editName, setEditName] = useState('')
  const [editDistance, setEditDistance] = useState('')
  const [editColor, setEditColor] = useState(DEFAULT_WALL_COLOR)
  const [editError, setEditError] = useState<string | null>(null)

  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)

  useEffect(() => {
    loadPlaces()
      .then((list) => {
        setPlaces(list)
        if (optimalDistance === null) {
          if (list.length > 0) setPreviewKey(list[0].id)
          else setPreviewKey(CUSTOM_KEY)
        }
        if (list.length === 0 && savedTopDistance && savedTopDistance > 0) {
          setCustomDistance(String(savedTopDistance))
        }
      })
      .catch((e) => {
        setPlaces([])
        setLoadError(e instanceof Error ? e.message : String(e))
      })
  }, [savedTopDistance, optimalDistance])

  const list = places ?? []
  const busy = busyKey !== null
  const parsedCustomDistance = parseDistance(customDistance)

  const previewTarget = useMemo(() => {
    if (previewKey === OPTIMAL_KEY && optimalDistance !== null) {
      return { label: 'Optimal', distance: optimalDistance }
    }
    if (previewKey === CUSTOM_KEY) {
      return { label: customName.trim() || 'Custom', distance: parsedCustomDistance }
    }
    const matched = list.find((p) => p.id === previewKey)
    if (matched) return { label: matched.name, distance: matched.distance }
    if (optimalDistance !== null) return { label: 'Optimal', distance: optimalDistance }
    if (list.length > 0) return { label: list[0].name, distance: list[0].distance }
    return { label: 'Custom', distance: parsedCustomDistance }
  }, [previewKey, optimalDistance, customName, parsedCustomDistance, list])

  function resolvedPaperFor(mm: number): PaperConfig | null {
    if (!activePaper) return null
    return {
      ...activePaper,
      topOffsetMm: optimalTopOffsetMm(activePaper, mm, safeXFraction, safeYFraction),
    }
  }

  const previewInfo = useMemo(() => {
    if (!activePaper || previewTarget.distance === null) return null
    const resolved: PaperConfig = {
      ...activePaper,
      topOffsetMm: optimalTopOffsetMm(activePaper, previewTarget.distance, safeXFraction, safeYFraction),
    }
    const safeWidth = previewTarget.distance * (1 - 2 * safeXFraction)
    return {
      layout: computePaperLayout(resolved, previewTarget.distance, safeWidth, safeXFraction, safeYFraction),
      kinematics: evaluatePaperKinematics(resolved, previewTarget.distance, safeXFraction, safeYFraction),
    }
  }, [activePaper, previewTarget.distance, safeXFraction, safeYFraction])

  useEffect(() => {
    onDistanceChange?.(previewTarget.distance)
  }, [previewTarget.distance, onDistanceChange])

  async function store(next: Place[]) {
    setPlaces(next)
    try {
      await savePlaces(next)
    } catch (e) {
      addDebugEntry('ui', `Saving walls failed: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  function defaultWallName(): string {
    if (activePaper) {
      return `${formatPaperSize(activePaper, unit)} ${
        activePaper.widthMm >= activePaper.heightMm ? 'landscape' : 'portrait'
      }`
    }
    return `Wall ${list.length + 1}`
  }

  async function applyDistance(key: string, mm: number, chosen: Place) {
    setBusyKey(key)
    try {
      onDone(await setTopDistance(mm), chosen)
    } catch (err) {
      setBusyKey(null)
      await showAlert(`Could not set the distance: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  async function handleUseSaved(place: Place) {
    const resolved = resolvedPaperFor(place.distance)
    const updated = markUsed(list, place.id, resolved)
    const chosen = updated.find((q) => q.id === place.id) ?? {
      ...place,
      ...(resolved ? { paper: resolved } : {}),
    }
    await store(updated)
    await applyDistance(place.id, place.distance, chosen)
  }

  async function handleUseOptimal() {
    if (optimalDistance === null || !activePaper) return
    const resolved = resolvedPaperFor(optimalDistance)!
    const existing = list.find((p) => p.distance === optimalDistance && samePaper(p.paper, resolved))
    let chosen: Place
    if (existing) {
      const updated = markUsed(list, existing.id, resolved)
      chosen = updated.find((q) => q.id === existing.id) ?? existing
      await store(updated)
    } else {
      chosen = newPlace(defaultWallName(), optimalDistance, DEFAULT_WALL_COLOR, resolved)
    }
    await applyDistance(OPTIMAL_KEY, optimalDistance, chosen)
  }

  async function handleSaveCustom() {
    if (parsedCustomDistance === null) {
      setCustomError('Enter a whole number distance between 1 and 20,000 mm.')
      return
    }
    setCustomError(null)
    const resolved = resolvedPaperFor(parsedCustomDistance)
    const created = newPlace(customName.trim() || defaultWallName(), parsedCustomDistance, customColor, resolved)
    await store([created, ...list])
    setCustomName('')
    setCustomDistance('')
    setCustomColor(DEFAULT_WALL_COLOR)
    setPreviewKey(created.id)
  }

  async function handleUseCustom() {
    if (parsedCustomDistance === null) {
      setCustomError('Enter a whole number distance between 1 and 20,000 mm.')
      return
    }
    setCustomError(null)
    const resolved = resolvedPaperFor(parsedCustomDistance)
    const chosen = newPlace(customName.trim() || defaultWallName(), parsedCustomDistance, customColor, resolved)
    await applyDistance(CUSTOM_KEY, parsedCustomDistance, chosen)
  }

  function openEditModal(place: Place) {
    setEditingPlace(place)
    setEditName(place.name)
    setEditDistance(String(place.distance))
    setEditColor(place.wallColor ?? DEFAULT_WALL_COLOR)
    setEditError(null)
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault()
    if (!editingPlace) return
    const trimmedName = editName.trim()
    if (!trimmedName) {
      setEditError('Enter a name for this configuration.')
      return
    }
    const mm = parseDistance(editDistance)
    if (mm === null) {
      setEditError('Enter a whole number distance between 1 and 20,000 mm.')
      return
    }
    const next = list.map((q) => {
      if (q.id !== editingPlace.id) return q
      const nextPaper =
        q.paper && q.distance !== mm
          ? { ...q.paper, topOffsetMm: optimalTopOffsetMm(q.paper, mm, safeXFraction, safeYFraction) }
          : q.paper
      return {
        ...q,
        name: trimmedName,
        distance: mm,
        wallColor: editColor,
        ...(nextPaper !== undefined ? { paper: nextPaper } : {}),
      }
    })
    setEditingPlace(null)
    await store(next)
  }

  async function handleDelete(place: Place) {
    if (!(await showConfirm(`Delete "${place.name}" from saved configurations?`, { confirmLabel: 'Delete', danger: true }))) {
      return
    }
    const next = list.filter((q) => q.id !== place.id)
    if (previewKey === place.id) {
      setPreviewKey(optimalDistance !== null ? OPTIMAL_KEY : next[0]?.id ?? CUSTOM_KEY)
    }
    await store(next)
  }

  const sheetLabel = activePaper ? formatPaperSize(activePaper, unit) : null
  const customPlaceholder = defaultWallName()

  return (
    <>
      <Card
        title="Specify pin distance"
        subtitle={
          sheetLabel
            ? `Choose a saved configuration, use the optimal spacing for ${sheetLabel}, or enter a custom distance.`
            : 'Choose a saved configuration or enter a custom distance between the two nails.'
        }
      >
        {places === null ? (
          <p className="text-sm text-muted">Loading saved configurations…</p>
        ) : (
          <div className="space-y-2.5">
            {/* Saved user configurations */}
            {list.map((p) => {
              const isSelected = previewKey === p.id
              const isBusy = busyKey === p.id
              return (
                <div
                  key={p.id}
                  onClick={() => setPreviewKey(p.id)}
                  className={`flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between rounded-control border px-3.5 py-3 transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-marker bg-marker/5'
                      : 'border-line bg-well/40 hover:bg-well/70'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      aria-hidden="true"
                      className="w-3.5 h-3.5 rounded-full border border-line shrink-0"
                      style={{ backgroundColor: p.wallColor ?? DEFAULT_WALL_COLOR }}
                    />
                    <div className="min-w-0">
                      <div className="font-semibold text-ink truncate">{p.name}</div>
                      <div className="text-xs text-muted tabular-nums truncate">
                        {formatDual(p.distance, unit)}
                        {!activePaper && p.paper ? ` · Paper ${formatPaperSize(p.paper, unit)}` : ''}
                      </div>
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-1.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => openEditModal(p)}
                      disabled={busy}
                      aria-label={`Edit ${p.name}`}
                      className="min-h-9 rounded-control border border-line bg-plaster px-2.5 py-1.5 text-xs font-medium text-ink hover:border-marker transition-colors disabled:opacity-40"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p)}
                      disabled={busy}
                      aria-label={`Delete ${p.name}`}
                      className="min-h-9 rounded-control border border-line bg-plaster px-2.5 py-1.5 text-xs font-medium text-caution hover:border-caution transition-colors disabled:opacity-40"
                    >
                      Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleUseSaved(p)}
                      disabled={busy}
                      aria-label={`Use ${p.name}`}
                      className="min-h-9 rounded-control bg-marker px-3.5 py-1.5 text-xs font-semibold text-marker-ink hover:bg-marker-strong transition-colors disabled:opacity-40"
                    >
                      {isBusy ? 'Setting…' : 'Use'}
                    </button>
                  </div>
                </div>
              )
            })}

            {/* Optimal configuration (paper mode) */}
            {optimalDistance !== null && sheetLabel && (
              <div
                onClick={() => setPreviewKey(OPTIMAL_KEY)}
                className={`flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between rounded-control border px-3.5 py-3 transition-colors cursor-pointer ${
                  previewKey === OPTIMAL_KEY
                    ? 'border-marker bg-marker/5'
                    : 'border-line bg-well/40 hover:bg-well/70'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">Optimal</span>
                    <span className="rounded bg-marker/15 px-1.5 py-0.5 text-[11px] font-medium text-marker">
                      Recommended
                    </span>
                  </div>
                  <div className="text-xs text-muted tabular-nums truncate">
                    {formatDual(optimalDistance, unit)} · Best belt angles for {sheetLabel}
                  </div>
                </div>

                <div
                  className="flex items-center gap-1.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => void handleUseOptimal()}
                    disabled={busy}
                    aria-label={`Use optimal distance ${optimalDistance} mm`}
                    className="min-h-9 rounded-control bg-marker px-3.5 py-1.5 text-xs font-semibold text-marker-ink hover:bg-marker-strong transition-colors disabled:opacity-40"
                  >
                    {busyKey === OPTIMAL_KEY ? 'Setting…' : 'Use'}
                  </button>
                </div>
              </div>
            )}

            {/* Custom configuration */}
            <div
              onClick={() => setPreviewKey(CUSTOM_KEY)}
              className={`rounded-control border px-3.5 py-3 space-y-3 transition-colors ${
                previewKey === CUSTOM_KEY
                  ? 'border-marker bg-marker/5'
                  : 'border-line bg-well/40 hover:bg-well/70'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-ink">Custom</div>
                  <div className="text-xs text-muted">Enter nail spacing in millimeters</div>
                </div>
                <div
                  className="flex items-center gap-1.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => void handleSaveCustom()}
                    disabled={busy || parsedCustomDistance === null}
                    className="min-h-9 rounded-control border border-line bg-plaster px-3 py-1.5 text-xs font-medium text-ink hover:border-marker transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleUseCustom()}
                    disabled={busy || parsedCustomDistance === null}
                    className="min-h-9 rounded-control bg-marker px-3.5 py-1.5 text-xs font-semibold text-marker-ink hover:bg-marker-strong transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {busyKey === CUSTOM_KEY ? 'Setting…' : 'Use'}
                  </button>
                </div>
              </div>

              <div
                className="grid grid-cols-[minmax(0,1fr)_3.75rem] gap-2.5 sm:grid-cols-[9rem_minmax(0,1fr)_3.75rem]"
                onClick={(e) => {
                  e.stopPropagation()
                  setPreviewKey(CUSTOM_KEY)
                }}
              >
                <label className="space-y-1">
                  <span className="text-xs text-muted">Distance (mm)</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={customDistance}
                    onFocus={() => setPreviewKey(CUSTOM_KEY)}
                    onChange={(e) => {
                      setCustomDistance(e.target.value)
                      setCustomError(null)
                      setPreviewKey(CUSTOM_KEY)
                    }}
                    placeholder={optimalDistance ? String(optimalDistance) : '1500'}
                    className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums placeholder:text-muted"
                  />
                </label>

                <label className="col-span-2 sm:col-span-1 sm:order-none order-last min-w-0 space-y-1">
                  <span className="text-xs text-muted">Name (for Save)</span>
                  <input
                    type="text"
                    value={customName}
                    onFocus={() => setPreviewKey(CUSTOM_KEY)}
                    onChange={(e) => {
                      setCustomName(e.target.value)
                      setPreviewKey(CUSTOM_KEY)
                    }}
                    placeholder={customPlaceholder}
                    className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm placeholder:text-muted"
                  />
                </label>

                <WallColorInput value={customColor} onChange={setCustomColor} compact />
              </div>

              {customError && (
                <p className="text-xs text-caution" role="alert">
                  {customError}
                </p>
              )}
            </div>
          </div>
        )}

        {loadError && (
          <p className="text-sm text-caution">Saved walls are not available: {loadError}</p>
        )}

        {activePaper && previewInfo && previewTarget.distance !== null && (
          <Disclosure
            title="Paper placement guide"
            summary={
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <span>
                  {previewTarget.label} · {previewTarget.distance} mm
                </span>
                {!previewInfo.kinematics.isOptimalZone && (
                  <span className="text-caution font-medium">· Check fit</span>
                )}
              </span>
            }
          >
            <PaperPlacementInstructions
              layout={previewInfo.layout}
              unit={unit}
              kinematics={previewInfo.kinematics}
            />
          </Disclosure>
        )}

        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <Button variant="secondary" onClick={onBack} disabled={busy}>
            {activePaper ? 'Back to drawing area' : 'Back'}
          </Button>
          <Button variant="quiet" onClick={() => setToolsOpen(true)} disabled={busy}>
            Motor tools
          </Button>
        </div>
      </Card>

      {editingPlace && (
        <Sheet title="Edit pin distance" onClose={() => setEditingPlace(null)}>
          <form
            onSubmit={(e) => void handleSaveEdit(e)}
            className="bg-plaster border border-line rounded-panel p-4 sm:p-5 space-y-4"
          >
            <label className="block space-y-1">
              <span className="text-sm text-muted">Name</span>
              <input
                type="text"
                value={editName}
                onChange={(e) => {
                  setEditName(e.target.value)
                  setEditError(null)
                }}
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm placeholder:text-muted"
              />
            </label>

            <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-3">
              <label className="block space-y-1">
                <span className="text-sm text-muted">Distance (mm)</span>
                <input
                  type="number"
                  inputMode="numeric"
                  value={editDistance}
                  onChange={(e) => {
                    setEditDistance(e.target.value)
                    setEditError(null)
                  }}
                  className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                />
              </label>
              <WallColorInput value={editColor} onChange={setEditColor} />
            </div>

            {editError && (
              <p className="text-xs text-caution" role="alert">
                {editError}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <Button type="button" variant="secondary" onClick={() => setEditingPlace(null)}>
                Cancel
              </Button>
              <Button type="submit">Save changes</Button>
            </div>
          </form>
        </Sheet>
      )}

      <ToolsModal isOpen={toolsOpen} onClose={() => setToolsOpen(false)} />
    </>
  )
}

function WallColorInput({
  value,
  onChange,
  compact = false,
}: {
  value: string
  onChange: (color: string) => void
  compact?: boolean
}) {
  return (
    <label className="block space-y-1">
      <span className={compact ? 'text-xs text-muted' : 'text-sm text-muted'}>Color</span>
      <input
        type="color"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Wall color"
        className={`block w-full cursor-pointer bg-well border border-line rounded-control p-1 ${
          compact ? 'h-[2.375rem]' : 'h-[2.5rem]'
        }`}
      />
    </label>
  )
}
