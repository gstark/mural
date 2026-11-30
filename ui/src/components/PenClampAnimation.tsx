import { useState } from 'react'
import { Button } from './Button'
import './PenClampAnimation.css'

// How to clamp the pen in the horn-lift holder, as a side view with the wall on the left. CSS
// keyframes in PenClampAnimation.css move the parts; the base styles there are the clamped state,
// which shows when the person prefers reduced motion. Not to scale: 4 units for each mm.
//
// The holder slides in the pen guide. The servo arm turns in the slot of the holder key, with
// 1.5 mm of play. Pen down is 0, the clamp position 12 (3 mm) and pen up 43 (10.7 mm) away from the
// wall. With the pen clamped at the clamp position, pen down keeps the tip on the wall and pushes
// the bot 3 mm off it.
//
// The page can open with the holder, the pen and the horn anywhere, and the pen can be clamped too
// deep. So the first step frees the pen before the arm moves.

const STEPS = [
  'Loosen the bolt. Pull the pen back until its tip is off the wall.',
  'Press Clamp position. The arm moves the holder 3 mm above pen down.',
  'Push the holder toward the wall until it stops on the arm.',
  'Push the pen in until its tip touches the wall. Tighten the bolt.',
  'Pen down: the tip presses 3 mm into the wall, and Mural moves a little off the wall.',
  'Pen up: the tip moves about 8 mm off the wall.',
]

function Arrow({ x1, x2, y }: { x1: number; x2: number; y: number }) {
  const dir = Math.sign(x2 - x1)
  return (
    <g stroke="rgb(var(--marker-strong))" strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <line x1={x1} y1={y} x2={x2} y2={y} />
      <polyline points={`${x2 - dir * 6},${y - 5} ${x2},${y} ${x2 - dir * 6},${y + 5}`} />
    </g>
  )
}

function Dimension({ x1, x2, y, label }: { x1: number; x2: number; y: number; label: string }) {
  return (
    <g stroke="rgb(var(--caution))" strokeWidth={1.5} fill="rgb(var(--caution))">
      <line x1={x1} y1={y} x2={x2} y2={y} />
      <line x1={x1} y1={y - 4} x2={x1} y2={y + 4} />
      <line x1={x2} y1={y - 4} x2={x2} y2={y + 4} />
      <text x={x2 + 5} y={y + 4} stroke="none" fontSize={12} fontWeight={600}>
        {label}
      </text>
    </g>
  )
}

export function PenClampAnimation() {
  const [paused, setPaused] = useState(false)

  return (
    <div className={`pl-anim space-y-3 ${paused ? 'pl-paused' : ''}`}>
      <svg
        viewBox="22 4 252 162"
        className="w-full rounded-control bg-wall"
        role="img"
        aria-label="Side view of the pen holder on the wall, showing how to clamp the pen"
        onClick={() => setPaused((p) => !p)}
      >
        <g className="pl-scene">
          {/* The bot: rollers, bottom plate, pen guide, servo, holder and pen */}
          <g className="pl-bot">
            <circle cx={46} cy={30} r={6} fill="rgb(var(--plaster))" stroke="rgb(var(--nail))" strokeWidth={1.5} />
            <circle cx={46} cy={150} r={6} fill="rgb(var(--plaster))" stroke="rgb(var(--nail))" strokeWidth={1.5} />
            <rect x={52} y={18} width={8} height={144} rx={1.5} fill="rgb(var(--nail))" />
            <rect x={60} y={70} width={90} height={30} rx={2} fill="none" stroke="rgb(var(--nail))" strokeWidth={1.5} />
            <rect x={114} y={146} width={28} height={16} rx={2} fill="rgb(var(--nail))" />

            <g className="pl-holder">
              <g className="pl-pen">
                <path d="M28 83 L28 87 L40 90 L40 80 Z" fill="rgb(var(--marker))" />
                <rect x={40} y={80} width={16} height={10} fill="rgb(var(--nail))" />
                <rect x={56} y={76} width={170} height={18} rx={3} fill="rgb(var(--muted))" />
                <rect x={226} y={75} width={14} height={20} rx={3} fill="rgb(var(--marker))" />
              </g>
              <rect
                x={66}
                y={73}
                width={104}
                height={24}
                rx={3}
                fill="rgb(var(--marker) / 0.12)"
                stroke="rgb(var(--marker))"
                strokeWidth={1.5}
              />
              {/* The key: the floor lip (wall side) and the roof lip, with the arm between them */}
              <g fill="rgb(var(--marker) / 0.25)" stroke="rgb(var(--marker))" strokeWidth={1.5}>
                <rect x={90} y={97} width={7.5} height={23} rx={1.5} />
                <rect x={109.5} y={97} width={7.5} height={23} rx={1.5} />
              </g>
              <rect x={150} y={65} width={10} height={8} rx={1.5} className="pl-bolt" />
            </g>

            <g transform="translate(128 150)">
              <rect className="pl-arm" x={-3} y={-48} width={6} height={48} rx={3} fill="rgb(var(--ink))" />
            </g>
            <circle cx={128} cy={150} r={5} fill="rgb(var(--ink))" />
          </g>

          {/* The wall, drawn last so it stays in front */}
          <rect x={0} y={0} width={40} height={170} fill="rgb(var(--well))" />
          <line x1={40} y1={0} x2={40} y2={170} stroke="rgb(var(--line))" strokeWidth={2} />
          <text x={31} y={162} textAnchor="middle" fontSize={9} fill="rgb(var(--muted))">
            wall
          </text>

          <g className="pl-pull-pen">
            <Arrow x1={226} x2={262} y={58} />
            <text x={268} y={48} textAnchor="end" fontSize={12} fontWeight={600} fill="rgb(var(--marker-strong))">
              pull the pen back
            </text>
          </g>
          <g className="pl-push-holder">
            <Arrow x1={236} x2={196} y={58} />
            <text x={196} y={48} fontSize={12} fontWeight={600} fill="rgb(var(--marker-strong))">
              push the holder
            </text>
          </g>
          <g className="pl-push-pen">
            <Arrow x1={268} x2={236} y={58} />
            <text x={268} y={48} textAnchor="end" fontSize={12} fontWeight={600} fill="rgb(var(--marker-strong))">
              push the pen
            </text>
          </g>
          <g className="pl-press">
            <Dimension x1={40} x2={52} y={14} label="3 mm off the wall" />
          </g>
          <g className="pl-clear">
            <Dimension x1={40} x2={71} y={112} label="8 mm" />
          </g>
          <text x={270} y={162} textAnchor="end" fontSize={9} fill="rgb(var(--muted))">
            not to scale
          </text>
        </g>
      </svg>

      <ol className="space-y-1.5 text-sm text-ink list-decimal pl-5">
        {STEPS.map((step, i) => (
          <li key={step} className={`pl-step pl-step-${i + 1}`}>
            {step}
          </li>
        ))}
      </ol>
      <Button variant="quiet" className="motion-reduce:hidden" onClick={() => setPaused((p) => !p)}>
        {paused ? 'Play' : 'Pause'}
      </Button>
    </div>
  )
}
