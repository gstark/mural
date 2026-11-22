// Jog speeds in steps/s. At 1/8 microstepping and the stock pulley, 100 steps/s is about 2 mm/s.
export const JOG_SPEEDS = [
  { label: 'Slow', steps: 650 },
  { label: 'Medium', steps: 1200 },
  { label: 'Fast', steps: 2000 },
]

export const DEFAULT_JOG_SPEED = JOG_SPEEDS[0].steps

interface Props {
  value: number
  onChange: (steps: number) => void
}

export function SpeedSelector({ value, onChange }: Props) {
  return (
    <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Motor speed">
      {JOG_SPEEDS.map((s) => (
        <button
          key={s.steps}
          role="radio"
          aria-checked={value === s.steps}
          onClick={() => onChange(s.steps)}
          className={`rounded-control py-2 text-sm font-medium border transition-colors ${
            value === s.steps
              ? 'bg-marker border-marker text-marker-ink'
              : 'bg-well border-line text-ink hover:border-nail'
          }`}
        >
          {s.label}
        </button>
      ))}
    </div>
  )
}
