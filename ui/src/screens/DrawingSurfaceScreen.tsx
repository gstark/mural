import { useEffect, useMemo, useRef, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { PaperPlacementInstructions, PaperSetupPanel } from '../components/PaperSetupPanel'
import { DrawPillBadge, PaperPillBadge } from '../components/PaperSizeBadges'
import {
  computePaperLayout,
  DEFAULT_PAPER,
  evaluatePaperKinematics,
  formatDimensions,
  formatDual,
  formatPaperSize,
  formatPaperSummary,
  loadSavedPaperUnit,
  orientPaperConfig,
  resolvePaperDrawBox,
  type PaperConfig,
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
}: {
  orientation: 'landscape' | 'portrait'
  paper?: PaperConfig
}) {
  const isLandscape = orientation === 'landscape'
  const w = isLandscape ? 38 : 26
  const h = isLandscape ? 26 : 38
  const x = (44 - w) / 2
  const y = (44 - h) / 2
  let innerX = x + 5
  let innerY = y + 5
  let innerW = w - 10
  let innerH = h - 10
  if (paper && paper.widthMm > 0 && paper.heightMm > 0) {
    const box = resolvePaperDrawBox(paper)
    innerX = x + (box.insetLeft / paper.widthMm) * w
    innerY = y + (box.insetTop / paper.heightMm) * h
    innerW = Math.max(4, (box.width / paper.widthMm) * w)
    innerH = Math.max(4, (box.height / paper.heightMm) * h)
  }
  return (
    <svg
      viewBox="0 0 44 44"
      className="w-11 h-11 mx-auto text-muted group-hover:text-marker transition-colors"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={2.5}
        className="fill-paper stroke-ink/75"
        strokeWidth={1.75}
      />
      <rect
        x={innerX}
        y={innerY}
        width={innerW}
        height={innerH}
        rx={1}
        className="fill-marker/10 stroke-marker"
        strokeWidth={1.35}
        strokeDasharray="3 2"
      />
    </svg>
  )
}

// Step 1: pick Full wall or Paper before setting the pin distance, or import an offline .mural.zip
// archive to preset the wall, upload commands, and jump straight to homing.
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
  const [savedPlaces, setSavedPlaces] = useState<Place[]>([])
  const [applyingPlaceId, setApplyingPlaceId] = useState<string | null>(null)
  const [placeError, setPlaceError] = useState<string | null>(null)
  const [loadedJob, setLoadedJob] = useState<LoadedMuralJob | null>(null)
  const [importError, setImportError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const [dragging, setDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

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

  function pickOrientation(landscape: boolean) {
    const oriented = orientPaperConfig(draftPaper, landscape)
    setDraftPaper(oriented)
    onChoosePaper(oriented)
  }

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
        subtitle="Confirm the wall setup below. Mural will set the pin distance, upload the drawing, and take you straight to homing."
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
            <dt className="text-muted">Pin distance</dt>
            <dd className="text-ink tabular-nums">{formatDual(manifest.topDistance, unit)}</dd>
            <dt className="text-muted">Surface</dt>
            <dd className="text-ink">
              {manifest.paper ? `Paper · ${formatPaperSummary(manifest.paper, unit)}` : 'Full wall'}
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
    const landscapePaper = orientPaperConfig(draftPaper, true)
    const portraitPaper = orientPaperConfig(draftPaper, false)
    const landscapeLabel = formatPaperSize(landscapePaper, unit)
    const portraitLabel = formatPaperSize(portraitPaper, unit)
    const landscapeDrawBox = resolvePaperDrawBox(landscapePaper)
    const portraitDrawBox = resolvePaperDrawBox(portraitPaper)

    return (
      <Card title="Paper size" subtitle="Choose your sheet size and drawing area, then pick an orientation.">
        <PaperSetupPanel
          paper={draftPaper}
          onChange={(next) => {
            if (next) {
              setDraftPaper(next)
              onDraftPaperChange?.(next)
            }
          }}
          topDistance={null}
          hideModeToggle
          hideOrientationToggle
          onUnitChange={setUnit}
        />
        <div className="grid grid-cols-2 gap-3 pt-1">
          <button
            type="button"
            onClick={() => pickOrientation(true)}
            className="group rounded-control px-4 py-5 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center space-y-2"
          >
            <OrientationIcon orientation="landscape" paper={landscapePaper} />
            <div className="space-y-1.5">
              <p className="text-base font-semibold text-ink">Landscape</p>
              <div className="flex flex-col items-center gap-1">
                <PaperPillBadge label={`Paper ${landscapeLabel}`} className="text-[10px]" />
                <DrawPillBadge
                  label={`Draw ${formatDimensions(landscapeDrawBox.width, landscapeDrawBox.height, unit)}`}
                  className="text-[10px]"
                />
              </div>
            </div>
          </button>
          <button
            type="button"
            onClick={() => pickOrientation(false)}
            className="group rounded-control px-4 py-5 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center space-y-2"
          >
            <OrientationIcon orientation="portrait" paper={portraitPaper} />
            <div className="space-y-1.5">
              <p className="text-base font-semibold text-ink">Portrait</p>
              <div className="flex flex-col items-center gap-1">
                <PaperPillBadge label={`Paper ${portraitLabel}`} className="text-[10px]" />
                <DrawPillBadge
                  label={`Draw ${formatDimensions(portraitDrawBox.width, portraitDrawBox.height, unit)}`}
                  className="text-[10px]"
                />
              </div>
            </div>
          </button>
        </div>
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
    )
  }

  return (
    <Card
      title="Where will Mural draw?"
      subtitle={
        savedPlaces.length > 0
          ? 'Pick a saved wall to jump right in, or set up a new surface.'
          : 'Draw on the whole wall, or on a sheet of paper taped to it.'
      }
    >
      {savedPlaces.length > 0 && onSelectSavedPlace && (
        <div className="space-y-2.5">
          <p className="text-sm font-medium text-ink">Saved walls</p>
          <div className="space-y-2">
            {savedPlaces.slice(0, 4).map((p) => {
              const busy = applyingPlaceId === p.id
              return (
                <button
                  key={p.id}
                  type="button"
                  disabled={applyingPlaceId !== null}
                  onClick={() => void handleQuickSelectPlace(p)}
                  className="w-full min-h-14 rounded-control px-4 py-3 bg-well hover:bg-line border border-line hover:border-marker transition-colors flex items-center justify-between gap-3 text-left disabled:opacity-50"
                >
                  <span className="min-w-0">
                    <span className="block font-semibold text-ink truncate">{p.name}</span>
                    <span className="block text-xs text-muted truncate">
                      {p.paper ? `Paper: ${formatPaperSummary(p.paper, unit)}` : 'Full wall'}
                    </span>
                  </span>
                  <span className="text-sm font-medium text-ink tabular-nums whitespace-nowrap">
                    {busy ? 'Setting…' : `${p.distance} mm`}
                  </span>
                </button>
              )
            })}
          </div>
          {placeError && <p className="text-xs text-caution" role="alert">{placeError}</p>}
        </div>
      )}

      <div className={savedPlaces.length > 0 ? 'pt-3 border-t border-line space-y-2.5' : 'space-y-3'}>
        {savedPlaces.length > 0 && <p className="text-sm font-medium text-ink">New setup</p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={applyingPlaceId !== null}
            onClick={onChooseWall}
            className="w-full rounded-control px-4 py-5 bg-well hover:bg-line border border-line hover:border-marker transition-all text-left disabled:opacity-50"
          >
            <p className="text-base font-semibold text-ink">Full wall</p>
            <p className="text-xs sm:text-sm text-muted mt-1">Draw across Mural&apos;s full safe width</p>
          </button>
          <button
            type="button"
            disabled={applyingPlaceId !== null}
            onClick={() => {
              onDraftPaperChange?.(draftPaper)
              setPhase('paper')
            }}
            className="w-full rounded-control px-4 py-5 bg-well hover:bg-line border border-line hover:border-marker transition-all text-left disabled:opacity-50"
          >
            <p className="text-base font-semibold text-ink">Paper</p>
            <p className="text-xs sm:text-sm text-muted mt-1">
              {paper
                ? `Choose sheet size (last used ${formatPaperSummary(paper, unit)})`
                : 'Choose sheet size, orientation, and nail spacing'}
            </p>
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
            Drop or choose an offline archive to preset pin distance, paper, and commands
          </p>
        </button>
        {importError && <p className="text-xs text-caution text-center">{importError}</p>}
      </div>
    </Card>
  )
}
