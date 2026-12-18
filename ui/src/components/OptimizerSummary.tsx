import { Button } from './Button'
import { formatDuration } from '../hooks/useDrawingTime'

export interface OptimizerScoreMetrics {
  toneFar: number
  ssim: number
  highlight: number
  maxDose: number
  colorError?: number
}

export interface OptimizerPresetItem {
  label: string
  seconds: number
  totalError: number
}

interface OptimizerSummaryProps {
  running: boolean
  disabled?: boolean
  lockedCount?: number
  statusText: string
  warnStatus?: boolean
  onRun: () => void
  onCancel: () => void
  onEnableUnlimited?: () => void
  score: OptimizerScoreMetrics | null
  presets: OptimizerPresetItem[]
  onSelectPreset: (index: number) => void
}

function pct(err: number): string {
  return `${(err * 100).toFixed(1)}%`
}

/** Shared button bar, live status note, quality scorecard, and preset pills for renderer optimizers. */
export function OptimizerSummary({
  running,
  disabled = false,
  lockedCount = 0,
  statusText,
  warnStatus = false,
  onRun,
  onCancel,
  onEnableUnlimited,
  score,
  presets,
  onSelectPreset,
}: OptimizerSummaryProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        {!running ? (
          <Button variant="secondary" onClick={onRun} disabled={disabled}>
            {lockedCount > 0 ? `Auto-optimize (${lockedCount} locked)` : 'Auto-optimize all settings'}
          </Button>
        ) : (
          <Button variant="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>

      <p className={`text-xs leading-relaxed ${warnStatus && !running ? 'text-warn' : 'text-muted'}`} role="status">
        {statusText}
        {warnStatus && !running && onEnableUnlimited && (
          <>
            {' '}
            <button
              type="button"
              disabled={disabled}
              onClick={onEnableUnlimited}
              className="underline font-medium text-marker hover:opacity-80"
            >
              Switch to Unlimited
            </button>
          </>
        )}
      </p>

      {score && !running && (
        <div
          className={`grid grid-cols-2 ${score.colorError !== undefined ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-x-3 gap-y-1.5 text-xs bg-well rounded-control px-3 py-2 border border-line tabular-nums`}
        >
          {score.colorError !== undefined && (
            <div>
              <span className="text-muted">Color:</span>{' '}
              <span className="text-ink font-medium">{((1 - score.colorError) * 100).toFixed(0)}%</span>
            </div>
          )}
          <div>
            <span className="text-muted">Tone:</span>{' '}
            <span className="text-ink font-medium">{((1 - score.toneFar) * 100).toFixed(0)}%</span>
          </div>
          <div>
            <span className="text-muted">Structure:</span>{' '}
            <span className="text-ink font-medium">{((1 - score.ssim) * 100).toFixed(0)}%</span>
          </div>
          <div>
            <span className="text-muted">Highlights:</span>{' '}
            <span className="text-ink font-medium">{((1 - score.highlight) * 100).toFixed(0)}%</span>
          </div>
          <div>
            <span className="text-muted">Peak passes:</span>{' '}
            <span className="text-ink font-medium">{score.maxDose.toFixed(1)}×</span>
          </div>
        </div>
      )}

      {presets.length > 1 && !running && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Presets:</span>
          {presets.map((alt, i) => (
            <button
              key={alt.label}
              type="button"
              disabled={disabled}
              onClick={() => onSelectPreset(i)}
              className="min-h-9 px-3 py-1 rounded-full border border-line bg-well text-ink hover:border-marker capitalize tabular-nums"
            >
              {alt.label} ({formatDuration(alt.seconds)}, {pct(alt.totalError)})
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
