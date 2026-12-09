import { useState } from 'react'
import {
  computePaperLayout,
  DEFAULT_PAPER,
  formatDual,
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

export function PaperPlacementDiagram({ layout }: { layout: PaperLayout }) {
  const { topDistance, minSafeY, paperWidth, paperHeight, wallLeftFromLeftNailMm, wallTopBelowNailsMm, paper } = layout
  const padX = Math.max(40, topDistance * 0.08)
  const padTop = 36
  const totalW = topDistance + padX * 2
  const totalH = wallTopBelowNailsMm + paperHeight + 70
  const nailL = padX
  const nailR = padX + topDistance
  const paperX = padX + wallLeftFromLeftNailMm
  const paperY = padTop + wallTopBelowNailsMm
  const safeLeftX = padX + layout.minSafeX
  const safeRightX = padX + layout.minSafeX + layout.safeWidth
  const canvasX = padX + layout.minSafeX + layout.canvasLeft
  const canvasY = padTop + minSafeY + layout.canvasTop

  return (
    <svg
      viewBox={`0 0 ${totalW} ${totalH}`}
      className="w-full max-h-48 rounded-control border border-line bg-well/60"
      role="img"
      aria-label="Paper placement diagram relative to the two wall nails"
    >
      {/* Nail line */}
      <line x1={nailL} y1={padTop} x2={nailR} y2={padTop} stroke="currentColor" strokeOpacity="0.25" strokeWidth={3} strokeDasharray="8 8" />
      {/* Safe width guides */}
      <line x1={safeLeftX} y1={padTop} x2={safeLeftX} y2={totalH - 16} stroke="currentColor" strokeOpacity="0.12" strokeWidth={2} />
      <line x1={safeRightX} y1={padTop} x2={safeRightX} y2={totalH - 16} stroke="currentColor" strokeOpacity="0.12" strokeWidth={2} />
      {/* Nails */}
      <circle cx={nailL} cy={padTop} r={10} fill="currentColor" fillOpacity="0.7" />
      <circle cx={nailR} cy={padTop} r={10} fill="currentColor" fillOpacity="0.7" />
      {/* Paper sheet */}
      <rect
        x={paperX}
        y={paperY}
        width={paperWidth}
        height={paperHeight}
        fill="#ffffff"
        fillOpacity="0.92"
        stroke="#6366f1"
        strokeWidth={4}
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
          strokeOpacity="0.55"
          strokeWidth={3}
          strokeDasharray="10 8"
        />
      )}
      {/* Vertical drop indicator */}
      <line
        x1={padX + topDistance / 2}
        y1={padTop}
        x2={padX + topDistance / 2}
        y2={paperY}
        stroke="#6366f1"
        strokeWidth={3}
      />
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
