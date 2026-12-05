interface ProgressBarProps {
  label?: string
  /** Percent, or null when the amount is not known: the bar then shows a moving block. */
  value: number | null
  animated?: boolean
  color?: 'indigo' | 'emerald'
}

export function ProgressBar({ label, value, animated = false, color = 'indigo' }: ProgressBarProps) {
  const colors = {
    indigo: 'bg-marker',
    emerald: 'bg-ok',
  }

  return (
    <div className="space-y-1">
      {label && <p className="text-xs text-muted">{label}</p>}
      <div
        className="w-full h-2 bg-well rounded-full overflow-hidden"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value === null ? undefined : Math.round(value)}
      >
        {value === null ? (
          // The transform runs in the compositor of the browser, so the block moves also while the page is busy.
          <div className={`h-full w-1/4 rounded-full animate-bar-slide motion-reduce:animate-pulse ${colors[color]}`} />
        ) : (
          <div
            className={`h-full rounded-full transition-all duration-300 ${colors[color]} ${
              animated ? 'animate-pulse' : ''
            }`}
            style={{ width: `${value}%` }}
          />
        )}
      </div>
    </div>
  )
}
