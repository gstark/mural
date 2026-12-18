import { useState } from 'react'
import {
  formatPaperSize,
  loadSavedPaperUnit,
  PAPER_UNITS,
  savePaperUnit,
  type PaperConfig,
  type PaperLayout,
  type PaperUnit,
} from '../paper'
import { PaperDrawAreaControls } from './PaperSetupPanel'
import { drawBadgeLabel, DrawPillBadge, paperBadgeLabel, PaperPillBadge } from './PaperSizeBadges'

/**
 * Displays an image or SVG preview positioned inside the physical paper sheet outline,
 * with the signature solid paper border + bottom `Paper` badge and dashed marker drawing
 * area border + top `Draw` badge.
 */
export function PaperPreviewFrame({
  layout,
  previewUrl,
  alt,
  unit,
}: {
  layout: PaperLayout
  previewUrl: string | null
  alt: string
  unit: PaperUnit
}) {
  const leftPct = ((layout.canvasLeft - layout.paperLeft) / layout.paperWidth) * 100
  const topPct = ((layout.canvasTop - layout.paperTop) / layout.paperHeight) * 100
  const widthPct = (layout.canvasWidth / layout.paperWidth) * 100
  const heightPct = (layout.canvasHeight / layout.paperHeight) * 100
  const drawCenterXPct = leftPct + widthPct / 2
  const badgeAbove = topPct >= 10

  return (
    <div className="flex flex-col items-center gap-2 rounded-control border border-line bg-well/60 px-3 pt-4 pb-3 [--paper-preview-max-h:min(36dvh,300px)] sm:[--paper-preview-max-h:min(46dvh,420px)] lg:[--paper-preview-max-h:min(68dvh,760px)]">
      <div
        className="relative bg-white border-[1.5px] border-ink/75 shadow-sm max-w-full"
        style={{
          aspectRatio: `${layout.paperWidth} / ${layout.paperHeight}`,
          width: `min(100%, calc(var(--paper-preview-max-h) * ${layout.paperWidth / layout.paperHeight}))`,
        }}
      >
        {/* Printable drawing area inside the paper sheet */}
        <div
          className="absolute overflow-hidden"
          style={{
            left: `${leftPct}%`,
            top: `${topPct}%`,
            width: `${widthPct}%`,
            height: `${heightPct}%`,
          }}
        >
          {previewUrl ? (
            <img src={previewUrl} alt={alt} className="block w-full h-auto select-none pointer-events-none" />
          ) : (
            <div className="w-full h-full bg-marker/[0.06]" />
          )}
          <div
            className="absolute inset-0 border-[1.5px] border-dashed border-marker pointer-events-none"
            aria-hidden="true"
          />
        </div>

        {/* Floating `Draw W × H` pill badge anchored to the top of the drawing area */}
        <div
          className={`absolute z-10 pointer-events-none -translate-x-1/2 ${
            badgeAbove ? '-translate-y-[calc(100%+4px)]' : 'translate-y-1.5'
          }`}
          style={{ left: `${drawCenterXPct}%`, top: `${topPct}%` }}
        >
          <DrawPillBadge label={drawBadgeLabel(layout, unit)} />
        </div>
      </div>

      <PaperPillBadge label={paperBadgeLabel(layout, unit)} />
    </div>
  )
}

/**
 * Compact drawing-area editor shown on the Raster and SVG upload screens when Paper mode is active.
 * Keeps the physical sheet placement on the wall fixed while letting the user shrink or offset the
 * drawable range within the sheet.
 */
export function PaperRangeEditor({
  paper,
  unit,
  onUnitChange,
  onChange,
}: {
  paper: PaperConfig
  unit: PaperUnit
  onUnitChange: (unit: PaperUnit) => void
  onChange: (next: PaperConfig) => void
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-muted">
          Sheet: <span className="text-ink font-medium tabular-nums">{formatPaperSize(paper, unit)}</span>
        </span>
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
              onClick={() => {
                savePaperUnit(u)
                onUnitChange(u)
              }}
              className={`min-h-8 px-2.5 py-1 rounded-control font-medium transition-colors ${
                unit === u ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
              }`}
            >
              {u}
            </button>
          ))}
        </div>
      </div>
      <PaperDrawAreaControls paper={paper} unit={unit} onChange={onChange} compact />
    </div>
  )
}

export function usePaperUnitState(): [PaperUnit, (u: PaperUnit) => void] {
  const [unit, setUnit] = useState<PaperUnit>(loadSavedPaperUnit)
  return [unit, setUnit]
}
