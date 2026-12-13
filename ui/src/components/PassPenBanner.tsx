import { formatPenSpec } from '../penWidth'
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
}: {
  job: MultiPassJob
  heading?: string
  hint?: string
  compact?: boolean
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

  return (
    <div className="rounded-control border border-marker/60 bg-marker/10 p-3 space-y-2.5 text-sm">
      <div className="flex items-center gap-3">
        <span
          className="w-8 h-8 rounded-full border-2 border-ink/25 shadow-sm shrink-0"
          style={{ backgroundColor: passColorHex(layer) }}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-marker">{title}</p>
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
        <div className="flex flex-wrap gap-1.5 pt-0.5" aria-label="Multi-pass progress">
          {job.layers.map((l, idx) => {
            const isActive = idx === job.activePassIndex
            const isDone = doneSet.has(idx)
            const isSkipped = skipSet.has(idx)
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
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
