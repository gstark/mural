import { useEffect, useMemo, useRef, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { PaperPlacementInstructions } from '../components/PaperSetupPanel'
import { SegmentedControl } from '../components/SegmentedControl'
import { Sheet } from '../components/Sheet'
import { showConfirm } from '../components/AlertModal'
import {
  applyDrawAreaPreset,
  cleanDecimal,
  computePaperLayout,
  createDrawAreaPreset,
  createPaperPreset,
  DEFAULT_PAPER,
  drawAreaPresetsForPaper,
  evaluatePaperKinematics,
  findPresetForPaper,
  formatDimensions,
  formatDual,
  formatMeasurement,
  formatPaperSummary,
  formatUnitValue,
  loadDrawAreaPresets,
  loadPaperPresets,
  loadSavedPaperUnit,
  PAPER_UNITS,
  resolvePaperDrawBox,
  saveDrawAreaPresets,
  savePaperPresets,
  savePaperUnit,
  unitToMm,
  type DrawAreaPreset,
  type PaperConfig,
  type PaperOrientation,
  type PaperPreset,
  type PaperUnit,
} from '../paper'
import { formatPenSpec } from '../penWidth'
import { PassBadgeList } from '../components/PassBadgeList'
import { parseJobArchive, type LoadedMuralJob } from '../jobArchive'
import { loadPlaces, type Place } from '../places'

interface Props {
  paper: PaperConfig | null
  initialPhase?: 'choose' | 'paper'
  onDraftPaperChange?: (paper: PaperConfig | null) => void
  onSelectSavedPlace?: (place: Place) => Promise<void>
  onChooseWall: () => void
  onChoosePaper: (paper: PaperConfig) => void
  onImportJob: (job: LoadedMuralJob) => Promise<void>
}

function OrientationIcon({
  orientation,
  paper,
  className = 'w-10 h-10 shrink-0',
}: {
  orientation: PaperOrientation
  paper?: PaperConfig
  className?: string
}) {
  const isLandscape = orientation === 'landscape'
  const w = isLandscape ? 36 : 24
  const h = isLandscape ? 24 : 36
  const x = (44 - w) / 2
  const y = (44 - h) / 2
  let innerX = x + 4
  let innerY = y + 4
  let innerW = w - 8
  let innerH = h - 8
  if (paper && paper.widthMm > 0 && paper.heightMm > 0) {
    const box = resolvePaperDrawBox(paper)
    innerX = x + (box.insetLeft / paper.widthMm) * w
    innerY = y + (box.insetTop / paper.heightMm) * h
    innerW = Math.max(4, (box.width / paper.widthMm) * w)
    innerH = Math.max(4, (box.height / paper.heightMm) * h)
  }
  return (
    <svg viewBox="0 0 44 44" className={className} fill="none" aria-hidden="true">
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={2.5}
        className="fill-paper stroke-ink/75"
        strokeWidth={1.6}
      />
      <rect
        x={innerX}
        y={innerY}
        width={innerW}
        height={innerH}
        rx={1}
        className="fill-marker/15 stroke-marker"
        strokeWidth={1.35}
        strokeDasharray="3 2"
      />
    </svg>
  )
}

function WallConfigIcon({ wallColor, hasPaper = false }: { wallColor?: string; hasPaper?: boolean }) {
  return (
    <svg viewBox="0 0 36 36" className="w-9 h-9 shrink-0" fill="none" aria-hidden="true">
      <rect
        x={2}
        y={4}
        width={32}
        height={28}
        rx={4}
        fill={wallColor || 'rgb(var(--wall))'}
        className="stroke-line"
        strokeWidth={1.5}
      />
      <circle cx={8} cy={9.5} r={2} className="fill-nail" />
      <circle cx={28} cy={9.5} r={2} className="fill-nail" />
      <line x1={8} y1={9.5} x2={18} y2={16} className="stroke-nail/60" strokeWidth={1.2} />
      <line x1={28} y1={9.5} x2={18} y2={16} className="stroke-nail/60" strokeWidth={1.2} />
      {hasPaper ? (
        <rect
          x={11.5}
          y={15}
          width={13}
          height={13}
          rx={1.2}
          className="fill-paper stroke-ink/75"
          strokeWidth={1.2}
        />
      ) : (
        <rect
          x={8}
          y={15}
          width={20}
          height={13}
          rx={1.5}
          className="fill-marker/10 stroke-marker"
          strokeWidth={1.2}
          strokeDasharray="3 2"
        />
      )}
    </svg>
  )
}

function PaperPresetIcon({ widthMm, heightMm }: { widthMm: number; heightMm: number }) {
  const aspect = widthMm / Math.max(1, heightMm)
  const maxBox = 24
  const w = aspect >= 1 ? maxBox : Math.max(12, Math.round(maxBox * aspect))
  const h = aspect >= 1 ? Math.max(12, Math.round(maxBox / aspect)) : maxBox
  const x = (36 - w) / 2
  const y = (36 - h) / 2
  const pad = 3
  return (
    <svg viewBox="0 0 36 36" className="w-9 h-9 shrink-0" fill="none" aria-hidden="true">
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={2}
        className="fill-paper stroke-ink/75"
        strokeWidth={1.5}
      />
      <rect
        x={x + pad}
        y={y + pad}
        width={Math.max(4, w - pad * 2)}
        height={Math.max(4, h - pad * 2)}
        rx={1}
        className="fill-marker/10 stroke-marker"
        strokeWidth={1.2}
        strokeDasharray="2.5 2"
      />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="w-5 h-5 shrink-0 text-marker"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 5v14M5 12h14" />
    </svg>
  )
}

// Step 1: pick a saved wall, a paper definition (then a drawing area), a new configuration,
// or import an offline .mural.zip archive.
export function DrawingSurfaceScreen({
  paper,
  initialPhase = 'choose',
  onDraftPaperChange,
  onSelectSavedPlace,
  onChooseWall,
  onChoosePaper,
  onImportJob,
}: Props) {
  const [phase, setPhase] = useState<'choose' | 'paper' | 'import'>(initialPhase)
  const [draftPaper, setDraftPaper] = useState<PaperConfig>(() => paper ?? { ...DEFAULT_PAPER })
  const [unit, setUnit] = useState<PaperUnit>(loadSavedPaperUnit)
  const [paperPresets, setPaperPresets] = useState<PaperPreset[]>(loadPaperPresets)
  const [drawAreaPresets, setDrawAreaPresets] = useState<DrawAreaPreset[]>(loadDrawAreaPresets)
  const [savedPlaces, setSavedPlaces] = useState<Place[]>([])
  const [applyingPlaceId, setApplyingPlaceId] = useState<string | null>(null)
  const [placeError, setPlaceError] = useState<string | null>(null)
  const [loadedJob, setLoadedJob] = useState<LoadedMuralJob | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Paper definition editor modal state
  const [paperModalMode, setPaperModalMode] = useState<'edit' | 'new' | null>(null)
  const [paperEditId, setPaperEditId] = useState<string | null>(null)
  const [paperEditName, setPaperEditName] = useState('')
  const [paperEditUnit, setPaperEditUnit] = useState<PaperUnit>(unit)
  const [paperEditWidth, setPaperEditWidth] = useState('')
  const [paperEditHeight, setPaperEditHeight] = useState('')
  const [paperEditError, setPaperEditError] = useState<string | null>(null)

  // Drawing area editor modal state
  const [areaModalMode, setAreaModalMode] = useState<'edit' | 'new' | null>(null)
  const [areaEditId, setAreaEditId] = useState<string | null>(null)
  const [areaEditName, setAreaEditName] = useState('')
  const [areaEditOrientation, setAreaEditOrientation] = useState<PaperOrientation>('landscape')
  const [areaEditType, setAreaEditType] = useState<'margin' | 'custom'>('margin')
  const [areaEditMargin, setAreaEditMargin] = useState('')
  const [areaEditWidth, setAreaEditWidth] = useState('')
  const [areaEditHeight, setAreaEditHeight] = useState('')
  const [areaEditCustomOffset, setAreaEditCustomOffset] = useState(false)
  const [areaEditOffsetX, setAreaEditOffsetX] = useState('')
  const [areaEditOffsetY, setAreaEditOffsetY] = useState('')
  const [areaEditError, setAreaEditError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    loadPlaces()
      .then((list) => {
        if (!cancelled) setSavedPlaces(list)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  function handleUnitChange(next: PaperUnit) {
    setUnit(next)
    savePaperUnit(next)
  }

  function openPaperPreset(preset: PaperPreset) {
    const next: PaperConfig = {
      widthMm: cleanDecimal(preset.widthMm),
      heightMm: cleanDecimal(preset.heightMm),
      marginMm: DEFAULT_PAPER.marginMm,
      topOffsetMm: 0,
      presetId: preset.id,
    }
    setDraftPaper(next)
    onDraftPaperChange?.(next)
    setPhase('paper')
  }

  // --- Paper definition modal handlers ---
  function openNewPaperModal() {
    setPaperModalMode('new')
    setPaperEditId(null)
    setPaperEditName('')
    setPaperEditUnit(unit)
    setPaperEditWidth(formatUnitValue(DEFAULT_PAPER.widthMm, unit))
    setPaperEditHeight(formatUnitValue(DEFAULT_PAPER.heightMm, unit))
    setPaperEditError(null)
  }

  function openEditPaperModal(preset: PaperPreset) {
    setPaperModalMode('edit')
    setPaperEditId(preset.id)
    setPaperEditName(preset.label)
    setPaperEditUnit(unit)
    setPaperEditWidth(formatUnitValue(preset.widthMm, unit))
    setPaperEditHeight(formatUnitValue(preset.heightMm, unit))
    setPaperEditError(null)
  }

  function handlePaperEditUnitChange(nextUnit: PaperUnit) {
    const parsedW = parseFloat(paperEditWidth)
    const parsedH = parseFloat(paperEditHeight)
    if (Number.isFinite(parsedW) && parsedW > 0) {
      setPaperEditWidth(formatUnitValue(unitToMm(parsedW, paperEditUnit), nextUnit))
    }
    if (Number.isFinite(parsedH) && parsedH > 0) {
      setPaperEditHeight(formatUnitValue(unitToMm(parsedH, paperEditUnit), nextUnit))
    }
    setPaperEditUnit(nextUnit)
  }

  function handleSavePaperDefinition(e: React.FormEvent) {
    e.preventDefault()
    const rawW = parseFloat(paperEditWidth)
    const rawH = parseFloat(paperEditHeight)
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
      setPaperEditError('Enter valid numeric width and height values.')
      return
    }
    const widthMm = cleanDecimal(unitToMm(rawW, paperEditUnit))
    const heightMm = cleanDecimal(unitToMm(rawH, paperEditUnit))
    if (widthMm < 50 || widthMm > 5000 || heightMm < 50 || heightMm > 5000) {
      setPaperEditError(
        `Sheet dimensions must be between ${formatMeasurement(50, paperEditUnit)} and ${formatMeasurement(5000, paperEditUnit)}.`,
      )
      return
    }
    const label = paperEditName.trim() || formatDimensions(widthMm, heightMm, paperEditUnit)

    if (paperModalMode === 'edit' && paperEditId) {
      const updated: PaperPreset = { id: paperEditId, label, widthMm, heightMm, unit: paperEditUnit }
      const next = paperPresets.map((p) => (p.id === paperEditId ? updated : p))
      setPaperPresets(next)
      savePaperPresets(next)
      setPaperModalMode(null)
    } else {
      const created = createPaperPreset(label, widthMm, heightMm, paperEditUnit)
      const next = [...paperPresets, created]
      setPaperPresets(next)
      savePaperPresets(next)
      setPaperModalMode(null)
      openPaperPreset(created)
    }
  }

  async function handleDeletePaperDefinition() {
    if (!paperEditId || paperPresets.length <= 1) return
    const target = paperPresets.find((p) => p.id === paperEditId)
    if (!target) return
    if (!(await showConfirm(`Delete "${target.label}" from your paper definitions?`, { confirmLabel: 'Delete', danger: true }))) {
      return
    }
    const next = paperPresets.filter((p) => p.id !== paperEditId)
    setPaperPresets(next)
    savePaperPresets(next)
    setPaperModalMode(null)
  }

  // --- Drawing area modal handlers ---
  function orientedSheetDims(orientation: PaperOrientation) {
    const w =
      orientation === 'landscape'
        ? Math.max(draftPaper.widthMm, draftPaper.heightMm)
        : Math.min(draftPaper.widthMm, draftPaper.heightMm)
    const h =
      orientation === 'landscape'
        ? Math.min(draftPaper.widthMm, draftPaper.heightMm)
        : Math.max(draftPaper.widthMm, draftPaper.heightMm)
    return { w, h }
  }

  function openNewDrawAreaModal() {
    const orientation: PaperOrientation = 'landscape'
    const { w, h } = orientedSheetDims(orientation)
    const defaultInset = Math.min(DEFAULT_PAPER.marginMm, Math.min(w, h) / 4)
    setAreaModalMode('new')
    setAreaEditId(null)
    setAreaEditName('')
    setAreaEditOrientation(orientation)
    setAreaEditType('custom')
    setAreaEditMargin(formatUnitValue(defaultInset, unit))
    setAreaEditWidth(formatUnitValue(Math.max(10, w - 2 * defaultInset), unit))
    setAreaEditHeight(formatUnitValue(Math.max(10, h - 2 * defaultInset), unit))
    setAreaEditCustomOffset(false)
    setAreaEditOffsetX(formatUnitValue(defaultInset, unit))
    setAreaEditOffsetY(formatUnitValue(defaultInset, unit))
    setAreaEditError(null)
  }

  function openEditDrawAreaModal(preset: DrawAreaPreset) {
    const { w, h } = orientedSheetDims(preset.orientation)
    const configured = applyDrawAreaPreset(draftPaper, preset)
    const box = resolvePaperDrawBox(configured)
    setAreaModalMode('edit')
    setAreaEditId(preset.id)
    setAreaEditName(preset.label)
    setAreaEditOrientation(preset.orientation)
    setAreaEditType(preset.mode)
    setAreaEditMargin(formatUnitValue(preset.marginMm, unit))
    setAreaEditWidth(formatUnitValue(preset.drawArea?.widthMm ?? box.width, unit))
    setAreaEditHeight(formatUnitValue(preset.drawArea?.heightMm ?? box.height, unit))
    const hasOffset = preset.drawArea?.offsetXMm !== undefined || preset.drawArea?.offsetYMm !== undefined
    setAreaEditCustomOffset(hasOffset)
    setAreaEditOffsetX(formatUnitValue(preset.drawArea?.offsetXMm ?? Math.max(0, (w - box.width) / 2), unit))
    setAreaEditOffsetY(formatUnitValue(preset.drawArea?.offsetYMm ?? Math.max(0, (h - box.height) / 2), unit))
    setAreaEditError(null)
  }

  function handleSaveDrawArea(e: React.FormEvent) {
    e.preventDefault()
    const { w: sheetW, h: sheetH } = orientedSheetDims(areaEditOrientation)
    let marginMm = 0
    let drawArea: PaperConfig['drawArea'] = null

    if (areaEditType === 'margin') {
      const rawMargin = parseFloat(areaEditMargin)
      if (!Number.isFinite(rawMargin) || rawMargin < 0) {
        setAreaEditError('Enter a valid margin (0 or greater).')
        return
      }
      marginMm = cleanDecimal(unitToMm(rawMargin, unit))
      const maxMargin = Math.max(0, Math.min(sheetW, sheetH) / 2 - 5)
      if (marginMm > maxMargin) {
        setAreaEditError(`Margin must be at most ${formatMeasurement(maxMargin, unit)} for this sheet.`)
        return
      }
    } else {
      const rawW = parseFloat(areaEditWidth)
      const rawH = parseFloat(areaEditHeight)
      if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
        setAreaEditError('Enter valid drawing width and height values.')
        return
      }
      const dw = cleanDecimal(unitToMm(rawW, unit))
      const dh = cleanDecimal(unitToMm(rawH, unit))
      if (dw < 10 || dw > sheetW + 0.5 || dh < 10 || dh > sheetH + 0.5) {
        setAreaEditError(
          `Drawing area must fit inside the ${formatDimensions(sheetW, sheetH, unit)} sheet.`,
        )
        return
      }
      if (areaEditCustomOffset) {
        const rawOx = parseFloat(areaEditOffsetX)
        const rawOy = parseFloat(areaEditOffsetY)
        if (!Number.isFinite(rawOx) || !Number.isFinite(rawOy) || rawOx < 0 || rawOy < 0) {
          setAreaEditError('Enter valid non-negative left and top offsets.')
          return
        }
        const ox = cleanDecimal(unitToMm(rawOx, unit))
        const oy = cleanDecimal(unitToMm(rawOy, unit))
        if (ox + dw > sheetW + 0.5 || oy + dh > sheetH + 0.5) {
          setAreaEditError('Offset plus drawing area exceeds the sheet edge.')
          return
        }
        drawArea = { widthMm: dw, heightMm: dh, offsetXMm: ox, offsetYMm: oy }
      } else {
        drawArea = { widthMm: dw, heightMm: dh }
      }
    }

    if (areaModalMode === 'edit' && areaEditId) {
      const existing = drawAreaPresets.find((p) => p.id === areaEditId)
      const orientLabel = areaEditOrientation === 'landscape' ? 'Landscape' : 'Portrait'
      const fallbackLabel =
        areaEditType === 'custom' && drawArea
          ? `${orientLabel} (${formatDimensions(drawArea.widthMm, drawArea.heightMm, unit)})`
          : marginMm <= 0
            ? `${orientLabel} (full sheet)`
            : `${orientLabel} (${formatMeasurement(marginMm, unit)} margin)`
      const updated: DrawAreaPreset = {
        id: areaEditId,
        label: areaEditName.trim() || fallbackLabel,
        orientation: areaEditOrientation,
        mode: areaEditType,
        marginMm,
        drawArea,
        paperPresetId: existing?.paperPresetId ?? (areaEditType === 'custom' ? (draftPaper.presetId ?? null) : null),
        builtIn: existing?.builtIn,
      }
      const next = drawAreaPresets.map((p) => (p.id === areaEditId ? updated : p))
      setDrawAreaPresets(next)
      saveDrawAreaPresets(next)
      setAreaModalMode(null)
    } else {
      const created = createDrawAreaPreset({
        label: areaEditName,
        orientation: areaEditOrientation,
        mode: areaEditType,
        marginMm,
        drawArea,
        paperPresetId: areaEditType === 'custom' ? (draftPaper.presetId ?? null) : null,
        unit,
      })
      const next = [...drawAreaPresets, created]
      setDrawAreaPresets(next)
      saveDrawAreaPresets(next)
      setAreaModalMode(null)
      const applied = applyDrawAreaPreset(draftPaper, created)
      setDraftPaper(applied)
      onChoosePaper(applied)
    }
  }

  async function handleDeleteDrawArea() {
    if (!areaEditId || drawAreaPresets.length <= 1) return
    const target = drawAreaPresets.find((p) => p.id === areaEditId)
    if (!target) return
    if (!(await showConfirm(`Delete "${target.label}" from your drawing areas?`, { confirmLabel: 'Delete', danger: true }))) {
      return
    }
    const next = drawAreaPresets.filter((p) => p.id !== areaEditId)
    setDrawAreaPresets(next)
    saveDrawAreaPresets(next)
    setAreaModalMode(null)
  }

  // Live preview PaperConfig inside the Drawing area modal
  const modalPreviewPaper = useMemo<PaperConfig | null>(() => {
    if (!areaModalMode) return null
    const { w: sheetW, h: sheetH } = orientedSheetDims(areaEditOrientation)
    if (areaEditType === 'margin') {
      const m = parseFloat(areaEditMargin)
      const marginMm = Number.isFinite(m) && m >= 0 ? Math.min(unitToMm(m, unit), Math.min(sheetW, sheetH) / 2 - 5) : 0
      return { ...draftPaper, widthMm: sheetW, heightMm: sheetH, marginMm: Math.max(0, marginMm), drawArea: null }
    }
    const rw = parseFloat(areaEditWidth)
    const rh = parseFloat(areaEditHeight)
    const dw = Number.isFinite(rw) && rw > 0 ? Math.min(sheetW, Math.max(10, unitToMm(rw, unit))) : sheetW
    const dh = Number.isFinite(rh) && rh > 0 ? Math.min(sheetH, Math.max(10, unitToMm(rh, unit))) : sheetH
    let offsetXMm: number | undefined
    let offsetYMm: number | undefined
    if (areaEditCustomOffset) {
      const ox = parseFloat(areaEditOffsetX)
      const oy = parseFloat(areaEditOffsetY)
      if (Number.isFinite(ox) && ox >= 0) offsetXMm = Math.min(Math.max(0, sheetW - dw), unitToMm(ox, unit))
      if (Number.isFinite(oy) && oy >= 0) offsetYMm = Math.min(Math.max(0, sheetH - dh), unitToMm(oy, unit))
    }
    return {
      ...draftPaper,
      widthMm: sheetW,
      heightMm: sheetH,
      marginMm: 0,
      drawArea: { widthMm: dw, heightMm: dh, offsetXMm, offsetYMm },
    }
  }, [
    areaModalMode,
    areaEditOrientation,
    areaEditType,
    areaEditMargin,
    areaEditWidth,
    areaEditHeight,
    areaEditCustomOffset,
    areaEditOffsetX,
    areaEditOffsetY,
    draftPaper,
    unit,
  ])

  async function handleQuickSelectPlace(p: Place) {
    if (!onSelectSavedPlace) return
    setApplyingPlaceId(p.id)
    setPlaceError(null)
    try {
      await onSelectSavedPlace(p)
    } catch (err) {
      setApplyingPlaceId(null)
      setPlaceError(err instanceof Error ? err.message : 'Could not apply saved wall')
    }
  }

  const importPreview = useMemo(() => {
    if (!loadedJob?.manifest.paper) return null
    const { paper: p, topDistance, safeXFraction, safeYFraction } = loadedJob.manifest
    const safeWidth = topDistance * (1 - 2 * safeXFraction)
    return {
      layout: computePaperLayout(p, topDistance, safeWidth, safeXFraction, safeYFraction),
      kinematics: evaluatePaperKinematics(p, topDistance, safeXFraction, safeYFraction),
    }
  }, [loadedJob])

  async function handleArchiveFile(file: File | null | undefined) {
    if (!file) return
    setImportError(null)
    try {
      const parsed = await parseJobArchive(file)
      setLoadedJob(parsed)
      setPhase('import')
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not read that job archive')
    }
  }

  async function handleApplyImport() {
    if (!loadedJob) return
    setImporting(true)
    setImportError(null)
    try {
      await onImportJob(loadedJob)
    } catch (err) {
      setImporting(false)
      setImportError(err instanceof Error ? err.message : 'Failed to send job to Mural')
    }
  }

  if (phase === 'import' && loadedJob) {
    const { manifest } = loadedJob
    return (
      <Card
        title="Prepared job ready"
        subtitle="Confirm the wall setup below. Mural will set the nail distance, upload the drawing, and take you straight to homing."
      >
        {loadedJob.previewDataUrl && (
          <div className="rounded-control border border-line bg-well/40 p-3 flex justify-center">
            <img
              src={loadedJob.previewDataUrl}
              alt={`Preview of ${manifest.name}`}
              className="max-h-56 w-auto rounded border border-line/60 bg-white object-contain"
            />
          </div>
        )}

        <div className="rounded-control border border-line bg-well/50 p-3.5 space-y-2 text-sm">
          <p className="font-semibold text-ink truncate">{manifest.name}</p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted">Nail distance</dt>
            <dd className="text-ink tabular-nums">{formatDual(manifest.topDistance, unit)}</dd>
            <dt className="text-muted">Surface</dt>
            <dd className="text-ink">
              {manifest.paper ? `Paper (${formatPaperSummary(manifest.paper, unit)})` : 'Full wall'}
            </dd>
            {loadedJob.layers && loadedJob.layers.length > 1 ? (
              <>
                <dt className="text-muted">Passes</dt>
                <dd className="text-ink space-y-1.5">
                  <span className="font-medium">{loadedJob.layers.length} pen passes (swap at home)</span>
                  <PassBadgeList layers={loadedJob.layers} />
                </dd>
              </>
            ) : (manifest.penSpec || manifest.penWidthMm) ? (
              <>
                <dt className="text-muted">Pen</dt>
                <dd className="text-ink">{formatPenSpec(manifest.penSpec, manifest.penWidthMm ?? undefined)}</dd>
              </>
            ) : null}
            <dt className="text-muted">Speed</dt>
            <dd className="text-ink tabular-nums">{manifest.speed} steps/s</dd>
            <dt className="text-muted">Instructions</dt>
            <dd className="text-ink tabular-nums">
              {manifest.commandCount.toLocaleString('en-US')} lines ({Math.max(1, Math.round(manifest.commandBytes / 1024))} KB)
            </dd>
          </dl>
        </div>

        {importPreview && (
          <PaperPlacementInstructions
            layout={importPreview.layout}
            unit={unit}
            kinematics={importPreview.kinematics}
          />
        )}

        {importError && <p className="text-sm text-caution">{importError}</p>}

        <Button onClick={handleApplyImport} disabled={importing}>
          {importing ? 'Setting wall distance…' : `Apply setup (${manifest.topDistance} mm) & upload`}
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            setLoadedJob(null)
            setImportError(null)
            setPhase('choose')
          }}
          disabled={importing}
        >
          Back
        </Button>
      </Card>
    )
  }

  if (phase === 'paper') {
    const selectedPreset = findPresetForPaper(paperPresets, draftPaper)
    const applicableAreas = drawAreaPresetsForPaper(drawAreaPresets, draftPaper)
    const entirePaper: PaperConfig = {
      ...draftPaper,
      marginMm: 0,
      drawArea: null,
    }
    const entireOrientation: PaperOrientation =
      entirePaper.widthMm >= entirePaper.heightMm ? 'landscape' : 'portrait'

    return (
      <>
        <Card
          title="Drawing area"
          subtitle="Draw across the entire sheet, pick a configured drawing area, or create a new one."
        >
          {/* Static display of the selected paper */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-well/50 px-3.5 py-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <PaperPresetIcon widthMm={draftPaper.widthMm} heightMm={draftPaper.heightMm} />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink truncate">
                  {selectedPreset?.label ?? 'Selected paper'}
                </p>
                <p className="text-xs text-muted tabular-nums">
                  Sheet: {formatDimensions(draftPaper.widthMm, draftPaper.heightMm, unit)}
                </p>
              </div>
            </div>
            <SegmentedControl
              ariaLabel="Measurement units"
              size="sm"
              value={unit}
              options={PAPER_UNITS.map((u) => ({ value: u, label: u }))}
              onChange={handleUnitChange}
            />
          </div>

          {/* Drawing area options */}
          <div className="space-y-2.5">
            <p className="text-sm font-medium text-ink">Drawing areas</p>

            {/* Always-present Entire paper option */}
            <button
              type="button"
              onClick={() => {
                setDraftPaper(entirePaper)
                onChoosePaper(entirePaper)
              }}
              className="w-full flex items-center gap-3 rounded-control border border-line bg-well px-3.5 py-3 text-left hover:border-marker hover:bg-line/50 transition-colors"
            >
              <OrientationIcon orientation={entireOrientation} paper={entirePaper} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-ink">Entire paper</span>
                <span className="block text-xs text-muted tabular-nums truncate">
                  Draw {formatDimensions(entirePaper.widthMm, entirePaper.heightMm, unit)} · Full sheet, no margin
                </span>
              </span>
            </button>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {applicableAreas.map((areaPreset) => {
                const configured = applyDrawAreaPreset(draftPaper, areaPreset)
                const box = resolvePaperDrawBox(configured)
                const detail =
                  areaPreset.mode === 'margin'
                    ? areaPreset.marginMm <= 0
                      ? 'Full sheet'
                      : `${formatMeasurement(areaPreset.marginMm, unit)} margin`
                    : box.isCustomOffset
                      ? `Offset ${formatMeasurement(box.insetLeft, unit)}, ${formatMeasurement(box.insetTop, unit)}`
                      : 'Centered'
                return (
                  <div
                    key={areaPreset.id}
                    className="group relative flex items-stretch rounded-control border border-line bg-well hover:border-marker transition-colors overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDraftPaper(configured)
                        onChoosePaper(configured)
                      }}
                      className="flex flex-1 min-w-0 items-center gap-3 px-3.5 py-3 text-left hover:bg-line/50 transition-colors"
                    >
                      <OrientationIcon orientation={areaPreset.orientation} paper={configured} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-ink truncate">
                          {areaPreset.label}
                        </span>
                        <span className="block text-xs text-muted tabular-nums truncate">
                          Draw {formatDimensions(box.width, box.height, unit)}
                        </span>
                        <span className="block text-xs text-muted truncate">{detail}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditDrawAreaModal(areaPreset)}
                      aria-label={`Edit ${areaPreset.label}`}
                      className="px-2.5 border-l border-line/70 text-xs font-medium text-muted hover:text-ink hover:bg-line/50 transition-colors shrink-0"
                    >
                      Edit
                    </button>
                  </div>
                )
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={openNewDrawAreaModal}
            className="w-full min-h-14 rounded-control px-3.5 py-3 bg-well/60 hover:bg-well border border-dashed border-line hover:border-marker transition-colors flex items-center gap-3 text-left"
          >
            <PlusIcon />
            <span className="min-w-0">
              <span className="block font-semibold text-ink">New drawing area</span>
              <span className="block text-xs text-muted">
                Define a custom orientation, margin, size, or offset on this sheet
              </span>
            </span>
          </button>

          <Button
            variant="secondary"
            onClick={() => {
              onDraftPaperChange?.(null)
              setPhase('choose')
            }}
          >
            Back
          </Button>
        </Card>

        {areaModalMode && (
          <Sheet
            title={areaModalMode === 'edit' ? 'Edit drawing area' : 'New drawing area'}
            onClose={() => setAreaModalMode(null)}
          >
            <form
              onSubmit={handleSaveDrawArea}
              className="bg-plaster border border-line rounded-panel p-4 sm:p-6 space-y-4"
            >
              {modalPreviewPaper && (
                <div className="flex items-center gap-3 rounded-control border border-line bg-well/50 px-3 py-2">
                  <OrientationIcon
                    orientation={areaEditOrientation}
                    paper={modalPreviewPaper}
                    className="w-12 h-12 shrink-0"
                  />
                  <div className="min-w-0 text-xs text-muted tabular-nums">
                    <p className="font-medium text-ink">
                      Sheet: {formatDimensions(modalPreviewPaper.widthMm, modalPreviewPaper.heightMm, unit)}
                    </p>
                    <p>
                      Draw:{' '}
                      {(() => {
                        const b = resolvePaperDrawBox(modalPreviewPaper)
                        return formatDimensions(b.width, b.height, unit)
                      })()}
                    </p>
                  </div>
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-sm text-muted">Name</span>
                <input
                  type="text"
                  value={areaEditName}
                  onChange={(e) => setAreaEditName(e.target.value)}
                  placeholder="Optional (auto-named from size)"
                  className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm placeholder:text-muted"
                />
              </label>

              <div className="space-y-1">
                <span className="block text-sm text-muted">Orientation</span>
                <SegmentedControl
                  ariaLabel="Drawing area orientation"
                  fullWidth
                  value={areaEditOrientation}
                  options={[
                    { value: 'landscape', label: 'Landscape' },
                    { value: 'portrait', label: 'Portrait' },
                  ]}
                  onChange={(next) => {
                    setAreaEditOrientation(next)
                    if (areaEditType === 'custom') {
                      const prevW = areaEditWidth
                      setAreaEditWidth(areaEditHeight)
                      setAreaEditHeight(prevW)
                    }
                    setAreaEditError(null)
                  }}
                />
              </div>

              <div className="space-y-1">
                <span className="block text-sm text-muted">Area type</span>
                <SegmentedControl
                  ariaLabel="Drawing area type"
                  fullWidth
                  value={areaEditType}
                  options={[
                    { value: 'margin', label: 'Uniform margin' },
                    { value: 'custom', label: 'Custom size' },
                  ]}
                  onChange={(next) => {
                    setAreaEditType(next)
                    setAreaEditError(null)
                  }}
                />
              </div>

              {areaEditType === 'margin' ? (
                <label className="block space-y-1">
                  <span className="text-sm text-muted">Margin on all sides ({unit})</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    value={areaEditMargin}
                    onChange={(e) => {
                      setAreaEditMargin(e.target.value)
                      setAreaEditError(null)
                    }}
                    className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                  />
                </label>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="block space-y-1">
                      <span className="text-sm text-muted">Draw width ({unit})</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        value={areaEditWidth}
                        onChange={(e) => {
                          setAreaEditWidth(e.target.value)
                          setAreaEditError(null)
                        }}
                        className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-sm text-muted">Draw height ({unit})</span>
                      <input
                        type="number"
                        inputMode="decimal"
                        step="any"
                        value={areaEditHeight}
                        onChange={(e) => {
                          setAreaEditHeight(e.target.value)
                          setAreaEditError(null)
                        }}
                        className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                      />
                    </label>
                  </div>

                  <div className="space-y-1">
                    <span className="block text-sm text-muted">Position on sheet</span>
                    <SegmentedControl
                      ariaLabel="Drawing area position"
                      fullWidth
                      value={areaEditCustomOffset ? 'offset' : 'centered'}
                      options={[
                        { value: 'centered', label: 'Centered' },
                        { value: 'offset', label: 'Custom offset' },
                      ]}
                      onChange={(next) => {
                        setAreaEditCustomOffset(next === 'offset')
                        setAreaEditError(null)
                      }}
                    />
                  </div>

                  {areaEditCustomOffset && (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block space-y-1">
                        <span className="text-sm text-muted">From left edge ({unit})</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          value={areaEditOffsetX}
                          onChange={(e) => {
                            setAreaEditOffsetX(e.target.value)
                            setAreaEditError(null)
                          }}
                          className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-sm text-muted">From top edge ({unit})</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          value={areaEditOffsetY}
                          onChange={(e) => {
                            setAreaEditOffsetY(e.target.value)
                            setAreaEditError(null)
                          }}
                          className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

              {areaEditError && (
                <p className="text-xs text-caution" role="alert">
                  {areaEditError}
                </p>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <Button type="button" variant="secondary" onClick={() => setAreaModalMode(null)}>
                  Cancel
                </Button>
                <Button type="submit">{areaModalMode === 'edit' ? 'Save area' : 'Save & use'}</Button>
              </div>

              {areaModalMode === 'edit' && areaEditId && drawAreaPresets.length > 1 && (
                <Button
                  type="button"
                  variant="quiet"
                  onClick={() => void handleDeleteDrawArea()}
                  className="!text-caution"
                >
                  Delete drawing area
                </Button>
              )}
            </form>
          </Sheet>
        )}
      </>
    )
  }

  return (
    <>
      <Card
        title="Where will Mural draw?"
        subtitle="Pick a wall or paper definition, or create a new configuration."
      >
        {savedPlaces.length > 0 && onSelectSavedPlace && (
          <div className="space-y-2.5">
            <p className="text-sm font-medium text-ink">Walls</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {savedPlaces.map((p) => {
                const busy = applyingPlaceId === p.id
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={applyingPlaceId !== null}
                    onClick={() => void handleQuickSelectPlace(p)}
                    className="w-full min-h-14 rounded-control px-3.5 py-3 bg-well hover:bg-line border border-line hover:border-marker transition-colors flex items-center gap-3 text-left disabled:opacity-50"
                  >
                    <WallConfigIcon wallColor={p.wallColor} hasPaper={Boolean(p.paper)} />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink truncate">{p.name}</span>
                      <span className="block text-xs text-muted truncate">
                        {p.paper ? formatPaperSummary(p.paper, unit) : 'Full wall'}
                      </span>
                    </span>
                    <span className="text-xs sm:text-sm font-medium text-ink tabular-nums whitespace-nowrap shrink-0">
                      {busy ? 'Setting…' : `${p.distance} mm`}
                    </span>
                  </button>
                )
              })}
            </div>
            {placeError && (
              <p className="text-xs text-caution" role="alert">
                {placeError}
              </p>
            )}
          </div>
        )}

        <div className={savedPlaces.length > 0 ? 'pt-3 border-t border-line space-y-2.5' : 'space-y-2.5'}>
          <p className="text-sm font-medium text-ink">Paper</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {paperPresets.map((preset) => (
              <div
                key={preset.id}
                className="flex items-stretch rounded-control border border-line bg-well hover:border-marker transition-colors overflow-hidden"
              >
                <button
                  type="button"
                  disabled={applyingPlaceId !== null}
                  onClick={() => openPaperPreset(preset)}
                  className="flex flex-1 min-w-0 min-h-14 items-center gap-3 px-3.5 py-3 text-left hover:bg-line/50 transition-colors disabled:opacity-50"
                >
                  <PaperPresetIcon widthMm={preset.widthMm} heightMm={preset.heightMm} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-ink truncate">{preset.label}</span>
                    <span className="block text-xs text-muted tabular-nums truncate">
                      {formatDimensions(preset.widthMm, preset.heightMm, unit)}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  disabled={applyingPlaceId !== null}
                  onClick={() => openEditPaperModal(preset)}
                  aria-label={`Edit ${preset.label}`}
                  className="px-2.5 border-l border-line/70 text-xs font-medium text-muted hover:text-ink hover:bg-line/50 transition-colors shrink-0 disabled:opacity-50"
                >
                  Edit
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="pt-3 border-t border-line space-y-2.5">
          <p className="text-sm font-medium text-ink">New configuration</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={applyingPlaceId !== null}
              onClick={onChooseWall}
              className="w-full min-h-14 rounded-control px-3.5 py-3 bg-well/60 hover:bg-well border border-dashed border-line hover:border-marker transition-colors flex items-center gap-3 text-left disabled:opacity-50"
            >
              <PlusIcon />
              <span className="min-w-0">
                <span className="block font-semibold text-ink">New wall configuration</span>
                <span className="block text-xs text-muted">Set nail spacing for full wall</span>
              </span>
            </button>
            <button
              type="button"
              disabled={applyingPlaceId !== null}
              onClick={openNewPaperModal}
              className="w-full min-h-14 rounded-control px-3.5 py-3 bg-well/60 hover:bg-well border border-dashed border-line hover:border-marker transition-colors flex items-center gap-3 text-left disabled:opacity-50"
            >
              <PlusIcon />
              <span className="min-w-0">
                <span className="block font-semibold text-ink">New paper configuration</span>
                <span className="block text-xs text-muted">Define a custom sheet size</span>
              </span>
            </button>
          </div>
        </div>

        <div className="pt-3 border-t border-line space-y-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            onChange={(e) => {
              void handleArchiveFile(e.target.files?.[0])
              e.target.value = ''
            }}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              void handleArchiveFile(e.dataTransfer.files?.[0])
            }}
            className={`w-full rounded-control px-4 py-4 border border-dashed transition-all text-center ${
              dragging
                ? 'border-marker bg-marker/10'
                : 'border-line bg-well/40 hover:bg-well hover:border-marker'
            }`}
          >
            <p className="text-sm font-semibold text-ink">Load prepared job (.zip)</p>
            <p className="text-xs text-muted mt-1">
              Drop or choose an offline archive to preset nail distance, paper, and commands
            </p>
          </button>
          {importError && <p className="text-xs text-caution text-center">{importError}</p>}
        </div>
      </Card>

      {paperModalMode && (
        <Sheet
          title={paperModalMode === 'edit' ? 'Edit paper size' : 'New paper size'}
          onClose={() => setPaperModalMode(null)}
        >
          <form
            onSubmit={handleSavePaperDefinition}
            className="bg-plaster border border-line rounded-panel p-4 sm:p-6 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">Units</span>
              <SegmentedControl
                ariaLabel="Paper definition units"
                size="sm"
                value={paperEditUnit}
                options={PAPER_UNITS.map((u) => ({ value: u, label: u }))}
                onChange={handlePaperEditUnitChange}
              />
            </div>

            <label className="block space-y-1">
              <span className="text-sm text-muted">Name</span>
              <input
                type="text"
                value={paperEditName}
                onChange={(e) => setPaperEditName(e.target.value)}
                placeholder='e.g. 11" × 14" Bristol'
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm placeholder:text-muted"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-sm text-muted">Width ({paperEditUnit})</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={paperEditWidth}
                  onChange={(e) => {
                    setPaperEditWidth(e.target.value)
                    setPaperEditError(null)
                  }}
                  className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm text-muted">Height ({paperEditUnit})</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={paperEditHeight}
                  onChange={(e) => {
                    setPaperEditHeight(e.target.value)
                    setPaperEditError(null)
                  }}
                  className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                />
              </label>
            </div>

            {paperEditError && (
              <p className="text-xs text-caution" role="alert">
                {paperEditError}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <Button type="button" variant="secondary" onClick={() => setPaperModalMode(null)}>
                Cancel
              </Button>
              <Button type="submit">{paperModalMode === 'edit' ? 'Save paper' : 'Add & continue'}</Button>
            </div>

            {paperModalMode === 'edit' && paperEditId && paperPresets.length > 1 && (
              <Button
                type="button"
                variant="quiet"
                onClick={() => void handleDeletePaperDefinition()}
                className="!text-caution"
              >
                Delete paper size
              </Button>
            )}
          </form>
        </Sheet>
      )}
    </>
  )
}
