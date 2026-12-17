import { useState } from 'react'
import {
  formatDimensions,
  formatPaperSize,
  loadSavedPaperUnit,
  PAPER_UNITS,
  savePaperUnit,
  type PaperConfig,
  type PaperLayout,
  type PaperUnit,
} from '../paper'
import { PaperDrawAreaControls } from './PaperSetupPanel'

/**
 * Displays an image or SVG preview positioned inside the physical paper sheet outline,
 * with a dashed frame showing the active drawing area (clipped to the printable range).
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

  return (
    <div className="flex justify-center rounded-[min(1vw,12px)] border border-line bg-well/60 p-3">
      <div
        className="relative bg-white border border-line shadow-sm overflow-hidden max-w-full"
        style={{
          aspectRatio: `${layout.paperWidth} / ${layout.paperHeight}`,
          width: `min(100%, calc(min(52dvh, 460px) * ${layout.paperWidth / layout.paperHeight}))`,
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
            <div className="w-full h-full flex flex-col items-center justify-center bg-marker/5 text-center p-2">
              <span className="text-xs font-semibold text-ink tabular-nums">
                {formatDimensions(layout.canvasWidth, layout.canvasHeight, unit)}
              </span>
              <span className="text-[11px] text-muted">Drawing area</span>
            </div>
          )}
          {layout.hasInsetCanvas && (
            <div
              className="absolute inset-0 border border-dashed border-marker/80 pointer-events-none"
              aria-hidden="true"
            />
          )}
        </div>
      </div>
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
          className="inline-flex rounded-control border border-line bg-well p-0.5 text-[11px]"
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
              className={`px-2 py-0.5 rounded-control font-medium transition-colors ${
                unit === u ? 'bg-marker text-white' : 'text-muted hover:text-ink'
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
