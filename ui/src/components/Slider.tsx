import { useEffect, useRef, useState, type ReactNode } from 'react'

const SLIDER_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

interface SliderProps {
  id?: string
  label: string
  min: number
  max: number
  step?: number
  value: number
  onChange: (value: number) => void
  /** When true, updates the thumb and readout live while dragging, and only calls onChange on release. */
  commitOnRelease?: boolean
  className?: string
  disabled?: boolean
  /** Optional control rendered inline next to the label (e.g. an optimizer lock toggle). */
  labelAdornment?: ReactNode
}

export function Slider({
  id,
  label,
  min,
  max,
  step = 1,
  value,
  onChange,
  commitOnRelease = false,
  className = '',
  disabled = false,
  labelAdornment,
}: SliderProps) {
  const [draft, setDraft] = useState<number | null>(null)
  const draftRef = useRef<number | null>(null)
  const interactingRef = useRef(false)
  const valueRef = useRef(value)
  valueRef.current = value
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    return () => {
      cleanupRef.current?.()
    }
  }, [])

  function snap(raw: number): number {
    const decimals = (step.toString().split('.')[1] ?? '').length
    const snapped = parseFloat((Math.round(raw / step) * step).toFixed(decimals))
    return Math.max(min, Math.min(max, snapped))
  }

  function commitDraft() {
    interactingRef.current = false
    cleanupRef.current?.()
    cleanupRef.current = null
    const pending = draftRef.current
    draftRef.current = null
    setDraft(null)
    if (pending !== null && pending !== valueRef.current) {
      onChangeRef.current(pending)
    }
  }

  function startPointerInteraction() {
    if (!commitOnRelease) return
    interactingRef.current = true
    cleanupRef.current?.()
    const onRelease = () => commitDraft()
    window.addEventListener('pointerup', onRelease, { once: true })
    window.addEventListener('pointercancel', onRelease, { once: true })
    cleanupRef.current = () => {
      window.removeEventListener('pointerup', onRelease)
      window.removeEventListener('pointercancel', onRelease)
    }
  }

  const displayed = draft !== null ? draft : value

  return (
    <div className={`space-y-1 ${className} ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
      <div className="flex justify-between items-center gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          {labelAdornment}
          <label htmlFor={id} className="text-sm text-muted truncate">
            {label}
          </label>
        </div>
        <span className="text-sm font-semibold text-ink tabular-nums shrink-0">{displayed}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step="any"
        value={displayed}
        disabled={disabled}
        onPointerDown={startPointerInteraction}
        onKeyDown={(e) => {
          if (commitOnRelease && SLIDER_KEYS.has(e.key)) {
            interactingRef.current = true
          }
        }}
        onKeyUp={(e) => {
          if (commitOnRelease && SLIDER_KEYS.has(e.key)) {
            commitDraft()
          }
        }}
        onBlur={() => {
          if (commitOnRelease && (interactingRef.current || draftRef.current !== null)) {
            commitDraft()
          }
        }}
        onChange={(e) => {
          const next = snap(Number(e.target.value))
          if (commitOnRelease && interactingRef.current) {
            draftRef.current = next
            setDraft(next)
            return
          }
          if (next !== value) onChange(next)
        }}
        className="w-full h-2 sm:h-3 2xl:h-4 rounded-full cursor-pointer accent-marker"
      />
    </div>
  )
}
