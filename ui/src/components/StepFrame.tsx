import type { ReactNode } from 'react'
import { STEPS, type StepKey } from '../routes'
import { WallDiagram } from './WallDiagram'

interface Props {
  step: StepKey
  distance: number | null
  /** Expand the content container on wide viewports for side-by-side preview + controls layouts. */
  wide?: boolean
  /** Moves the board back to an earlier step. Absent while a step cannot be left. */
  onGoBack?: (step: StepKey) => void
  children: ReactNode
}

/** Earlier steps the board can return to. Homing always follows the belts step, so Home is not one. */
export function canGoBack(target: StepKey, current: StepKey): boolean {
  const t = STEPS.findIndex((s) => s.key === target)
  const c = STEPS.findIndex((s) => s.key === current)
  return t < c && target !== 'home'
}

// Every step: the wall at the top, where we are in the sequence, then the step's own screen.
export function StepFrame({ step, distance, wide = false, onGoBack, children }: Props) {
  const index = STEPS.findIndex((s) => s.key === step)
  return (
    <div
      className={`w-full mx-auto px-4 sm:px-6 pt-4 pb-24 space-y-4 ${
        wide ? 'max-w-xl lg:max-w-5xl xl:max-w-6xl' : 'max-w-xl'
      }`}
    >
      <div className="max-w-xl mx-auto space-y-4">
        <div className="pt-2">
          <WallDiagram step={step} distance={distance} compact={wide} />
        </div>

        <nav aria-label="Setup steps" className="space-y-1">
          <ol className="grid grid-cols-7 gap-1.5">
            {STEPS.map((s, i) => {
              const back = onGoBack && canGoBack(s.key, step)
              const hint =
                i === index
                  ? `${s.name}: this step`
                  : back
                    ? `Back to ${s.name}`
                    : i < index
                      ? `${s.name}: done. To home again, go back to Belts`
                      : s.name
              const bar = (
                <span
                  className={`block h-1 rounded-full transition-colors ${
                    i < index ? 'bg-ink' : i === index ? 'bg-marker' : 'bg-line'
                  } ${back ? 'group-hover:bg-marker' : ''}`}
                />
              )
              // Tooltip above the bar. The outer ones line up with the edge so they stay on screen.
              const tipPosition = i === 0 ? 'left-0' : i === STEPS.length - 1 ? 'right-0' : 'left-1/2 -translate-x-1/2'
              const tip = (
                <span
                  role="tooltip"
                  className={`pointer-events-none absolute bottom-full mb-1 ${tipPosition} whitespace-nowrap rounded-control bg-ink px-2.5 py-1 text-xs font-medium text-wall opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100`}
                >
                  {hint}
                </span>
              )
              return (
                <li key={s.key} aria-current={i === index ? 'step' : undefined} className="relative">
                  {back ? (
                    <button
                      type="button"
                      onClick={() => onGoBack(s.key)}
                      aria-label={hint}
                      className="group relative block w-full py-2.5 cursor-pointer"
                    >
                      {bar}
                      {tip}
                    </button>
                  ) : (
                    <span className="group relative block w-full py-2.5" tabIndex={-1} aria-label={hint}>
                      {bar}
                      {tip}
                    </span>
                  )}
                </li>
              )
            })}
          </ol>
          <p className="flex justify-between text-sm">
            <span className="font-semibold text-ink">{STEPS[index].name}</span>
            <span className="text-muted tabular-nums">
              {index + 1} of {STEPS.length}
            </span>
          </p>
        </nav>
      </div>

      {children}
    </div>
  )
}
