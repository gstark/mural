import { useState } from 'react'
import {
  computePaperLayout,
  DEFAULT_PAPER,
  formatDual,
  formatPaperSize,
  MM_PER_INCH,
  PAPER_PRESETS,
  type PaperConfig,
  type PaperLayout,
} from '../paper'

interface Props {
  paper: PaperConfig | null
  onChange: (paper: PaperConfig | null) => void
  /** Distance between nails [mm], when known */
  topDistance: number | null
  safeXFraction?: number
  safeYFraction?: number
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

function DimBadge({
  cx,
  cy,
  primary,
  secondary,
  fontSize,
  width,
  height,
  borderColor = '#818cf8',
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
        fill="#1e222a"
        stroke={borderColor}
        strokeWidth={fontSize * 0.06}
      />
      <text
        x={cx}
        y={cy - fontSize * 0.45}
        textAnchor="middle"
        dominantBaseline="central"
        fill="#f8fafc"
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
        fill="#cbd5e1"
        fontSize={fontSize * 0.78}
        fontWeight="500"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {secondary}
      </text>
    </g>
  )
}

export function PaperPlacementDiagram({ layout }: { layout: PaperLayout }) {
  const {
    topDistance,
    minSafeY,
    paperWidth,
    paperHeight,
    wallLeftFromLeftNailMm,
    wallRightFromRightNailMm,
    wallTopBelowNailsMm,
    wallDiagonalToTopCornerMm,
    paper,
  } = layout
  const padX = Math.max(150, topDistance * 0.16)
  const padTop = Math.max(105, topDistance * 0.095)
  const padBottom = Math.max(70, topDistance * 0.06)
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

  // Scale strokes and typography relative to viewBox so labels stay large and legible on any wall size.
  const unit = Math.max(totalW, totalH)
  const stroke = unit * 0.0028
  const arrow = unit * 0.012
  const fs = unit * 0.032
  const badgeW = fs * 5.1
  const badgeH = fs * 2.55

  const fmtIn = (mm: number) => `${(mm / MM_PER_INCH).toFixed(1)}"`
  const fmtMm = (mm: number) => `${Math.round(mm)} mm`

  const sideDimY = paperY + paperHeight * 0.58
  const showSideDims = wallLeftFromLeftNailMm > 10
  // Keep side badges clear of the paper edges even on wide sheets.
  const leftBadgeX = Math.min((nailL + paperX) / 2, paperX - badgeW / 2 - unit * 0.015)
  const rightBadgeX = Math.max((paperRight + nailR) / 2, paperRight + badgeW / 2 + unit * 0.015)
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
      <g stroke="#34d399" strokeWidth={stroke * 1.4} fill="none">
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
      className="w-full max-h-72 rounded-control border border-line bg-well/60"
      role="img"
      aria-label="Paper placement diagram with measurements from the two wall nails"
    >
      {/* Top nail-to-nail dashed line */}
      <line
        x1={nailL}
        y1={padTop}
        x2={nailR}
        y2={padTop}
        stroke="#94a3b8"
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
        stroke="#94a3b8"
        strokeOpacity="0.32"
        strokeWidth={stroke * 0.8}
        strokeDasharray={`${stroke * 2.5} ${stroke * 2.5}`}
      />
      <line
        x1={nailR}
        y1={padTop}
        x2={nailR}
        y2={paperY + paperHeight}
        stroke="#94a3b8"
        strokeOpacity="0.32"
        strokeWidth={stroke * 0.8}
        strokeDasharray={`${stroke * 2.5} ${stroke * 2.5}`}
      />

      {/* Nails + labels */}
      <circle cx={nailL} cy={padTop} r={stroke * 3.2} fill="#e2e8f0" />
      <circle cx={nailR} cy={padTop} r={stroke * 3.2} fill="#e2e8f0" />
      <text
        x={nailL}
        y={padTop - fs * 0.85}
        textAnchor="middle"
        fill="#cbd5e1"
        fontSize={fs * 0.78}
        fontWeight="600"
      >
        Left nail
      </text>
      <text
        x={nailR}
        y={padTop - fs * 0.85}
        textAnchor="middle"
        fill="#cbd5e1"
        fontSize={fs * 0.78}
        fontWeight="600"
      >
        Right nail
      </text>
      <text
        x={centerX}
        y={padTop - fs * 0.85}
        textAnchor="middle"
        fill="#94a3b8"
        fontSize={fs * 0.76}
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {fmtIn(topDistance)} ({fmtMm(topDistance)})
      </text>

      {/* Paper sheet */}
      <rect
        x={paperX}
        y={paperY}
        width={paperWidth}
        height={paperHeight}
        fill="#ffffff"
        fillOpacity="0.95"
        stroke="#818cf8"
        strokeWidth={stroke * 1.4}
      />
      {/* Printable canvas inside margin */}
      {paper.marginMm > 0 && (
        <rect
          x={canvasX}
          y={canvasY}
          width={layout.canvasWidth}
          height={layout.canvasHeight}
          fill="none"
          stroke="#6366f1"
          strokeOpacity="0.6"
          strokeWidth={stroke}
          strokeDasharray={`${stroke * 3} ${stroke * 2.5}`}
        />
      )}

      {/* Paper size label inside the sheet */}
      <text
        x={centerX}
        y={paperY + paperHeight * 0.48}
        textAnchor="middle"
        dominantBaseline="central"
        fill="#1e293b"
        fontSize={fs * 0.95}
        fontWeight="700"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {formatPaperSize(paper)}
      </text>
      <text
        x={centerX}
        y={paperY + paperHeight * 0.48 + fs * 1.15}
        textAnchor="middle"
        dominantBaseline="central"
        fill="#475569"
        fontSize={fs * 0.72}
      >
        Paper
      </text>

      {/* Top vertical drop dimension (nail line -> top edge of paper) */}
      <g stroke="#818cf8" strokeWidth={stroke * 1.3} fill="none">
        <line x1={centerX} y1={padTop + stroke * 2} x2={centerX} y2={paperY - stroke * 2} />
        <polyline points={`${centerX - arrow * 0.7},${padTop + arrow} ${centerX},${padTop + stroke * 2} ${centerX + arrow * 0.7},${padTop + arrow}`} />
        <polyline points={`${centerX - arrow * 0.7},${paperY - arrow} ${centerX},${paperY - stroke * 2} ${centerX + arrow * 0.7},${paperY - arrow}`} />
      </g>
      <DimBadge
        cx={centerX}
        cy={topDropMidY}
        primary={fmtIn(wallTopBelowNailsMm)}
        secondary={fmtMm(wallTopBelowNailsMm)}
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
            primary={fmtIn(wallDiagonalToTopCornerMm)}
            secondary={fmtMm(wallDiagonalToTopCornerMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
            borderColor="#34d399"
          />
          <DimBadge
            cx={rightDiagMidX}
            cy={topDropMidY}
            primary={fmtIn(wallDiagonalToTopCornerMm)}
            secondary={fmtMm(wallDiagonalToTopCornerMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
            borderColor="#34d399"
          />
        </>
      )}

      {/* Left & right horizontal distance dimensions (nail plumb lines -> paper edges) */}
      {showSideDims && (
        <>
          <g stroke="#818cf8" strokeWidth={stroke * 1.3} fill="none">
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
            primary={fmtIn(wallLeftFromLeftNailMm)}
            secondary={fmtMm(wallLeftFromLeftNailMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
          />
          <DimBadge
            cx={rightBadgeX}
            cy={sideDimY - badgeH * 0.72}
            primary={fmtIn(wallRightFromRightNailMm)}
            secondary={fmtMm(wallRightFromRightNailMm)}
            fontSize={fs}
            width={badgeW}
            height={badgeH}
          />
        </>
      )}
    </svg>
  )
}

export function PaperPlacementInstructions({ layout }: { layout: PaperLayout }) {
  return (
    <div className="space-y-2.5 rounded-control border border-line bg-well/40 p-3 text-sm">
      <PaperPlacementDiagram layout={layout} />
      <p className="font-medium text-ink">Where to hang your paper</p>
      <ul className="space-y-1 text-muted list-disc pl-5">
        <li>
          <span className="text-ink font-medium">Top edge:</span>{' '}
          <span className="tabular-nums text-ink">{formatDual(layout.wallTopBelowNailsMm)}</span> below the nail line
        </li>
        <li>
          <span className="text-ink font-medium">Centered horizontally:</span>{' '}
          {layout.wallLeftFromLeftNailMm >= 0 ? (
            <>
              <span className="tabular-nums text-ink">{formatDual(layout.wallLeftFromLeftNailMm)}</span> inward from each nail
            </>
          ) : (
            <>centered between the nails (paper extends past the nails)</>
          )}
        </li>
        {layout.wallLeftFromLeftNailMm >= 0 && (
          <li>
            <span className="text-ink font-medium">Nail to top corner (diagonal):</span>{' '}
            <span className="tabular-nums text-ink">{formatDual(layout.wallDiagonalToTopCornerMm)}</span> from each nail
          </li>
        )}
        <li>
          <span className="text-ink font-medium">Printable canvas:</span>{' '}
          <span className="tabular-nums text-ink">
            {formatDual(layout.canvasWidth)} × {formatDual(layout.canvasHeight)}
          </span>
          {layout.paper.marginMm > 0 ? ` (${Math.round(layout.paper.marginMm)} mm border)` : ' (no border)'}
        </li>
      </ul>
      {!layout.fitsSafeWidth && (
        <p className="text-caution text-xs">
          This sheet is wider than Mural&apos;s safe width ({formatDual(layout.safeWidth)}). Drawings will stay inside the
          centered safe zone.
        </p>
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
}: Props) {
  const [unit, setUnit] = useState<'in' | 'mm'>('in')

  const safeWidth = topDistance && topDistance > 0 ? topDistance * (1 - 2 * safeXFraction) : null
  const layout =
    paper && topDistance && topDistance > 0 && safeWidth !== null
      ? computePaperLayout(paper, topDistance, safeWidth, safeXFraction, safeYFraction)
      : null

  const isLandscape = paper ? paper.widthMm > paper.heightMm : false

  function selectPreset(presetId: string) {
    if (presetId === 'custom') {
      onChange({ ...(paper ?? DEFAULT_PAPER), presetId: 'custom' })
      return
    }
    const preset = PAPER_PRESETS.find((p) => p.id === presetId)
    if (!preset) return
    setUnit(preset.unit)
    const w = isLandscape ? Math.max(preset.widthMm, preset.heightMm) : Math.min(preset.widthMm, preset.heightMm)
    const h = isLandscape ? Math.min(preset.widthMm, preset.heightMm) : Math.max(preset.widthMm, preset.heightMm)
    onChange({
      widthMm: round1(w),
      heightMm: round1(h),
      marginMm: paper?.marginMm ?? DEFAULT_PAPER.marginMm,
      topOffsetMm: paper?.topOffsetMm ?? 0,
      presetId: preset.id,
    })
  }

  function setOrientation(landscape: boolean) {
    if (!paper) return
    const short = Math.min(paper.widthMm, paper.heightMm)
    const long = Math.max(paper.widthMm, paper.heightMm)
    onChange({
      ...paper,
      widthMm: landscape ? long : short,
      heightMm: landscape ? short : long,
    })
  }

  function updateDim(field: 'widthMm' | 'heightMm', raw: string) {
    if (!paper) return
    const val = parseFloat(raw)
    if (!Number.isFinite(val) || val <= 0) return
    const mm = unit === 'in' ? val * MM_PER_INCH : val
    if (mm < 50 || mm > 5000) return
    onChange({ ...paper, [field]: round1(mm), presetId: 'custom' })
  }

  const displayDim = (mm: number) => (unit === 'in' ? String(round1(mm / MM_PER_INCH)) : String(Math.round(mm)))

  return (
    <div className="space-y-3 pt-2 border-t border-line">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-ink">Drawing surface</span>
        <div className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onChange(null)}
            className={`px-3 py-1.5 rounded-control font-medium transition-colors ${
              paper === null ? 'bg-marker text-white' : 'text-muted hover:text-ink'
            }`}
          >
            Full wall
          </button>
          <button
            type="button"
            onClick={() => onChange(paper ?? { ...DEFAULT_PAPER })}
            className={`px-3 py-1.5 rounded-control font-medium transition-colors ${
              paper !== null ? 'bg-marker text-white' : 'text-muted hover:text-ink'
            }`}
          >
            Paper
          </button>
        </div>
      </div>

      {paper !== null && (
        <div className="space-y-3">
          <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
            <label className="space-y-1">
              <span className="text-xs text-muted">Paper size</span>
              <select
                value={paper.presetId ?? 'custom'}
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

          <div className="grid grid-cols-[1fr_1fr_auto] gap-2 items-end">
            <label className="space-y-1">
              <span className="text-xs text-muted">Width ({unit})</span>
              <input
                type="number"
                step="any"
                min={unit === 'in' ? 2 : 50}
                max={unit === 'in' ? 120 : 3000}
                value={displayDim(paper.widthMm)}
                onChange={(e) => updateDim('widthMm', e.target.value)}
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-muted">Height ({unit})</span>
              <input
                type="number"
                step="any"
                min={unit === 'in' ? 2 : 50}
                max={unit === 'in' ? 120 : 3000}
                value={displayDim(paper.heightMm)}
                onChange={(e) => updateDim('heightMm', e.target.value)}
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
              />
            </label>
            <div className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs h-[38px] items-center">
              <button
                type="button"
                onClick={() => setUnit('in')}
                className={`px-2 py-1.5 rounded-control font-medium ${
                  unit === 'in' ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                }`}
              >
                in
              </button>
              <button
                type="button"
                onClick={() => setUnit('mm')}
                className={`px-2 py-1.5 rounded-control font-medium ${
                  unit === 'mm' ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                }`}
              >
                mm
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-xs text-muted">Border margin (mm)</span>
              <input
                type="number"
                min={0}
                max={150}
                step={1}
                value={Math.round(paper.marginMm)}
                onChange={(e) => {
                  const v = parseFloat(e.target.value)
                  if (Number.isFinite(v) && v >= 0 && v * 2 < Math.min(paper.widthMm, paper.heightMm) - 10) {
                    onChange({ ...paper, marginMm: v })
                  }
                }}
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs text-muted">Extra drop from top (mm)</span>
              <input
                type="number"
                min={0}
                max={1000}
                step={5}
                value={Math.round(paper.topOffsetMm)}
                onChange={(e) => {
                  const v = parseFloat(e.target.value)
                  if (Number.isFinite(v) && v >= 0 && v <= 2000) {
                    onChange({ ...paper, topOffsetMm: v })
                  }
                }}
                className="w-full bg-well border border-line text-ink rounded-control px-3 py-2 text-sm tabular-nums"
              />
            </label>
          </div>

          {layout && <PaperPlacementInstructions layout={layout} />}
        </div>
      )}
    </div>
  )
}
