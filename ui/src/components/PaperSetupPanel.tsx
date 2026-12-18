import { useEffect, useMemo, useRef, useState } from 'react'
import { UndoControls } from './UndoControls'
import { drawBadgeLabel, paperBadgeLabel, SvgPillBadge } from './PaperSizeBadges'
import { Button } from './Button'
import { SegmentedControl } from './SegmentedControl'
import { Sheet } from './Sheet'
import { showConfirm } from './AlertModal'
import {
  clampPaperDrawArea,
  cleanDecimal,
  clonePaperConfig,
  computePaperLayout,
  createPaperPreset,
  DEFAULT_PAPER,
  evaluatePaperKinematics,
  findPresetForPaper,
  formatDimensions,
  formatDual,
  formatMeasurement,
  formatUnitValue,
  loadPaperPresets,
  loadSavedPaperUnit,
  mmToUnit,
  optimalTopOffsetMm,
  orientPaperConfig,
  PAPER_UNITS,
  resolvePaperDrawBox,
  savePaperPresets,
  savePaperUnit,
  secondaryUnitFor,
  unitToMm,
  type PaperConfig,
  type PaperKinematicsSummary,
  type PaperLayout,
  type PaperPreset,
  type PaperUnit,
} from '../paper'

interface Props {
  paper: PaperConfig | null
  onChange: (paper: PaperConfig | null) => void
  /** Distance between nails [mm], when known */
  topDistance: number | null
  safeXFraction?: number
  safeYFraction?: number
  /** Hide the top Full wall / Paper toggle when the parent screen already chose Paper mode */
  hideModeToggle?: boolean
  /** Hide the Portrait / Landscape toggle when the parent screen provides orientation action buttons */
  hideOrientationToggle?: boolean
  /** Open the "New paper size" modal automatically when this panel mounts */
  autoOpenNewModal?: boolean
  /** Notify parent when the measurement unit changes */
  onUnitChange?: (unit: PaperUnit) => void
}

function DimBadge({
  cx,
  cy,
  primary,
  secondary,
  fontSize,
  width,
  height,
  borderColor = 'rgb(var(--marker))',
}: {
  cx: number
  cy: number
  primary: string
  secondary: string
  fontSize: number
  width: number
  height: number
  borderColor?: string
}) {
  return (
    <g>
      <rect
        x={cx - width / 2}
        y={cy - height / 2}
        width={width}
        height={height}
        rx={height * 0.22}
        fill="rgb(var(--plaster))"
        stroke={borderColor}
        strokeWidth={fontSize * 0.06}
      />
      <text
        x={cx}
        y={cy - fontSize * 0.45}
        textAnchor="middle"
        dominantBaseline="central"
        fill="rgb(var(--ink))"
        fontSize={fontSize}
        fontWeight="700"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {primary}
      </text>
      <text
        x={cx}
        y={cy + fontSize * 0.55}
        textAnchor="middle"
        dominantBaseline="central"
        fill="rgb(var(--muted))"
        fontSize={fontSize * 0.78}
        fontWeight="500"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {secondary}
      </text>
    </g>
  )
}

export function PaperPlacementDiagram({ layout, unit = 'in' }: { layout: PaperLayout; unit?: PaperUnit }) {
  const {
    topDistance,
    minSafeY,
    paperWidth,
    paperHeight,
    wallLeftFromLeftNailMm,
    wallRightFromRightNailMm,
    wallTopBelowNailsMm,
    wallDiagonalToTopCornerMm,
  } = layout
  const padX = Math.max(150, topDistance * 0.16)
  const padTop = Math.max(105, topDistance * 0.095)
  const padBottom = Math.max(125, topDistance * 0.12)
  const totalW = topDistance + padX * 2
  const totalH = padTop + wallTopBelowNailsMm + paperHeight + padBottom

  const nailL = padX
  const nailR = padX + topDistance
  const centerX = padX + topDistance / 2
  const paperX = padX + wallLeftFromLeftNailMm
  const paperY = padTop + wallTopBelowNailsMm
  const paperRight = paperX + paperWidth
  const canvasX = padX + layout.minSafeX + layout.canvasLeft
  const canvasY = padTop + minSafeY + layout.canvasTop
  const canvasCenterX = canvasX + layout.canvasWidth / 2

  // Scale strokes and typography relative to viewBox so labels stay large and legible on any wall size.
  const scaleUnit = Math.max(totalW, totalH)
  const stroke = scaleUnit * 0.0028
  const arrow = scaleUnit * 0.012
  const fs = scaleUnit * 0.032
  const badgeW = fs * 6.4
  const badgeH = fs * 2.55

  const secondaryUnit = secondaryUnitFor(unit)
  const fmtPrimary = (mm: number) => formatMeasurement(mm, unit)
  const fmtSecondary = (mm: number) => formatMeasurement(mm, secondaryUnit)

  const sideDimY = paperY + paperHeight * 0.58
  const showSideDims = wallLeftFromLeftNailMm > 10
  // Keep side badges clear of the paper edges even on wide sheets.
  const leftBadgeX = Math.min((nailL + paperX) / 2, paperX - badgeW / 2 - scaleUnit * 0.015)
  const rightBadgeX = Math.max((paperRight + nailR) / 2, paperRight + badgeW / 2 + scaleUnit * 0.015)
  const topDropMidY = (padTop + paperY) / 2
  const leftDiagMidX = (nailL + paperX) / 2
  const rightDiagMidX = (nailR + paperRight) / 2

  // Helper to draw a line with arrowheads at both ends along any angle.
  const diagonalArrow = (x1: number, y1: number, x2: number, y2: number) => {
    const dx = x2 - x1
    const dy = y2 - y1
    const len = Math.hypot(dx, dy)
    if (len < 1) return null
    const ux = dx / len
    const uy = dy / len
    const px = -uy
    const py = ux
    const sx = x1 + ux * stroke * 3
    const sy = y1 + uy * stroke * 3
    const ex = x2 - ux * stroke * 3
    const ey = y2 - uy * stroke * 3
    const aLen = arrow
    const aWid = arrow * 0.65
    return (
      <g stroke="rgb(var(--ok))" strokeWidth={stroke * 1.4} fill="none">
        <line x1={sx} y1={sy} x2={ex} y2={ey} />
        <polyline
          points={`${sx + ux * aLen + px * aWid},${sy + uy * aLen + py * aWid} ${sx},${sy} ${sx + ux * aLen - px * aWid},${sy + uy * aLen - py * aWid}`}
        />
        <polyline
          points={`${ex - ux * aLen + px * aWid},${ey - uy * aLen + py * aWid} ${ex},${ey} ${ex - ux * aLen - px * aWid},${ey - uy * aLen - py * aWid}`}
        />
      </g>
    )
  }

  return (
    <svg
      viewBox={`0 0 ${totalW} ${totalH}`}
      className="w-full max-h-72 rounded-control border border-line bg-wall"
      role="img"
      aria-label="Paper placement diagram with measurements from the two wall nails"
    >
      {/* Top nail-to-nail dashed line */}
      <line
        x1={nailL}
        y1={padTop}
        x2={nailR}
        y2={padTop}
        stroke="rgb(var(--nail))"
        strokeOpacity="0.55"
        strokeWidth={stroke}
        strokeDasharray={`${stroke * 3} ${stroke * 3}`}
      />
      {/* Vertical plumb lines straight down from each nail */}
      <line
        x1={nailL}
        y1={padTop}
        x2={nailL}
        y2={paperY + paperHeight}
        stroke="rgb(var(--nail))"
        strokeOpacity="0.32"
        strokeWidth={stroke * 0.8}
        strokeDasharray={`${stroke * 2.5} ${stroke * 2.5}`}
      />
      <line
        x1={nailR}
        y1={padTop}
        x2={nailR}
        y2={paperY + paperHeight}
        stroke="rgb(var(--nail))"
        strokeOpacity="0.32"
        strokeWidth={stroke * 0.8}
        strokeDasharray={`${stroke * 2.5} ${stroke * 2.5}`}
      />

      {/* Nails + labels */}
      <circle cx={nailL} cy={padTop} r={stroke * 3.2} fill="rgb(var(--nail))" />
      <circle cx={nailR} cy={padTop} r={stroke * 3.2} fill="rgb(var(--nail))" />
      <text
        x={nailL}
        y={padTop - fs * 0.85}
        textAnchor="middle"
        fill="rgb(var(--muted))"
        fontSize={fs * 0.78}
        fontWeight="600"
      >
        Left nail
      </text>
      <text
        x={nailR}
        y={padTop - fs * 0.85}
        textAnchor="middle"
        fill="rgb(var(--muted))"
        fontSize={fs * 0.78}
        fontWeight="600"
      >
        Right nail
      </text>
      <text
        x={centerX}
        y={padTop - fs * 0.85}
        textAnchor="middle"
        fill="rgb(var(--muted))"
        fontSize={fs * 0.76}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {formatDual(topDistance, unit)}
      </text>

      {/* Paper sheet */}
      <rect
        x={paperX}
        y={paperY}
        width={paperWidth}
        height={paperHeight}
        fill="rgb(var(--paper))"
        fillOpacity="0.96"
        stroke="rgb(var(--ink))"
        strokeWidth={stroke * 1.6}
      />
      {/* Drawing area (dashed marker border) */}
      <rect
        x={canvasX}
        y={canvasY}
        width={layout.canvasWidth}
        height={layout.canvasHeight}
        fill={layout.hasInsetCanvas ? 'rgb(var(--marker))' : 'none'}
        fillOpacity={layout.hasInsetCanvas ? '0.07' : undefined}
        stroke="rgb(var(--marker))"
        strokeOpacity="0.9"
        strokeWidth={stroke * 1.4}
        strokeDasharray={`${stroke * 3.5} ${stroke * 2.5}`}
      />

      {/* Signature `Draw W × H` and `Paper W × H` pill badges */}
      <SvgPillBadge
        cx={canvasCenterX}
        cy={
          canvasY - paperY >= fs * 2.1
            ? canvasY - fs * 1.05
            : canvasY + fs * 1.15
        }
        text={drawBadgeLabel(layout, unit)}
        fontSize={fs * 0.85}
        variant="draw"
      />
      <SvgPillBadge
        cx={centerX}
        cy={paperY + paperHeight + fs * 1.35}
        text={paperBadgeLabel(layout, unit)}
        fontSize={fs * 0.85}
        variant="paper"
      />

      {/* Top vertical drop dimension (nail line -> top edge of paper) */}
      <g stroke="rgb(var(--marker))" strokeWidth={stroke * 1.3} fill="none">
        <line x1={centerX} y1={padTop + stroke * 2} x2={centerX} y2={paperY - stroke * 2} />
        <polyline points={`${centerX - arrow * 0.7},${padTop + arrow} ${centerX},${padTop + stroke * 2} ${centerX + arrow * 0.7},${padTop + arrow}`} />
        <polyline points={`${centerX - arrow * 0.7},${paperY - arrow} ${centerX},${paperY - stroke * 2} ${centerX + arrow * 0.7},${paperY - arrow}`} />
      </g>
      <DimBadge
        cx={centerX}
        cy={topDropMidY}
        primary={fmtPrimary(wallTopBelowNailsMm)}
        secondary={fmtSecondary(wallTopBelowNailsMm)}
        fontSize={fs}
        width={badgeW}
        height={badgeH}
      />

      {/* Diagonal dimensions (left nail -> top-left corner, right nail -> top-right corner) */}
      {showSideDims && (
        <>
          {diagonalArrow(nailL, padTop, paperX, paperY)}
          {diagonalArrow(nailR, padTop, paperRight, paperY)}
          <DimBadge
            cx={leftDiagMidX}
            cy={topDropMidY}
            primary={fmtPrimary(wallDiagonalToTopCornerMm)}
            secondary={fmtSecondary(wallDiagonalToTopCornerMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
            borderColor="rgb(var(--ok))"
          />
          <DimBadge
            cx={rightDiagMidX}
            cy={topDropMidY}
            primary={fmtPrimary(wallDiagonalToTopCornerMm)}
            secondary={fmtSecondary(wallDiagonalToTopCornerMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
            borderColor="rgb(var(--ok))"
          />
        </>
      )}

      {/* Left & right horizontal distance dimensions (nail plumb lines -> paper edges) */}
      {showSideDims && (
        <>
          <g stroke="rgb(var(--marker))" strokeWidth={stroke * 1.3} fill="none">
            {/* Left arrow */}
            <line x1={nailL + stroke * 2} y1={sideDimY} x2={paperX - stroke * 2} y2={sideDimY} />
            <polyline points={`${nailL + arrow},${sideDimY - arrow * 0.7} ${nailL + stroke * 2},${sideDimY} ${nailL + arrow},${sideDimY + arrow * 0.7}`} />
            <polyline points={`${paperX - arrow},${sideDimY - arrow * 0.7} ${paperX - stroke * 2},${sideDimY} ${paperX - arrow},${sideDimY + arrow * 0.7}`} />
            {/* Right arrow */}
            <line x1={paperRight + stroke * 2} y1={sideDimY} x2={nailR - stroke * 2} y2={sideDimY} />
            <polyline points={`${paperRight + arrow},${sideDimY - arrow * 0.7} ${paperRight + stroke * 2},${sideDimY} ${paperRight + arrow},${sideDimY + arrow * 0.7}`} />
            <polyline points={`${nailR - arrow},${sideDimY - arrow * 0.7} ${nailR - stroke * 2},${sideDimY} ${nailR - arrow},${sideDimY + arrow * 0.7}`} />
          </g>
          <DimBadge
            cx={leftBadgeX}
            cy={sideDimY - badgeH * 0.72}
            primary={fmtPrimary(wallLeftFromLeftNailMm)}
            secondary={fmtSecondary(wallLeftFromLeftNailMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
          />
          <DimBadge
            cx={rightBadgeX}
            cy={sideDimY - badgeH * 0.72}
            primary={fmtPrimary(wallRightFromRightNailMm)}
            secondary={fmtSecondary(wallRightFromRightNailMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
          />
        </>
      )}
    </svg>
  )
}

export function PaperPlacementInstructions({
  layout,
  unit = 'in',
  kinematics,
}: {
  layout: PaperLayout
  unit?: PaperUnit
  kinematics?: PaperKinematicsSummary | null
}) {
  return (
    <div className="space-y-2.5 rounded-control border border-line bg-well/40 p-3 text-sm">
      <PaperPlacementDiagram layout={layout} unit={unit} />
      <p className="font-medium text-ink">Where to hang your paper</p>
      <ul className="space-y-1 text-muted list-disc pl-5">
        <li>
          <span className="text-ink font-medium">Top edge:</span>{' '}
          <span className="tabular-nums text-ink">{formatDual(layout.wallTopBelowNailsMm, unit)}</span> below the nail line
        </li>
        <li>
          <span className="text-ink font-medium">Centered horizontally:</span>{' '}
          {layout.wallLeftFromLeftNailMm >= 0 ? (
            <>
              <span className="tabular-nums text-ink">{formatDual(layout.wallLeftFromLeftNailMm, unit)}</span> inward from each nail
            </>
          ) : (
            <>centered between the nails (paper extends past the nails)</>
          )}
        </li>
        {layout.wallLeftFromLeftNailMm >= 0 && (
          <li>
            <span className="text-ink font-medium">Nail to top corner (diagonal):</span>{' '}
            <span className="tabular-nums text-ink">{formatDual(layout.wallDiagonalToTopCornerMm, unit)}</span> from each nail
          </li>
        )}
        <li>
          <span className="text-ink font-medium">{layout.paper.drawArea ? 'Drawing area:' : 'Printable canvas:'}</span>{' '}
          <span className="tabular-nums text-ink">
            {formatDual(layout.canvasWidth, unit)} × {formatDual(layout.canvasHeight, unit)}
          </span>
          {layout.paper.drawArea ? (
            layout.paper.drawArea.offsetXMm !== undefined || layout.paper.drawArea.offsetYMm !== undefined ? (
              ` (${formatMeasurement(layout.canvasInsetLeftMm, unit)} from left, ${formatMeasurement(layout.canvasInsetTopMm, unit)} from top)`
            ) : Math.abs(layout.canvasInsetLeftMm - layout.canvasInsetTopMm) < 0.25 ? (
              ` (centered · ${formatMeasurement(layout.canvasInsetLeftMm, unit)} margin)`
            ) : (
              ` (centered · ${formatMeasurement(layout.canvasInsetLeftMm, unit)} L/R, ${formatMeasurement(layout.canvasInsetTopMm, unit)} T/B)`
            )
          ) : layout.paper.marginMm > 0 ? (
            ` (${formatDual(layout.paper.marginMm, unit)} border)`
          ) : (
            ' (no border)'
          )}
        </li>
      </ul>
      {kinematics && (
        kinematics.isOptimalZone ? (
          <p className="text-ok text-xs">
            Optimal zone: max belt load {kinematics.maxLoad.toFixed(2)}× (no load speed cap), max tilt{' '}
            {kinematics.maxTiltDeg.toFixed(0)}°.
          </p>
        ) : (
          <p className="text-warn text-xs">
            Max belt load {kinematics.maxLoad.toFixed(2)}×, max tilt {kinematics.maxTiltDeg.toFixed(0)}° (optimal pin
            spacing is {formatDual(kinematics.optimalTopDistance, 'mm')}).
          </p>
        )
      )}
      {!layout.fitsSafeWidth && (
        <p className="text-caution text-xs">
          This sheet is wider than Mural&apos;s safe width ({formatDual(layout.safeWidth, unit)}). Drawings will stay inside the
          centered safe zone.
        </p>
      )}
    </div>
  )
}

export function DimensionInput({
  label,
  valueMm,
  unit,
  minMm,
  maxMm,
  onChangeMm,
  disabled = false,
}: {
  label: string
  valueMm: number
  unit: PaperUnit
  minMm: number
  maxMm: number
  onChangeMm: (mm: number) => void
  disabled?: boolean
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
        disabled={disabled}
        value={displayed}
        onFocus={() => setDraft(formatUnitValue(valueMm, unit))}
        onBlur={() => setDraft(null)}
        onChange={(e) => {
          const raw = e.target.value
          setDraft(raw)
          const parsed = parseFloat(raw)
          if (!Number.isFinite(parsed)) return
          const mm = cleanDecimal(unitToMm(parsed, unit))
          if (mm >= minMm - 0.05 && mm <= maxMm + 0.05) {
            onChangeMm(cleanDecimal(Math.min(maxMm, Math.max(minMm, mm))))
          }
        }}
        className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums disabled:opacity-50"
      />
    </label>
  )
}

export function PaperDrawAreaControls({
  paper,
  unit,
  onChange,
  compact = false,
}: {
  paper: PaperConfig
  unit: PaperUnit
  onChange: (next: PaperConfig) => void
  compact?: boolean
}) {
  const box = resolvePaperDrawBox(paper)
  const isCustomArea = Boolean(paper.drawArea)
  const isCustomOffset = Boolean(
    paper.drawArea && (paper.drawArea.offsetXMm !== undefined || paper.drawArea.offsetYMm !== undefined),
  )
  const maxMarginMm = Math.max(0, Math.min(150, (Math.min(paper.widthMm, paper.heightMm) - 10) / 2))
  const minDrawW = Math.min(10, paper.widthMm)
  const minDrawH = Math.min(10, paper.heightMm)
  const maxOffsetX = Math.max(0, cleanDecimal(paper.widthMm - box.width))
  const maxOffsetY = Math.max(0, cleanDecimal(paper.heightMm - box.height))

  function enableCustomArea() {
    if (paper.drawArea) return
    onChange(
      clampPaperDrawArea({
        ...paper,
        drawArea: {
          widthMm: cleanDecimal(box.width),
          heightMm: cleanDecimal(box.height),
        },
      }),
    )
  }

  function enableBorderMargin() {
    if (!paper.drawArea) return
    const next = clonePaperConfig(paper)
    delete next.drawArea
    onChange(next)
  }

  function updateDrawArea(patch: { widthMm?: number; heightMm?: number; offsetXMm?: number; offsetYMm?: number }) {
    const base = paper.drawArea ?? { widthMm: cleanDecimal(box.width), heightMm: cleanDecimal(box.height) }
    onChange(
      clampPaperDrawArea({
        ...paper,
        drawArea: {
          ...base,
          ...patch,
        },
      }),
    )
  }

  function setCentered(centered: boolean) {
    if (!paper.drawArea) return
    if (centered) {
      onChange({
        ...paper,
        drawArea: {
          widthMm: paper.drawArea.widthMm,
          heightMm: paper.drawArea.heightMm,
        },
      })
    } else {
      onChange(
        clampPaperDrawArea({
          ...paper,
          drawArea: {
            widthMm: paper.drawArea.widthMm,
            heightMm: paper.drawArea.heightMm,
            offsetXMm: cleanDecimal(box.insetLeft),
            offsetYMm: cleanDecimal(box.insetTop),
          },
        }),
      )
    }
  }

  return (
    <div className="space-y-2.5 rounded-control border border-line bg-well/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-ink">Drawing area</span>
        <div
          role="group"
          aria-label="Drawing area mode"
          className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs"
        >
          <button
            type="button"
            aria-pressed={!isCustomArea}
            onClick={enableBorderMargin}
            className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
              !isCustomArea ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
            }`}
          >
            Border margin
          </button>
          <button
            type="button"
            aria-pressed={isCustomArea}
            onClick={enableCustomArea}
            className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
              isCustomArea ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
            }`}
          >
            Custom size
          </button>
        </div>
      </div>

      {!isCustomArea ? (
        <div className={compact ? 'grid grid-cols-[minmax(0,1fr)_auto] gap-3 items-end' : 'space-y-1.5'}>
          <DimensionInput
            label="Border margin"
            valueMm={paper.marginMm}
            unit={unit}
            minMm={0}
            maxMm={maxMarginMm}
            onChangeMm={(mm) => onChange({ ...paper, marginMm: mm })}
          />
          <p className={`text-xs text-muted tabular-nums ${compact ? 'pb-2 text-right' : ''}`}>
            Draws on <span className="text-ink font-medium">{formatDimensions(box.width, box.height, unit)}</span>
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <DimensionInput
              label="Draw width"
              valueMm={box.width}
              unit={unit}
              minMm={minDrawW}
              maxMm={paper.widthMm}
              onChangeMm={(mm) => updateDrawArea({ widthMm: mm })}
            />
            <DimensionInput
              label="Draw height"
              valueMm={box.height}
              unit={unit}
              minMm={minDrawH}
              maxMm={paper.heightMm}
              onChangeMm={(mm) => updateDrawArea({ heightMm: mm })}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-xs text-muted">Position on sheet</span>
            <div
              role="group"
              aria-label="Drawing area position"
              className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs"
            >
              <button
                type="button"
                aria-pressed={!isCustomOffset}
                onClick={() => setCentered(true)}
                className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
                  !isCustomOffset ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                }`}
              >
                Centered
              </button>
              <button
                type="button"
                aria-pressed={isCustomOffset}
                onClick={() => setCentered(false)}
                className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
                  isCustomOffset ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                }`}
              >
                Custom offset
              </button>
            </div>
          </div>

          {!isCustomOffset ? (
            <p className="text-xs text-muted tabular-nums">
              {Math.abs(box.insetLeft - box.insetTop) < 0.25 ? (
                <>
                  Centered · <span className="text-ink">{formatMeasurement(box.insetLeft, unit)}</span> margin on all 4 sides
                </>
              ) : (
                <>
                  Centered · <span className="text-ink">{formatMeasurement(box.insetLeft, unit)}</span> left/right,{' '}
                  <span className="text-ink">{formatMeasurement(box.insetTop, unit)}</span> top/bottom
                </>
              )}
            </p>
          ) : (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-2">
                <DimensionInput
                  label="From left edge"
                  valueMm={box.insetLeft}
                  unit={unit}
                  minMm={0}
                  maxMm={maxOffsetX}
                  disabled={maxOffsetX <= 0}
                  onChangeMm={(mm) => updateDrawArea({ offsetXMm: mm })}
                />
                <DimensionInput
                  label="From top edge"
                  valueMm={box.insetTop}
                  unit={unit}
                  minMm={0}
                  maxMm={maxOffsetY}
                  disabled={maxOffsetY <= 0}
                  onChangeMm={(mm) => updateDrawArea({ offsetYMm: mm })}
                />
              </div>
              <p className="text-xs text-muted tabular-nums">
                Remaining: <span className="text-ink">{formatMeasurement(box.insetRight, unit)}</span> right,{' '}
                <span className="text-ink">{formatMeasurement(box.insetBottom, unit)}</span> bottom
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function PaperSetupPanel({
  paper,
  onChange,
  topDistance,
  safeXFraction = 0.2,
  safeYFraction = 0.25,
  hideModeToggle = false,
  hideOrientationToggle = false,
  autoOpenNewModal = false,
  onUnitChange,
}: Props) {
  const [unit, setUnit] = useState<PaperUnit>(loadSavedPaperUnit)
  const [presets, setPresets] = useState<PaperPreset[]>(loadPaperPresets)
  const [editorMode, setEditorMode] = useState<'edit' | 'new' | null>(autoOpenNewModal ? 'new' : null)
  const [editorId, setEditorId] = useState<string | null>(null)
  const [editorName, setEditorName] = useState('')
  const [editorUnit, setEditorUnit] = useState<PaperUnit>(unit)
  const [editorWidth, setEditorWidth] = useState(() =>
    autoOpenNewModal ? formatUnitValue(paper?.widthMm ?? DEFAULT_PAPER.widthMm, unit) : '',
  )
  const [editorHeight, setEditorHeight] = useState(() =>
    autoOpenNewModal ? formatUnitValue(paper?.heightMm ?? DEFAULT_PAPER.heightMm, unit) : '',
  )
  const [editorError, setEditorError] = useState<string | null>(null)
  const [dropEdited, setDropEdited] = useState(false)
  const [undoStack, setUndoStack] = useState<(PaperConfig | null)[]>([])
  const [redoStack, setRedoStack] = useState<(PaperConfig | null)[]>([])

  function applyChange(next: PaperConfig | null) {
    setUndoStack((prev) => [...prev.slice(-49), paper ? clonePaperConfig(paper) : null])
    setRedoStack([])
    onChange(next)
  }

  function handleUndo() {
    if (undoStack.length === 0) return
    const previous = undoStack[undoStack.length - 1]
    setUndoStack((prev) => prev.slice(0, -1))
    setRedoStack((prev) => [...prev.slice(-49), paper ? clonePaperConfig(paper) : null])
    onChange(previous)
  }

  function handleRedo() {
    if (redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setRedoStack((prev) => prev.slice(0, -1))
    setUndoStack((prev) => [...prev.slice(-49), paper ? clonePaperConfig(paper) : null])
    onChange(next)
  }

  const undoRef = useRef(handleUndo)
  undoRef.current = handleUndo
  const redoRef = useRef(handleRedo)
  redoRef.current = handleRedo

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undoRef.current()
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault()
        redoRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function handleUnitChange(next: PaperUnit) {
    setUnit(next)
    savePaperUnit(next)
    onUnitChange?.(next)
  }

  const safeWidth = topDistance && topDistance > 0 ? topDistance * (1 - 2 * safeXFraction) : null
  const layout = useMemo(
    () =>
      paper && topDistance && topDistance > 0 && safeWidth !== null
        ? computePaperLayout(paper, topDistance, safeWidth, safeXFraction, safeYFraction)
        : null,
    [paper, topDistance, safeWidth, safeXFraction, safeYFraction],
  )
  const kinematics = useMemo(
    () =>
      paper && topDistance && topDistance > 0
        ? evaluatePaperKinematics(paper, topDistance, safeXFraction, safeYFraction)
        : null,
    [paper, topDistance, safeXFraction, safeYFraction],
  )

  function withAutoDrop(next: PaperConfig, forceAuto = false): PaperConfig {
    if (!topDistance || topDistance <= 0) return next
    if (!forceAuto && dropEdited) return next
    return {
      ...next,
      topOffsetMm: optimalTopOffsetMm(next, topDistance, safeXFraction, safeYFraction),
    }
  }

  const isLandscape = paper ? paper.widthMm > paper.heightMm : false
  const activePreset = useMemo(() => (paper ? findPresetForPaper(presets, paper) : null), [presets, paper])

  function applyPresetToPaper(preset: PaperPreset, keepOrientation = true) {
    const w = keepOrientation
      ? isLandscape
        ? Math.max(preset.widthMm, preset.heightMm)
        : Math.min(preset.widthMm, preset.heightMm)
      : preset.widthMm
    const h = keepOrientation
      ? isLandscape
        ? Math.min(preset.widthMm, preset.heightMm)
        : Math.max(preset.widthMm, preset.heightMm)
      : preset.heightMm
    applyChange(
      withAutoDrop(
        clampPaperDrawArea({
          widthMm: cleanDecimal(w),
          heightMm: cleanDecimal(h),
          marginMm: paper?.marginMm ?? DEFAULT_PAPER.marginMm,
          ...(paper?.drawArea ? { drawArea: { ...paper.drawArea } } : {}),
          topOffsetMm: paper?.topOffsetMm ?? 0,
          presetId: preset.id,
        }),
      ),
    )
  }

  function selectPreset(presetId: string) {
    const preset = presets.find((p) => p.id === presetId)
    if (!preset) return
    applyPresetToPaper(preset, true)
  }

  function openEditModal() {
    if (!paper) return
    const target = activePreset
    const modalUnit = unit
    setEditorMode('edit')
    setEditorId(target?.id ?? null)
    setEditorName(target?.label ?? formatDimensions(paper.widthMm, paper.heightMm, modalUnit))
    setEditorUnit(modalUnit)
    setEditorWidth(formatUnitValue(target ? target.widthMm : paper.widthMm, modalUnit))
    setEditorHeight(formatUnitValue(target ? target.heightMm : paper.heightMm, modalUnit))
    setEditorError(null)
  }

  function openNewModal() {
    const modalUnit = unit
    const baseW = paper?.widthMm ?? DEFAULT_PAPER.widthMm
    const baseH = paper?.heightMm ?? DEFAULT_PAPER.heightMm
    setEditorMode('new')
    setEditorId(null)
    setEditorName('')
    setEditorUnit(modalUnit)
    setEditorWidth(formatUnitValue(baseW, modalUnit))
    setEditorHeight(formatUnitValue(baseH, modalUnit))
    setEditorError(null)
  }

  function handleEditorUnitChange(nextUnit: PaperUnit) {
    const parsedW = parseFloat(editorWidth)
    const parsedH = parseFloat(editorHeight)
    if (Number.isFinite(parsedW) && parsedW > 0) {
      setEditorWidth(formatUnitValue(unitToMm(parsedW, editorUnit), nextUnit))
    }
    if (Number.isFinite(parsedH) && parsedH > 0) {
      setEditorHeight(formatUnitValue(unitToMm(parsedH, editorUnit), nextUnit))
    }
    setEditorUnit(nextUnit)
  }

  function handleSavePaperPreset(e: React.FormEvent) {
    e.preventDefault()
    const rawW = parseFloat(editorWidth)
    const rawH = parseFloat(editorHeight)
    if (!Number.isFinite(rawW) || !Number.isFinite(rawH)) {
      setEditorError('Enter valid numeric width and height values.')
      return
    }
    const widthMm = cleanDecimal(unitToMm(rawW, editorUnit))
    const heightMm = cleanDecimal(unitToMm(rawH, editorUnit))
    if (widthMm < 50 || widthMm > 5000 || heightMm < 50 || heightMm > 5000) {
      setEditorError(
        `Sheet dimensions must be between ${formatMeasurement(50, editorUnit)} and ${formatMeasurement(5000, editorUnit)}.`,
      )
      return
    }
    const label = editorName.trim() || formatDimensions(widthMm, heightMm, editorUnit)

    if (editorMode === 'edit' && editorId) {
      const updatedPreset: PaperPreset = { id: editorId, label, widthMm, heightMm, unit: editorUnit }
      const nextPresets = presets.map((p) => (p.id === editorId ? updatedPreset : p))
      setPresets(nextPresets)
      savePaperPresets(nextPresets)
      applyPresetToPaper(updatedPreset, false)
    } else {
      const created = createPaperPreset(label, widthMm, heightMm, editorUnit)
      const nextPresets = [...presets, created]
      setPresets(nextPresets)
      savePaperPresets(nextPresets)
      applyPresetToPaper(created, false)
    }
    setEditorMode(null)
  }

  async function handleDeletePaperPreset() {
    if (!editorId || presets.length <= 1) return
    const target = presets.find((p) => p.id === editorId)
    if (!target) return
    if (!(await showConfirm(`Delete "${target.label}" from your paper sizes?`, { confirmLabel: 'Delete', danger: true }))) {
      return
    }
    const nextPresets = presets.filter((p) => p.id !== editorId)
    setPresets(nextPresets)
    savePaperPresets(nextPresets)
    if (nextPresets[0]) applyPresetToPaper(nextPresets[0], true)
    setEditorMode(null)
  }

  function setOrientation(landscape: boolean) {
    if (!paper) return
    applyChange(withAutoDrop(orientPaperConfig(paper, landscape)))
  }

  return (
    <div className={hideModeToggle ? 'space-y-3' : 'space-y-3 pt-2 border-t border-line'}>
      {!hideModeToggle && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium text-ink">Drawing surface</span>
          <div className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs">
            <button
              type="button"
              onClick={() => applyChange(null)}
              className={`px-3 py-1.5 rounded-control font-medium transition-colors ${
                paper === null ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Full wall
            </button>
            <button
              type="button"
              onClick={() => {
                setDropEdited(false)
                applyChange(paper ?? withAutoDrop({ ...DEFAULT_PAPER }, true))
              }}
              className={`px-3 py-1.5 rounded-control font-medium transition-colors ${
                paper !== null ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
              }`}
            >
              Paper
            </button>
          </div>
        </div>
      )}

      {paper !== null && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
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
                      unit === u ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
            <UndoControls
              canUndo={undoStack.length > 0}
              onUndo={handleUndo}
              canRedo={redoStack.length > 0}
              onRedo={handleRedo}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
            <label className="block min-w-0 space-y-1">
              <span className="text-xs text-muted">Paper size</span>
              <select
                value={activePreset?.id ?? '__unsaved__'}
                onChange={(e) => selectPreset(e.target.value)}
                className="w-full min-h-10 bg-well border border-line text-ink rounded-control px-3 py-2 text-sm"
              >
                {!activePreset && (
                  <option value="__unsaved__" disabled>
                    {formatDimensions(paper.widthMm, paper.heightMm, unit)}
                  </option>
                )}
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="min-w-0 space-y-1">
              <span className="block text-xs text-muted">Sheet dimensions</span>
              <div className="flex min-h-10 items-center justify-between gap-2 rounded-control border border-line bg-well/40 px-3 py-1">
                <span className="text-sm font-medium text-ink tabular-nums truncate">
                  {formatDimensions(paper.widthMm, paper.heightMm, unit)}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={openEditModal}
                    className="min-h-8 rounded-control border border-line bg-plaster px-2.5 py-1 text-xs font-medium text-ink hover:border-marker transition-colors"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={openNewModal}
                    className="min-h-8 rounded-control border border-line bg-plaster px-2.5 py-1 text-xs font-medium text-ink hover:border-marker transition-colors"
                  >
                    New
                  </button>
                </div>
              </div>
            </div>
          </div>

          {!hideOrientationToggle && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">Orientation</span>
              <SegmentedControl
                ariaLabel="Paper orientation"
                size="sm"
                value={isLandscape ? 'landscape' : 'portrait'}
                options={[
                  { value: 'portrait', label: 'Portrait' },
                  { value: 'landscape', label: 'Landscape' },
                ]}
                onChange={(next) => setOrientation(next === 'landscape')}
              />
            </div>
          )}

          <PaperDrawAreaControls
            paper={paper}
            unit={unit}
            onChange={(next) => applyChange(topDistance && topDistance > 0 ? withAutoDrop(next) : next)}
          />

          {topDistance && topDistance > 0 && (
            <DimensionInput
              label="Extra drop from top"
              valueMm={paper.topOffsetMm}
              unit={unit}
              minMm={0}
              maxMm={2000}
              onChangeMm={(mm) => {
                setDropEdited(true)
                applyChange({ ...paper, topOffsetMm: mm })
              }}
            />
          )}

          {kinematics && Math.abs(paper.topOffsetMm - kinematics.optimalTopOffsetMm) >= 2 && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
              <span>
                Recommended extra drop for &le; 0.85× load:{' '}
                <strong className="text-ink tabular-nums">{formatDual(kinematics.optimalTopOffsetMm, unit)}</strong>
              </span>
              <button
                type="button"
                onClick={() => {
                  setDropEdited(false)
                  applyChange({ ...paper, topOffsetMm: kinematics.optimalTopOffsetMm })
                }}
                className="font-medium text-marker hover:underline"
              >
                Use optimal drop
              </button>
            </div>
          )}

          {layout && <PaperPlacementInstructions layout={layout} unit={unit} kinematics={kinematics} />}
        </div>
      )}

      {editorMode && (
        <Sheet
          title={editorMode === 'edit' ? 'Edit paper size' : 'New paper size'}
          onClose={() => setEditorMode(null)}
        >
          <form onSubmit={handleSavePaperPreset} className="bg-plaster border border-line rounded-panel p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted">Units</span>
              <SegmentedControl
                ariaLabel="Paper definition units"
                size="sm"
                value={editorUnit}
                options={PAPER_UNITS.map((u) => ({ value: u, label: u }))}
                onChange={handleEditorUnitChange}
              />
            </div>

            <label className="block space-y-1">
              <span className="text-sm text-muted">Name</span>
              <input
                type="text"
                value={editorName}
                onChange={(e) => setEditorName(e.target.value)}
                placeholder={`e.g. 11" × 14" Bristol`}
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm placeholder:text-muted"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-sm text-muted">Width ({editorUnit})</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={editorWidth}
                  onChange={(e) => {
                    setEditorWidth(e.target.value)
                    setEditorError(null)
                  }}
                  className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-sm text-muted">Height ({editorUnit})</span>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  value={editorHeight}
                  onChange={(e) => {
                    setEditorHeight(e.target.value)
                    setEditorError(null)
                  }}
                  className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
                />
              </label>
            </div>

            {editorError && (
              <p className="text-xs text-caution" role="alert">
                {editorError}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <Button type="button" variant="secondary" onClick={() => setEditorMode(null)}>
                Cancel
              </Button>
              <Button type="submit">{editorMode === 'edit' ? 'Save paper' : 'Add paper'}</Button>
            </div>

            {editorMode === 'edit' && editorId && presets.length > 1 && (
              <Button
                type="button"
                variant="quiet"
                onClick={() => void handleDeletePaperPreset()}
                className="!text-caution"
              >
                Delete paper size
              </Button>
            )}
          </form>
        </Sheet>
      )}
    </div>
  )
}
