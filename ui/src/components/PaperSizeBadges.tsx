import { formatDimensions, formatPaperSize, type PaperLayout, type PaperUnit } from '../paper'

export function paperBadgeLabel(layout: PaperLayout, unit: PaperUnit): string {
  return `Paper ${formatPaperSize(layout.paper, unit)}`
}

export function drawBadgeLabel(layout: PaperLayout, unit: PaperUnit): string {
  return `Draw ${formatDimensions(layout.canvasWidth, layout.canvasHeight, unit)}`
}

/** HTML pill badge matching the Virtual Bot's `Paper W × H` style. */
export function PaperPillBadge({ label, className = '' }: { label: string; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-[5px] border border-line bg-plaster px-2 py-0.5 font-mono text-[11px] font-semibold leading-tight text-ink shadow-sm whitespace-nowrap tabular-nums ${className}`}
    >
      {label}
    </span>
  )
}

/** HTML pill badge matching the Virtual Bot's `Draw W × H` style. */
export function DrawPillBadge({ label, className = '' }: { label: string; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-[5px] border border-marker bg-paper px-2 py-0.5 font-mono text-[11px] font-semibold leading-tight text-marker shadow-sm whitespace-nowrap tabular-nums ${className}`}
    >
      {label}
    </span>
  )
}

/** SVG pill badge matching the Virtual Bot's Paper / Draw pill style (scaled to viewBox units). */
export function SvgPillBadge({
  cx,
  cy,
  text,
  fontSize,
  variant,
}: {
  cx: number
  cy: number
  text: string
  fontSize: number
  variant: 'paper' | 'draw'
}) {
  const padX = fontSize * 0.65
  const h = fontSize * 1.65
  const approxCharW = fontSize * 0.62
  const w = Math.max(fontSize * 4, text.length * approxCharW + padX * 2)
  const rx = h * 0.28
  const fill = variant === 'draw' ? 'rgb(var(--paper))' : 'rgb(var(--plaster))'
  const stroke = variant === 'draw' ? 'rgb(var(--marker))' : 'rgb(var(--line))'
  const color = variant === 'draw' ? 'rgb(var(--marker))' : 'rgb(var(--ink))'

  return (
    <g>
      <rect
        x={cx - w / 2}
        y={cy - h / 2}
        width={w}
        height={h}
        rx={rx}
        fill={fill}
        stroke={stroke}
        strokeWidth={fontSize * 0.11}
      />
      <text
        x={cx}
        y={cy}
        textAnchor="middle"
        dominantBaseline="central"
        fill={color}
        fontSize={fontSize}
        fontWeight="700"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
      >
        {text}
      </text>
    </g>
  )
}
