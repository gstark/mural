import { formatPenSpec } from '../penWidth'
import { formatCompactDuration } from '../hooks/useDrawingTime'
import {
  LAYER_ROLE_LABELS,
  currentPassLayer,
  passColorHex,
  passDisplayName,
  type MultiPassJob,
} from '../multiPass'

export function PassPenBanner({
  job,
  heading,
  hint,
  compact = false,
  passSeconds = null,
  speedSteps,
}: {
  job: MultiPassJob
  heading?: string
  hint?: string
  compact?: boolean
  /** Estimated drawing time [s] for each pass (indexed by pass index) at the selected speed. */
  passSeconds?: (number | null)[] | null
  /** Selected speed [steps/s] shown alongside the estimated time when provided. */
  speedSteps?: number
}) {
  const layer = currentPassLayer(job)
  if (!layer) return null

  const total = job.layers.length
  const passNum = layer.passIndex + 1
  const isSwap = job.completedIndices.length > 0 || job.skippedIndices.length > 0
  const title =
    heading ??
    (isSwap
      ? `Swap to Pass ${passNum} of ${total}`
      : `Load pen for Pass ${passNum} of ${total}`)

  const doneSet = new Set(job.completedIndices)
  const skipSet = new Set(job.skippedIndices)
  const activeSec = passSeconds?.[job.activePassIndex] ?? null
  const allMeasured =
    passSeconds !== null &&
    passSeconds.length === total &&
    passSeconds.every((s): s is number => typeof s === 'number' && Number.isFinite(s))
  const totalSec = allMeasured ? passSeconds.reduce((sum, s) => sum + s, 0) : null

  return (
    <div className="rounded-control border border-marker/60 bg-marker/10 p-3 space-y-2.5 text-sm">
      <div className="flex items-center gap-3">
        <span
          className="w-8 h-8 rounded-full border-2 border-ink/25 shadow-sm shrink-0"
          style={{ backgroundColor: passColorHex(layer) }}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-marker">{title}</p>
            {activeSec !== null && (
              <span
                className="text-xs font-mono font-semibold text-ink tabular-nums shrink-0"
                title={speedSteps ? `Estimated at ${speedSteps} steps/s` : 'Estimated draw time'}
              >
                ~{formatCompactDuration(activeSec)}
              </span>
            )}
          </div>
          <p className="font-semibold text-ink truncate">
            {passDisplayName(layer)}
            <span className="ml-1.5 text-xs font-normal text-muted">
              ({LAYER_ROLE_LABELS[layer.role]})
            </span>
          </p>
          <p className="text-xs text-muted">
            {formatPenSpec(layer.pen)}
            {layer.pen.inkType === 'opaque' ? ' · Opaque paint' : ' · Translucent dye'}
            {layer.pen.color ? ` · ${layer.pen.color}` : ''}
          </p>
        </div>
      </div>

      {hint && <p className="text-xs text-muted leading-relaxed">{hint}</p>}

      {!compact && total > 1 && (
        <div className="space-y-1.5 pt-0.5">
          <div className="flex flex-wrap gap-1.5" aria-label="Multi-pass progress">
            {job.layers.map((l, idx) => {
              const isActive = idx === job.activePassIndex
              const isDone = doneSet.has(idx)
              const isSkipped = skipSet.has(idx)
              const sec = passSeconds?.[idx] ?? null
              return (
                <span
                  key={l.id}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
                    isActive
                      ? 'border-marker bg-plaster text-ink font-semibold'
                      : isDone
                        ? 'border-ok/50 bg-ok/10 text-ink'
                        : isSkipped
                          ? 'border-line/60 bg-well/40 text-muted line-through'
                          : 'border-line bg-well/60 text-muted'
                  }`}
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full border border-ink/25 shrink-0"
                    style={{ backgroundColor: passColorHex(l) }}
                  />
                  <span>
                    {isDone ? '✓ ' : isActive ? '→ ' : ''}#{idx + 1} {passDisplayName(l)}
                  </span>
                  {sec !== null && (
                    <span className={`tabular-nums ${isActive ? 'text-marker font-medium' : 'text-muted/90'}`}>
                      · {formatCompactDuration(sec)}
                    </span>
                  )}
                </span>
              )
            })}
          </div>
          {totalSec !== null && (
            <p className="text-[11px] text-muted tabular-nums">
              Est. render time{speedSteps ? ` at ${speedSteps} steps/s` : ''}:{' '}
              <span className="text-ink font-medium">~{formatCompactDuration(activeSec ?? 0)} this pass</span>
              {' · '}
              <span className="text-ink font-medium">~{formatCompactDuration(totalSec)} total</span>
            </p>
          )}
        </div>
      )}
    </div>
  )
}
