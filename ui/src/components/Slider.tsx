import type { ReactNode } from 'react'

interface SliderProps {
  id?: string
  label: string
  min: number
  max: number
  step?: number
  value: number
  onChange: (value: number) => void
  className?: string
  disabled?: boolean
  /** Optional control rendered inline next to the label (e.g. an optimizer lock toggle). */
  labelAdornment?: ReactNode
}

export function Slider({ id, label, min, max, step = 1, value, onChange, className = '', disabled = false, labelAdornment }: SliderProps) {
  return (
    <div className={`space-y-1 ${className} ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      <div className="flex justify-between items-center gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {labelAdornment}
          <label htmlFor={id} className="text-sm text-muted truncate">
            {label}
          </label>
        </div>
        <span className="text-sm font-semibold text-ink shrink-0">{value}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step="any"
        value={value}
        disabled={disabled}
        onChange={(e) => {
          const raw = Number(e.target.value)
          const decimals = (step.toString().split('.')[1] ?? '').length
          const snapped = parseFloat((Math.round(raw / step) * step).toFixed(decimals))
          const next = Math.max(min, Math.min(max, snapped))
          if (next !== value) onChange(next)
        }}
        className="w-full h-2 sm:h-3 2xl:h-4 rounded-full cursor-pointer accent-marker"
      />
    </div>
  )
}
