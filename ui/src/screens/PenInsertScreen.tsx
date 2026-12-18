import { useEffect, useState } from 'react'
import {
  doneWithPhase,
  savePen,
  penTo,
  raiseBot,
  lowerBot,
  botToCorner,
  botToHome,
  setDisplayPrompt,
  clearDisplayPrompt,
} from '../api'
import type { BackendState, DrawingCorner, PenPosition } from '../types'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { showAlert } from '../components/AlertModal'
import { PusherPenDiagram, type PusherDiagramStage } from '../components/PusherPenDiagram'
import { PassPenBanner } from '../components/PassPenBanner'
import { oledSwapPromptLines, type MultiPassJob } from '../multiPass'

interface Props {
  homed?: boolean
  /** Opened from the Pen button, not as a step of the setup sequence. */
  modal?: boolean
  /** Active multi-pass job so the user sees which pen color/tip to load for this pass. */
  multiPassJob?: MultiPassJob | null
  onDone: (state: BackendState) => void
}

type Mode = 'manual' | 'wizard'
type WizardStep = 0 | 1 | 2 | 3

const WIZARD_LABELS = ['Loading pos', 'Insert pen', 'Tighten', 'Test'] as const

export function PenInsertScreen({ homed = true, modal = false, multiPassJob = null, onDone }: Props) {
  // Setup flow starts on the guided wizard (firmware already moved the pusher to insert on phase entry).
  // The Pen dialog starts on Manual so opening it never moves the pusher unexpectedly.
  const [mode, setMode] = useState<Mode>(modal ? 'manual' : 'wizard')
  const [step, setStep] = useState<WizardStep>(0)
  const [position, setPosition] = useState<PenPosition | null>(modal ? null : 'insert')
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)

  async function movePusher(next: PenPosition): Promise<boolean> {
    setBusy(true)
    try {
      await penTo(next)
      setPosition(next)
      return true
    } catch (err) {
      await showAlert(`The pusher did not move: ${err instanceof Error ? err.message : String(err)}`)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function moveBot(action: () => Promise<number>) {
    setMoving(true)
    try {
      const seconds = await action()
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    } catch (err) {
      await showAlert(`Mural did not move: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setMoving(false)
    }
  }

  const moveCorner = (corner: DrawingCorner) => () => moveBot(() => botToCorner(corner))

  async function handleDone() {
    setBusy(true)
    try {
      onDone(await (modal ? savePen() : doneWithPhase()))
    } catch (err) {
      await showAlert(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  async function handleStep0Next() {
    if (position !== 'insert') {
      const ok = await movePusher('insert')
      if (!ok) return
    }
    setStep(1)
  }

  async function handleStep2Next() {
    const ok = await movePusher('up')
    if (!ok) return
    setStep(3)
  }

  const disabled = busy || moving
  const wallMoveBlocked = disabled || position === 'down'

  let diagramStage: PusherDiagramStage = position ?? 'prepare'
  if (position === 'insert' && step === 0) diagramStage = 'prepare'
  if (position === 'insert' && step === 2) diagramStage = 'tighten'

  function positionButtonClass(target: PenPosition) {
    return position === target ? 'ring-2 ring-marker bg-marker/15 text-ink' : ''
  }

  const isPassSwap = !modal && Boolean(multiPassJob && (multiPassJob.completedIndices.length > 0 || multiPassJob.skippedIndices.length > 0))

  const oledPrompt = !modal && multiPassJob ? oledSwapPromptLines(multiPassJob, multiPassJob.activePassIndex, { swap: isPassSwap }) : null
  const oledLine1 = oledPrompt?.[0] ?? null
  const oledLine2 = oledPrompt?.[1] ?? ''
  useEffect(() => {
    if (!oledLine1) return
    void setDisplayPrompt(oledLine1, oledLine2, true)
    return () => {
      void clearDisplayPrompt()
    }
  }, [oledLine1, oledLine2])

  return (
    <Card
      title={
        modal
          ? undefined
          : isPassSwap
            ? `Swap pen (Pass ${multiPassJob!.activePassIndex + 1} of ${multiPassJob!.layers.length})`
            : multiPassJob
              ? `Load pen (Pass ${multiPassJob.activePassIndex + 1} of ${multiPassJob.layers.length})`
              : 'Pen setup'
      }
      subtitle={
        modal
          ? undefined
          : isPassSwap
            ? 'Mural is holding at home with the pusher at loading depth. Swap pens without re-homing.'
            : 'Follow the loading wizard for the right pen depth, or use manual controls.'
      }
    >
      {!modal && multiPassJob && (
        <PassPenBanner
          job={multiPassJob}
          hint={
            isPassSwap
              ? 'Loosen the thumbscrew, remove the previous pen, seat this pen tip lightly against the surface, tighten, then finish below.'
              : 'Seat this pen tip lightly against the surface at loading depth before tightening the thumbscrew.'
          }
        />
      )}
      <div
        role="tablist"
        aria-label="Pen control mode"
        className="grid grid-cols-2 gap-1 rounded-control bg-well p-1 border border-line/70"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'manual'}
          onClick={() => setMode('manual')}
          className={`rounded-[8px] py-2 text-sm font-medium transition-colors ${
            mode === 'manual' ? 'bg-plaster text-ink shadow-sm' : 'text-muted hover:text-ink'
          }`}
        >
          Manual
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'wizard'}
          onClick={() => setMode('wizard')}
          className={`rounded-[8px] py-2 text-sm font-medium transition-colors ${
            mode === 'wizard' ? 'bg-plaster text-ink shadow-sm' : 'text-muted hover:text-ink'
          }`}
        >
          Load wizard
        </button>
      </div>

      {mode === 'manual' ? (
        <div role="tabpanel" aria-label="Manual controls" className="space-y-5">
          <div className="space-y-2">
            <p className="text-sm text-muted">Pusher position</p>
            <div className="grid grid-cols-3 gap-2">
              <Button
                variant="secondary"
                className={`flex flex-col items-center justify-center py-2.5 leading-tight ${positionButtonClass('up')}`}
                onClick={() => void movePusher('up')}
                disabled={disabled}
              >
                <span>Up</span>
                <span className="text-xs font-normal text-muted">Clear</span>
              </Button>
              <Button
                variant="secondary"
                className={`flex flex-col items-center justify-center py-2.5 leading-tight ${positionButtonClass('insert')}`}
                onClick={() => void movePusher('insert')}
                disabled={disabled}
              >
                <span>Loading</span>
                <span className="text-xs font-normal text-muted">8 mm</span>
              </Button>
              <Button
                variant="secondary"
                className={`flex flex-col items-center justify-center py-2.5 leading-tight ${positionButtonClass('down')}`}
                onClick={() => void movePusher('down')}
                disabled={disabled}
              >
                <span>Down</span>
                <span className="text-xs font-normal text-muted">Draw</span>
              </Button>
            </div>
          </div>

          {homed && (
            <div className="space-y-2">
              <p className="text-sm text-muted">Move Mural to test the pen on another part of the wall.</p>
              {position === 'down' && (
                <p className="text-xs text-warn">Lift the pen to Up or Loading before moving Mural.</p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => void moveBot(raiseBot)} disabled={wallMoveBlocked}>
                  Raise Mural
                </Button>
                <Button variant="secondary" onClick={() => void moveBot(lowerBot)} disabled={wallMoveBlocked}>
                  Lower Mural
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={moveCorner('tl')} disabled={wallMoveBlocked}>
                  Top left
                </Button>
                <Button variant="secondary" onClick={moveCorner('tr')} disabled={wallMoveBlocked}>
                  Top right
                </Button>
                <Button variant="secondary" onClick={moveCorner('bl')} disabled={wallMoveBlocked}>
                  Bottom left
                </Button>
                <Button variant="secondary" onClick={moveCorner('br')} disabled={wallMoveBlocked}>
                  Bottom right
                </Button>
              </div>
              <Button variant="secondary" onClick={() => void moveBot(botToHome)} disabled={wallMoveBlocked}>
                Return home
              </Button>
            </div>
          )}

          <Button variant={modal ? 'secondary' : 'primary'} onClick={handleDone} disabled={disabled}>
            {busy ? 'Lifting…' : modal ? 'Lift pen & close' : 'Lift pen & continue'}
          </Button>
        </div>
      ) : (
        <div role="tabpanel" aria-label="Load pen wizard" className="space-y-4">
          {/* Step progress indicator */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted">
              <span className="font-medium text-ink">
                Step {step + 1} of {WIZARD_LABELS.length}: {WIZARD_LABELS[step]}
              </span>
              <span>{Math.round(((step + 1) / WIZARD_LABELS.length) * 100)}%</span>
            </div>
            <div className="grid grid-cols-4 gap-1.5" role="group" aria-label="Wizard steps">
              {WIZARD_LABELS.map((label, i) => {
                const idx = i as WizardStep
                const active = idx === step
                const done = idx < step
                return (
                  <button
                    key={label}
                    type="button"
                    disabled={disabled || !done}
                    onClick={() => setStep(idx)}
                    aria-label={`Step ${i + 1}: ${label}`}
                    aria-current={active ? 'step' : undefined}
                    className="py-2"
                  >
                    <span
                      className={`block h-1.5 rounded-full transition-colors ${
                        active ? 'bg-marker' : done ? 'bg-marker/45' : 'bg-line'
                      }`}
                    />
                  </button>
                )
              })}
            </div>
          </div>

          <PusherPenDiagram stage={diagramStage} />

          {step === 0 && (
            <div className="space-y-3">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-ink">1. Move to loading position</h2>
                <p className="text-sm leading-relaxed text-muted">
                  Loosen the thumb screw and remove any pen from the tube. Move the pusher to the loading position so
                  the two toes hold Mural 8 mm off the wall.
                </p>
              </div>
              {position === 'insert' ? (
                <div className="flex items-center justify-between gap-2 rounded-control bg-ok/10 border border-ok/30 px-3 py-2 text-xs text-ok font-medium">
                  <span>Pusher is at loading position (8 mm)</span>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void movePusher('insert')}
                    className="underline hover:opacity-80 disabled:opacity-40"
                  >
                    Move again
                  </button>
                </div>
              ) : (
                <Button variant="secondary" onClick={() => void movePusher('insert')} disabled={disabled}>
                  {busy ? 'Moving…' : 'Move pusher to loading (8 mm)'}
                </Button>
              )}
              <Button onClick={handleStep0Next} disabled={disabled}>
                {busy ? 'Moving…' : position === 'insert' ? 'Next: Insert pen' : 'Move to loading & next'}
              </Button>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-3">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-ink">2. Slide the pen to the wall</h2>
                <p className="text-sm leading-relaxed text-muted">
                  Slide the pen into the tube from the back until its tip gently touches the wall. Don&apos;t push hard
                  enough to lift Mural off the toes.
                </p>
                <p className="text-xs text-muted">
                  Because the toes hold the plate 8 mm off the wall, the pen tip depth is set automatically.
                </p>
              </div>
              {position !== 'insert' && (
                <Button variant="secondary" onClick={() => void movePusher('insert')} disabled={disabled}>
                  {busy ? 'Moving…' : 'Move pusher back to loading (8 mm)'}
                </Button>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => setStep(0)} disabled={disabled}>
                  Back
                </Button>
                <Button onClick={() => setStep(2)} disabled={disabled || position !== 'insert'}>
                  Next: Tighten screw
                </Button>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-3">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-ink">3. Tighten the thumb screw</h2>
                <p className="text-sm leading-relaxed text-muted">
                  Keep the pen tip resting lightly against the wall and tighten the thumb screw until the pen cannot
                  slide in the tube.
                </p>
              </div>
              {position !== 'insert' && (
                <Button variant="secondary" onClick={() => void movePusher('insert')} disabled={disabled}>
                  {busy ? 'Moving…' : 'Move pusher back to loading (8 mm)'}
                </Button>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => setStep(1)} disabled={disabled}>
                  Back
                </Button>
                <Button onClick={handleStep2Next} disabled={disabled || position !== 'insert'}>
                  {busy ? 'Lifting…' : 'Lift pen & test'}
                </Button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-3">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-ink">4. Check lift &amp; draw</h2>
                <p className="text-sm leading-relaxed text-muted">
                  {position === 'down'
                    ? 'The toes are retracted and the pen tip should rest cleanly against the wall. Tap Up to lift it clear.'
                    : 'Check that the pen tip clears the wall by a few millimeters. Tap Down to test wall contact, then Up.'}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="secondary"
                  className={positionButtonClass('up')}
                  onClick={() => void movePusher('up')}
                  disabled={disabled}
                >
                  Up (Clear)
                </Button>
                <Button
                  variant="secondary"
                  className={positionButtonClass('down')}
                  onClick={() => void movePusher('down')}
                  disabled={disabled}
                >
                  Down (Draw)
                </Button>
              </div>
              {homed && (
                <p className="text-xs text-muted">
                  Want to test corners or move Mural on the wall?{' '}
                  <button
                    type="button"
                    onClick={() => setMode('manual')}
                    className="text-marker font-medium hover:underline"
                  >
                    Switch to Manual
                  </button>
                  .
                </p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => setStep(2)} disabled={disabled}>
                  Back
                </Button>
                <Button onClick={handleDone} disabled={disabled}>
                  {busy ? 'Lifting…' : modal ? 'Lift & close' : 'Ready to draw'}
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  )
}
