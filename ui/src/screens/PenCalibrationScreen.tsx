import { useState, useEffect, useRef } from 'react'
import { setServo, setPenDistance, raiseBot, lowerBot, setDisplayPrompt, clearDisplayPrompt } from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { Slider } from '../components/Slider'
import { showErrorAlert } from '../components/AlertModal'
import { PassPenBanner } from '../components/PassPenBanner'
import { oledSwapPromptLines, type MultiPassJob } from '../multiPass'

interface Props {
  /** Servo angle saved on the board, or -1 / undefined when there is none */
  savedPenDistance?: number
  multiPassJob?: MultiPassJob | null
  onDone: (state: BackendState) => void
}

// UI slider value (0–70) maps to servo angle as: servo = 70 - sliderValue
// When slider = 0 → servo = 70 (full up / retracted)
// When slider = 70 → servo = 0 (pen touching wall)
const STEP = 5

function toServoAngle(sliderVal: number) {
  return Math.max(0, Math.min(70, 70 - sliderVal))
}

export function PenCalibrationScreen({ savedPenDistance, multiPassJob = null, onDone }: Props) {
  const [sliderVal, setSliderVal] = useState(0)
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const throttleRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastCallRef = useRef(0)

  // Park servo at max angle on mount
  useEffect(() => {
    setServo(70)
  }, [])

  function handleSliderChange(val: number) {
    setSliderVal(val)
    // Throttle to ~250ms
    const now = Date.now()
    if (now - lastCallRef.current >= 250) {
      lastCallRef.current = now
      setServo(toServoAngle(val))
    } else {
      if (throttleRef.current) clearTimeout(throttleRef.current)
      throttleRef.current = setTimeout(() => {
        lastCallRef.current = Date.now()
        setServo(toServoAngle(val))
      }, 250)
    }
  }

  async function handleMove(direction: 'raise' | 'lower') {
    setMoving(true)
    try {
      const seconds = await (direction === 'raise' ? raiseBot() : lowerBot())
      await delay(seconds * 1000)
    } catch {
      // ignore
    }
    setMoving(false)
  }

  async function confirm(angle: number) {
    setBusy(true)
    try {
      onDone(await setPenDistance(angle))
    } catch (err) {
      setBusy(false)
      await showErrorAlert(`Failed to set the pen: ${err}`)
    }
  }

  const canUseSaved = savedPenDistance !== undefined && savedPenDistance >= 0
  // With a saved setting the calibration is a fallback, opened on request.
  const showCalibration = !canUseSaved || calibrating

  const isPassSwap = Boolean(multiPassJob && (multiPassJob.completedIndices.length > 0 || multiPassJob.skippedIndices.length > 0))

  const oledPrompt = multiPassJob ? oledSwapPromptLines(multiPassJob, multiPassJob.activePassIndex, { swap: isPassSwap }) : null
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
    <div className="space-y-4">
      {multiPassJob && (
        <PassPenBanner
          job={multiPassJob}
          hint={
            isPassSwap
              ? 'Mural is holding at home. Swap to this pen and check pen depth below if the new pen has a different barrel length.'
              : 'Load this pen in the holder and confirm its touch depth below.'
          }
        />
      )}
      {canUseSaved && (
        <Card
          title="Is the pen set?"
          subtitle="Choose this when the pen is in its holder and you set it before. Mural uses the saved pen position."
        >
          <Button onClick={() => confirm(savedPenDistance)} disabled={busy}>
            {busy ? 'Saving…' : 'The pen is set'}
          </Button>
          {!calibrating && (
            <Button variant="quiet" onClick={() => setCalibrating(true)} disabled={busy}>
              Set the pen again
            </Button>
          )}
        </Card>
      )}

      {showCalibration && (
        <Card
          title="Set the pen"
          subtitle="Put the pen in its holder, close to the wall but not touching it, and tighten the bolt. Then move the slider until the pen touches the wall."
        >
          <Slider id="pen-position" label="Pen position" min={0} max={70} value={sliderVal} onChange={handleSliderChange} />

          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => handleSliderChange(Math.max(0, sliderVal - STEP))} aria-label="Pen out">
              −
            </Button>
            <Button variant="secondary" onClick={() => handleSliderChange(Math.min(70, sliderVal + STEP))} aria-label="Pen in">
              +
            </Button>
          </div>

          <p className="text-sm text-muted">Move Mural to try the pen on another part of the wall.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => handleMove('raise')} disabled={moving}>
              Raise Mural
            </Button>
            <Button variant="secondary" onClick={() => handleMove('lower')} disabled={moving}>
              Lower Mural
            </Button>
          </div>

          <Button
            variant={canUseSaved ? 'secondary' : 'primary'}
            onClick={() => confirm(toServoAngle(sliderVal))}
            disabled={busy}
          >
            {busy ? 'Saving…' : 'The pen touches the wall'}
          </Button>
        </Card>
      )}
    </div>
  )
}

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms))
}
