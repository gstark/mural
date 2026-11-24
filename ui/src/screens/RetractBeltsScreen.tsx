import { useState } from 'react'
import {
  leftRetractDown,
  leftStop,
  leftRetractPulse,
  leftExtendPulse,
  rightRetractDown,
  rightStop,
  rightRetractPulse,
  rightExtendPulse,
  doneWithPhase,
  resumeAtHome,
} from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { showErrorAlert } from '../components/AlertModal'
import { Button } from '../components/Button'
import { ChoiceOption } from '../components/ChoiceOption'
import { SpeedSelector, DEFAULT_JOG_SPEED } from '../components/SpeedSelector'

interface Props {
  /** Distance between the nails that was just set [mm] */
  distance: number | null
  onDone: (state: BackendState) => void
}

interface MotorColumnProps {
  label: string
  running: boolean
  onRun: (on: boolean) => void
  onPulseIn: () => void
  onPulseOut: () => void
}

// One column per motor. The switch fills the column, so it is easy to hit in a hurry.
function MotorColumn({ label, running, onRun, onPulseIn, onPulseOut }: MotorColumnProps) {
  return (
    <div className="space-y-2">
      <span className="block text-center font-semibold text-ink">{label}</span>
      <button
        role="switch"
        aria-checked={running}
        aria-label={label}
        onClick={() => onRun(!running)}
        className={`relative block w-full h-16 rounded-full transition-colors ${running ? 'bg-marker' : 'bg-line'}`}
      >
        <span
          className={`absolute top-2 h-12 w-12 rounded-full bg-plaster shadow transition-all ${
            running ? 'left-[calc(100%-3.5rem)]' : 'left-2'
          }`}
        />
      </button>
      <Button variant="secondary" onClick={onPulseIn} disabled={running}>
        In 5 mm
      </Button>
      <Button variant="secondary" onClick={onPulseOut} disabled={running}>
        Out 5 mm
      </Button>
    </div>
  )
}

export function RetractBeltsScreen({ distance, onDone }: Props) {
  const [leftOn, setLeftOn] = useState(false)
  const [rightOn, setRightOn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [choice, setChoice] = useState<'home' | 'retract' | null>(null)
  const [speed, setSpeed] = useState(DEFAULT_JOG_SPEED)

  function handleLeft(on: boolean) {
    setLeftOn(on)
    on ? leftRetractDown(speed) : leftStop()
  }

  function handleRight(on: boolean) {
    setRightOn(on)
    on ? rightRetractDown(speed) : rightStop()
  }

  // A running motor switches to the new speed at once.
  function handleSpeed(steps: number) {
    setSpeed(steps)
    if (leftOn) leftRetractDown(steps)
    if (rightOn) rightRetractDown(steps)
  }

  async function finish(action: () => Promise<BackendState>) {
    setBusy(true)
    try {
      await leftStop()
      await rightStop()
      onDone(await action())
    } catch (err) {
      setBusy(false)
      await showErrorAlert(`${err}`)
    }
  }

  return (
    <div className="space-y-4">
      <Card title="Where is Mural?" subtitle="Mural needs to know its position before it draws.">
        <div role="radiogroup" aria-label="Where is Mural?" className="space-y-2">
          <ChoiceOption checked={choice === 'home'} onSelect={() => setChoice('home')}>
            <span>
              <span className="block font-semibold text-ink">At its home position</span>
              <span className="block text-sm text-muted">
                Hanging where the last drawing ended{distance !== null ? `, on the ${distance} mm wall` : ''}
              </span>
            </span>
          </ChoiceOption>
          <ChoiceOption checked={choice === 'retract'} onSelect={() => setChoice('retract')}>
            <span>
              <span className="block font-semibold text-ink">Somewhere else</span>
              <span className="block text-sm text-muted">Retract the belts and home Mural</span>
            </span>
          </ChoiceOption>
        </div>

        {choice === 'home' && (
          <Button onClick={() => finish(resumeAtHome)} disabled={busy}>
            {busy ? 'Working…' : 'Continue from home'}
          </Button>
        )}
      </Card>

      {choice === 'retract' && (
        <Card
          title="Retract the belts"
          subtitle="Place the belt loops on the homing screws. Run each motor until its loop is close to the screw, then use In 5 mm until the motor stalls. Out 5 mm backs off if a loop went too far. Do not let a motor stall for long."
        >
          <SpeedSelector value={speed} onChange={handleSpeed} />
          <div className="grid grid-cols-2 gap-4">
            <MotorColumn label="Left motor" running={leftOn} onRun={handleLeft} onPulseIn={leftRetractPulse} onPulseOut={leftExtendPulse} />
            <MotorColumn label="Right motor" running={rightOn} onRun={handleRight} onPulseIn={rightRetractPulse} onPulseOut={rightExtendPulse} />
          </div>
          <Button onClick={() => finish(doneWithPhase)} disabled={busy}>
            {busy ? 'Working…' : 'Belts are retracted'}
          </Button>
        </Card>
      )}
    </div>
  )
}
