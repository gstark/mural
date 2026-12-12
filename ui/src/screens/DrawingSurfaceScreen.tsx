import { useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { PaperSetupPanel } from '../components/PaperSetupPanel'
import {
  DEFAULT_PAPER,
  formatPaperSize,
  loadSavedPaperUnit,
  type PaperConfig,
  type PaperUnit,
} from '../paper'

interface Props {
  paper: PaperConfig | null
  initialPhase?: 'choose' | 'paper'
  onChooseWall: () => void
  onChoosePaper: (paper: PaperConfig) => void
}

function OrientationIcon({ orientation }: { orientation: 'landscape' | 'portrait' }) {
  const isLandscape = orientation === 'landscape'
  const w = isLandscape ? 38 : 26
  const h = isLandscape ? 26 : 38
  const x = (44 - w) / 2
  const y = (44 - h) / 2
  const inset = 5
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
        rx={3}
        className="fill-plaster/60 stroke-current"
        strokeWidth={2}
      />
      <rect
        x={x + inset}
        y={y + inset}
        width={w - inset * 2}
        height={h - inset * 2}
        rx={1.5}
        stroke="currentColor"
        strokeOpacity={0.45}
        strokeWidth={1.25}
        strokeDasharray="3 2.5"
      />
    </svg>
  )
}

// Step 1: pick Full wall or Paper before setting the pin distance, so Paper mode can compute an
// optimal pin spacing (or let the user specify their own) from the chosen sheet.
export function DrawingSurfaceScreen({
  paper,
  initialPhase = 'choose',
  onChooseWall,
  onChoosePaper,
}: Props) {
  const [phase, setPhase] = useState<'choose' | 'paper'>(initialPhase)
  const [draftPaper, setDraftPaper] = useState<PaperConfig>(() => paper ?? { ...DEFAULT_PAPER })
  const [unit, setUnit] = useState<PaperUnit>(loadSavedPaperUnit)

  function pickOrientation(landscape: boolean) {
    const shortSide = Math.min(draftPaper.widthMm, draftPaper.heightMm)
    const longSide = Math.max(draftPaper.widthMm, draftPaper.heightMm)
    const oriented: PaperConfig = {
      ...draftPaper,
      widthMm: landscape ? longSide : shortSide,
      heightMm: landscape ? shortSide : longSide,
    }
    setDraftPaper(oriented)
    onChoosePaper(oriented)
  }

  if (phase === 'paper') {
    const shortSide = Math.min(draftPaper.widthMm, draftPaper.heightMm)
    const longSide = Math.max(draftPaper.widthMm, draftPaper.heightMm)
    const landscapeLabel = formatPaperSize({ ...draftPaper, widthMm: longSide, heightMm: shortSide }, unit)
    const portraitLabel = formatPaperSize({ ...draftPaper, widthMm: shortSide, heightMm: longSide }, unit)

    return (
      <Card title="Paper size" subtitle="Choose your sheet size and border margin, then pick an orientation.">
        <PaperSetupPanel
          paper={draftPaper}
          onChange={(next) => {
            if (next) setDraftPaper(next)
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
            <OrientationIcon orientation="landscape" />
            <div>
              <p className="text-base font-semibold text-ink">Landscape</p>
              <p className="text-xs text-muted tabular-nums mt-0.5">{landscapeLabel}</p>
            </div>
          </button>
          <button
            type="button"
            onClick={() => pickOrientation(false)}
            className="group rounded-control px-4 py-5 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center space-y-2"
          >
            <OrientationIcon orientation="portrait" />
            <div>
              <p className="text-base font-semibold text-ink">Portrait</p>
              <p className="text-xs text-muted tabular-nums mt-0.5">{portraitLabel}</p>
            </div>
          </button>
        </div>
        <Button variant="secondary" onClick={() => setPhase('choose')}>
          Back
        </Button>
      </Card>
    )
  }

  return (
    <Card title="Where will Mural draw?" subtitle="Draw on the whole wall, or on a sheet of paper taped to it.">
      <div className="space-y-3">
        <button
          type="button"
          onClick={onChooseWall}
          className="w-full rounded-control px-5 py-6 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center"
        >
          <p className="text-base font-semibold text-ink">Full wall</p>
          <p className="text-sm text-muted mt-1">Draw directly across Mural&apos;s full safe width</p>
        </button>
        <button
          type="button"
          onClick={() => setPhase('paper')}
          className="w-full rounded-control px-5 py-6 bg-well hover:bg-line border border-line hover:border-marker transition-all text-center"
        >
          <p className="text-base font-semibold text-ink">Paper</p>
          <p className="text-sm text-muted mt-1">
            {paper
              ? `Pick sheet size and orientation (last used ${formatPaperSize(paper)})`
              : 'Pick sheet size and orientation, then compute or set pin distance'}
          </p>
        </button>
      </div>
    </Card>
  )
}
