export interface SegmentedOption<T extends string> {
  value: T
  label: string
  disabled?: boolean
}

interface SegmentedControlProps<T extends string> {
  ariaLabel: string
  value: T
  options: readonly SegmentedOption<T>[]
  onChange: (value: T) => void
  disabled?: boolean
  fullWidth?: boolean
  size?: 'sm' | 'md'
  className?: string
}

/** Shared accessible segmented toggle using consistent tokens and touch-friendly targets. */
export function SegmentedControl<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  disabled = false,
  fullWidth = false,
  size = 'md',
  className = '',
}: SegmentedControlProps<T>) {
  const layoutClass = fullWidth ? 'grid w-full' : 'inline-flex'
  const buttonSizeClass = size === 'sm' ? 'min-h-8 px-2.5 py-1 text-xs' : 'min-h-9 px-3 py-1.5 text-xs'

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`${layoutClass} gap-0.5 rounded-control border border-line bg-well p-0.5 ${className}`}
      style={fullWidth ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            disabled={disabled || opt.disabled}
            onClick={() => {
              if (!active) onChange(opt.value)
            }}
            className={`${buttonSizeClass} rounded-control font-medium transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
              active ? 'bg-marker text-marker-ink shadow-sm' : 'text-muted hover:text-ink'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
