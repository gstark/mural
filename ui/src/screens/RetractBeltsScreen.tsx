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
} from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { Toggle } from '../components/Toggle'
import { Button } from '../components/Button'

interface Props {
  onDone: (state: BackendState) => void
}

interface MotorRowProps {
  label: string
  running: boolean
  onRun: (on: boolean) => void
  onPulseIn: () => void
  onPulseOut: () => void
}

function MotorRow({ label, running, onRun, onPulseIn, onPulseOut }: MotorRowProps) {
  return (
    <div className="flex items-center gap-4">
      <div className="flex-1">
        <Toggle label={label} checked={running} onChange={onRun} />
      </div>
      <Button variant="secondary" fullWidth={false} onClick={onPulseIn} disabled={running} className="!py-2 !px-3">
        In 5 mm
      </Button>
      <Button variant="secondary" fullWidth={false} onClick={onPulseOut} disabled={running} className="!py-2 !px-3">
        Out 5 mm
      </Button>
    </div>
  )
}

export function RetractBeltsScreen({ onDone }: Props) {
  const [leftOn, setLeftOn] = useState(false)
  const [rightOn, setRightOn] = useState(false)
  const [busy, setBusy] = useState(false)

  function handleLeft(on: boolean) {
    setLeftOn(on)
    on ? leftRetractDown() : leftStop()
  }

  function handleRight(on: boolean) {
    setRightOn(on)
    on ? rightRetractDown() : rightStop()
  }

  async function handleDone() {
    setBusy(true)
    await leftStop()
    await rightStop()
    const state = await doneWithPhase()
    onDone(state)
  }

  return (
    <Card
      title="Retract Belts"
      subtitle="Place the belt loops on the homing screws. Run each motor until its loop is close to the screw, then use In 5 mm until the motor stalls. Out 5 mm backs off if a loop went too far. Don't let the motors stall for too long."
    >
      <div className="space-y-4">
        <MotorRow label="Left motor" running={leftOn} onRun={handleLeft} onPulseIn={leftRetractPulse} onPulseOut={leftExtendPulse} />
        <MotorRow label="Right motor" running={rightOn} onRun={handleRight} onPulseIn={rightRetractPulse} onPulseOut={rightExtendPulse} />
      </div>
      <Button onClick={handleDone} disabled={busy}>
        {busy ? 'Working…' : 'Belts are retracted'}
      </Button>
    </Card>
  )
}
