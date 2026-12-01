import { useState } from 'react'
import { Button } from './Button'
import './PenClampAnimation.css'

// How to set the pen in the horn-lift holder, as a side view with the wall on the left. CSS
// keyframes in PenClampAnimation.css move the parts; the base styles there are the clamped state,
// which shows when the person prefers reduced motion. Not to scale: 4 units for each mm.
//
// The holder slides in the pen guide. The servo arm turns in the slot of the holder key, with
// 1.5 mm of play. Pen down is 0, the insert position 12 (3 mm) and pen up 43 (10.7 mm) away from the
// wall. With the pen clamped at the insert position, pen down keeps the tip on the wall and pushes
// the bot 3 mm off it.
//
// The page can open with the holder, the pen and the horn anywhere. So the steps start with the pen
// out of the holder. The insert position puts the holder on the arm, and the pen goes in after it. Nobody
// pushes the holder: a hard push turns the servo back, and the holder drops to its lowest point.
// Clamped there, the pen is above pen down, and pen down cannot press it (wall test, 2026-11-30).

const STEPS = [
  'Loosen the bolt and take the pen out of the holder. Press Move holder to insert pen. The arm now holds the holder 3 mm above pen down.',
  'Put the pen in from the back. Slide it gently until its tip touches the wall. Do not push the holder: a hard push turns the servo back, and the holder drops too low.',
  'Tighten the bolt.',
  'Test: press Pen down. The tip presses 3 mm into the wall, and Mural moves a little off the wall.',
  'Test: press Pen up. The tip moves about 8 mm off the wall.',
  'Test each corner: press Pen up, a corner button, then Pen down. The pen must make a mark. Start with Bottom left.',
]

const LABEL = { fontSize: 12, fontWeight: 600, fill: 'rgb(var(--marker-strong))' }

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
        viewBox="22 -36 252 202"
        className="w-full rounded-control bg-wall"
        role="img"
        aria-label="Side view of the pen holder on the wall, showing how to set the pen"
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
              {/* The pen moves with the holder once it is in. Before that, its keyframes cancel the
                  moves of the holder, so it waits in the same place above the bot. */}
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
          <rect x={0} y={-40} width={40} height={210} fill="rgb(var(--well))" />
          <line x1={40} y1={-40} x2={40} y2={170} stroke="rgb(var(--line))" strokeWidth={2} />
          <text x={31} y={162} textAnchor="middle" fontSize={9} fill="rgb(var(--muted))">
            wall
          </text>

          <g className="pl-arm-holds">
            <text x={146} y={132} fontSize={11} fontWeight={600} fill="rgb(var(--ok))">
              the arm holds it
            </text>
          </g>
          <g className="pl-push-pen">
            <Arrow x1={268} x2={236} y={58} />
            <text x={268} y={48} textAnchor="end" {...LABEL}>
              slide the pen in
            </text>
          </g>
          <g className="pl-tip">
            <circle cx={40} cy={85} r={7} fill="none" stroke="rgb(var(--ok))" strokeWidth={2} />
            <text x={66} y={62} fontSize={11} fontWeight={600} fill="rgb(var(--ok))">
              tip on the wall
            </text>
          </g>
          <g className="pl-tighten">
            <text x={268} y={48} textAnchor="end" {...LABEL}>
              tighten the bolt
            </text>
          </g>
          <g className="pl-press">
            <Dimension x1={40} x2={52} y={14} label="3 mm off the wall" />
          </g>
          <g className="pl-clear">
            <Dimension x1={40} x2={71} y={112} label="8 mm" />
          </g>
          <g className="pl-corners">
            <text x={156} y={-14} textAnchor="middle" {...LABEL}>
              Repeat at each corner
            </text>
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
