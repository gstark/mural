import { useEffect, useRef, useState } from 'react'
import type { StepKey } from '../routes'

interface Props {
  step: StepKey
  /** Distance between the nails [mm], or null when not known yet */
  distance: number | null
  /** Slightly shorter cap on wide desktop workspace screens so split preview + controls fit above the fold. */
  compact?: boolean
}

// The wall the Mural hangs on: two nails, two belts, the Mural and its pen. It is also the
// progress indicator: the nails spread with the distance, the Mural climbs when the belts are
// retracted and drops to its home position after homing.
// Drawn small enough that the diagram reads at phone width (about 360 px wide).
const W = 440
const H = 196
const NAIL_Y = 34
const MURAL_HIGH = 74
const MURAL_HOME = 112

function nailSpread(distance: number | null) {
  // Not to scale: the spread follows the distance between 600 and 3000 mm.
  if (distance === null) return 0.66
  const t = Math.min(1, Math.max(0, (distance - 600) / 2400))
  return 0.5 + 0.44 * t
}

function muralY(step: StepKey) {
  return step === 'distance' || step === 'surface' || step === 'belts' ? MURAL_HIGH : MURAL_HOME
}

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Eases a number towards its target. Jumps when the person prefers reduced motion. */
function useTween(target: number, ms = 650) {
  const [value, setValue] = useState(target)
  const from = useRef(target)
  useEffect(() => {
    if (prefersReducedMotion()) {
      setValue(target)
      return
    }
    const start = performance.now()
    const startValue = from.current
    let frame = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms)
      const eased = 1 - Math.pow(1 - t, 3)
      const v = startValue + (target - startValue) * eased
      from.current = v
      setValue(v)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target, ms])
  return value
}

export function WallDiagram({ step, distance, compact = false }: Props) {
  const spread = useTween(nailSpread(distance), 400)
  const y = useTween(muralY(step))

  const half = (W * spread) / 2
  const leftX = W / 2 - half
  const rightX = W / 2 + half
  const cx = W / 2

  // Drawing area under the home position, as the firmware lays it out (20 % side margins).
  const areaLeft = leftX + (rightX - leftX) * 0.2
  const areaRight = rightX - (rightX - leftX) * 0.2
  const showArea = step === 'drawing' || step === 'pen' || step === 'draw'
  const placed = step !== 'surface' && step !== 'distance'
  const penDown = step === 'pen' || step === 'draw'

  const label =
    distance === null ? 'Distance not set' : `${distance.toLocaleString('en-US')} mm between the nails`

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className={`w-full h-auto block ${compact ? 'max-h-[112px] sm:max-h-[140px]' : 'max-h-[124px] sm:max-h-[168px]'}`}
      role="img"
      aria-label={label}
    >
      {/* dimension line between the nails */}
      <g className={step === 'distance' ? 'text-marker' : 'text-nail'}>
        <line x1={leftX} y1={12} x2={rightX} y2={12} stroke="currentColor" strokeWidth={1.5} />
        <line x1={leftX} y1={5} x2={leftX} y2={19} stroke="currentColor" strokeWidth={1.5} />
        <line x1={rightX} y1={5} x2={rightX} y2={19} stroke="currentColor" strokeWidth={1.5} />
        <rect x={cx - 52} y={0} width={104} height={24} className="fill-wall" />
        <text x={cx} y={18} textAnchor="middle" fill="currentColor" fontSize={17} fontWeight={600} style={{ fontVariantNumeric: 'tabular-nums' }}>
          {distance === null ? '? mm' : `${distance} mm`}
        </text>
      </g>

      {showArea && (
        <rect
          x={areaLeft}
          y={MURAL_HOME + 34}
          width={areaRight - areaLeft}
          height={H - MURAL_HOME - 38}
          rx={4}
          className="fill-plaster stroke-line"
          strokeWidth={1.5}
          strokeDasharray="6 5"
        />
      )}
      {step === 'draw' && (
        <path
          d={`M ${cx - 34} ${MURAL_HOME + 66} q 17 -26 34 -5 t 34 -3`}
          className="stroke-marker"
          strokeWidth={3}
          fill="none"
          strokeLinecap="round"
        />
      )}

      {/* belts */}
      <g className={placed ? 'stroke-ink' : 'stroke-line'} strokeWidth={1.75} strokeDasharray={placed ? undefined : '3 4'}>
        <line x1={leftX} y1={NAIL_Y} x2={cx - 20} y2={y - 10} />
        <line x1={rightX} y1={NAIL_Y} x2={cx + 20} y2={y - 10} />
      </g>

      {/* nails */}
      {[leftX, rightX].map((x) => (
        <g key={x === leftX ? 'l' : 'r'}>
          <circle cx={x} cy={NAIL_Y} r={6} className="fill-ink" />
          <circle cx={x - 1.5} cy={NAIL_Y - 1.5} r={1.8} className="fill-nail" />
        </g>
      ))}

      {/* the Mural */}
      <g opacity={placed ? 1 : 0.45}>
        <rect x={cx - 30} y={y - 18} width={60} height={34} rx={9} className="fill-plaster stroke-ink" strokeWidth={2} />
        <circle cx={cx - 20} cy={y - 10} r={4} className="fill-ink" />
        <circle cx={cx + 20} cy={y - 10} r={4} className="fill-ink" />
        <line x1={cx} y1={y + 16} x2={cx} y2={y + 24} className="stroke-ink" strokeWidth={2} />
        <circle cx={cx} cy={y + 26} r={penDown ? 4 : 3} className={penDown ? 'fill-marker' : 'fill-nail'} />
      </g>
    </svg>
  )
}
