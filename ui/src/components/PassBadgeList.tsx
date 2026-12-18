import { LAYER_ROLE_LABELS, passColorHex, passDisplayName, type MultiPassLayer } from '../multiPass'

export function PassBadgeList({
  layers,
  className = '',
}: {
  layers: MultiPassLayer[]
  className?: string
}) {
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {layers.map((layer) => (
        <span
          key={layer.id}
          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-plaster px-2.5 py-0.5 text-xs text-ink"
        >
          <span
            className="w-2.5 h-2.5 rounded-full border border-ink/25 shrink-0"
            style={{ backgroundColor: passColorHex(layer) }}
          />
          <span>
            #{layer.passIndex + 1} {passDisplayName(layer)}
          </span>
          <span className="text-muted">({LAYER_ROLE_LABELS[layer.role]})</span>
        </span>
      ))}
    </div>
  )
}
