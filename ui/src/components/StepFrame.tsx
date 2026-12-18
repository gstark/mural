import type { ReactNode } from 'react'
import { STEPS, type StepKey } from '../routes'
import { WallDiagram } from './WallDiagram'

const SETUP_STEPS: { key: StepKey; name: string }[] = STEPS.slice(0, 4)
const STUDIO_STEPS: { key: StepKey; name: string }[] = STEPS.slice(4)

export function isSetupStep(step: StepKey): boolean {
  return step === 'surface' || step === 'distance' || step === 'belts' || step === 'home'
}

interface Props {
  step: StepKey
  distance: number | null
  /** Short description of the active surface (e.g. "Full wall" or "A4 paper") for the studio header. */
  surfaceSummary?: string | null
  /** Expand the content container on wide viewports for side-by-side preview + controls layouts. */
  wide?: boolean
  /** Inline connection badge shown in the top utility bar. */
  statusBadge?: ReactNode
  /** Global machine and diagnostic actions shown in the top utility bar. */
  utilityActions?: ReactNode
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

// Top utility bar + either the 4-step setup wizard header (with WallDiagram) or a compact studio
// workspace header once Mural is homed, aligned to the same container width as the screen body.
export function StepFrame({
  step,
  distance,
  surfaceSummary = null,
  wide = false,
  statusBadge,
  utilityActions,
  onGoBack,
  children,
}: Props) {
  const inSetup = isSetupStep(step)
  const containerMax = wide ? 'max-w-[1840px]' : 'max-w-2xl'
  const setupIndex = SETUP_STEPS.findIndex((s) => s.key === step)
  const studioIndex = STUDIO_STEPS.findIndex((s) => s.key === step)

  return (
    <div className="min-h-dvh flex flex-col">
      <header className="sticky top-0 z-30 border-b border-line bg-wall/95 backdrop-blur">
        <div className={`mx-auto flex w-full items-center justify-between gap-2 px-3 sm:px-6 min-h-12 py-1.5 ${containerMax}`}>
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <span className="text-base font-semibold tracking-tight text-ink">Mural</span>
            {statusBadge}
          </div>
          {utilityActions && (
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">{utilityActions}</div>
          )}
        </div>
      </header>

      <main className={`w-full mx-auto flex-1 px-3 sm:px-6 pt-3 sm:pt-4 pb-8 sm:pb-10 space-y-3 sm:space-y-4 ${containerMax}`}>
        {inSetup ? (
          <div className="max-w-xl mx-auto space-y-2.5 sm:space-y-3">
            <div className="max-w-md mx-auto">
              <WallDiagram step={step} distance={distance} compact />
            </div>

            <nav aria-label="Setup steps">
              <ol className="grid grid-cols-4 gap-1.5 sm:gap-2">
                {SETUP_STEPS.map((s, i) => {
                  const back = Boolean(onGoBack && canGoBack(s.key, step))
                  const current = i === setupIndex
                  const done = i < setupIndex
                  const label = (
                    <>
                      <span
                        className={`block h-1.5 w-full rounded-full transition-colors ${
                          current ? 'bg-marker' : done ? 'bg-ink' : 'bg-line'
                        } ${back ? 'group-hover:bg-marker' : ''}`}
                      />
                      <span
                        className={`mt-1 block text-xs leading-tight truncate ${
                          current
                            ? 'font-semibold text-ink'
                            : back
                              ? 'font-medium text-muted group-hover:text-marker'
                              : 'text-muted'
                        }`}
                      >
                        {s.name}
                      </span>
                    </>
                  )
                  return (
                    <li key={s.key} aria-current={current ? 'step' : undefined}>
                      {back ? (
                        <button
                          type="button"
                          onClick={() => onGoBack!(s.key)}
                          aria-label={`Back to ${s.name}`}
                          className="group flex flex-col justify-center w-full min-h-10 py-1 text-left cursor-pointer"
                        >
                          {label}
                        </button>
                      ) : (
                        <div className="flex flex-col justify-center w-full min-h-10 py-1">
                          {label}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ol>
            </nav>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line/70 pb-2.5">
            <nav aria-label="Drawing workflow">
              <ol className="flex items-center gap-1.5 sm:gap-2">
                {STUDIO_STEPS.map((s, i) => {
                  const back = Boolean(onGoBack && canGoBack(s.key, step))
                  const current = i === studioIndex
                  const done = i < studioIndex
                  return (
                    <li key={s.key} aria-current={current ? 'step' : undefined} className="flex items-center gap-1.5 sm:gap-2">
                      {i > 0 && (
                        <span aria-hidden="true" className="text-xs text-nail select-none">
                          /
                        </span>
                      )}
                      {back ? (
                        <button
                          type="button"
                          onClick={() => onGoBack!(s.key)}
                          aria-label={`Back to ${s.name}`}
                          className="min-h-9 rounded-control px-2.5 py-1 text-xs sm:text-sm font-medium text-ink bg-well/70 hover:bg-well border border-line hover:border-marker transition-colors"
                        >
                          {s.name}
                        </button>
                      ) : (
                        <span
                          className={`inline-flex items-center min-h-9 rounded-control px-2.5 py-1 text-xs sm:text-sm ${
                            current
                              ? 'bg-marker text-marker-ink font-semibold'
                              : done
                                ? 'text-ink font-medium'
                                : 'text-muted'
                          }`}
                        >
                          {s.name}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ol>
            </nav>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:text-sm text-muted">
              {(distance !== null || surfaceSummary) && (
                <span className="tabular-nums">
                  {distance !== null && <span className="text-ink font-medium">{distance.toLocaleString('en-US')} mm</span>}
                  {distance !== null && surfaceSummary && <span className="mx-1.5 text-nail">/</span>}
                  {surfaceSummary && <span>{surfaceSummary}</span>}
                </span>
              )}
              {onGoBack && (
                <button
                  type="button"
                  onClick={() => onGoBack('surface')}
                  className="min-h-9 px-2 text-xs sm:text-sm font-medium text-marker hover:underline"
                >
                  Wall setup
                </button>
              )}
            </div>
          </div>
        )}

        {children}
      </main>
    </div>
  )
}
