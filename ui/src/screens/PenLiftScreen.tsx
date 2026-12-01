import { useState } from 'react'
import { penJog, penStop, penTo, setPenDistance, savePen, raiseBot, lowerBot, botToCorner, botToHome } from '../api'
import type { BackendState, DrawingCorner, PenPosition } from '../types'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { showAlert } from '../components/AlertModal'
import { PenClampAnimation } from '../components/PenClampAnimation'

interface Props {
  /** Servo angle of the stop of the pen holder, or -1 / undefined when it is not found yet */
  penStop?: number
  /** 0 or more when the pen was set before on this board */
  savedPenDistance?: number
  /** Mural knows its position. Without it, the tests on the wall are hidden. */
  homed?: boolean
  /** In the Pen modal: no "Is the pen set?" card, and the save keeps the step of the page. */
  modal?: boolean
  onDone: (state: BackendState) => void
}

// Pen setup for the horn-lift pen mechanism (MKS DLC32 variant).
//
// 1. Find the stop: the arm angle where the pen holder has no play on the arm, because the arm holds it
//    on its lowest position. One time for each fit of the servo horn.
// 2. Set the pen: the user takes the pen out, because the page can open with the pen clamped
//    anywhere. The arm goes to the insert position (firmware: load), 3 mm above pen down, and the user
//    pushes the empty holder onto the arm. Then the pen goes in to the wall and the bolt is tightened.
//    Pen down then presses the tip 3 mm into the wall.
//
// The firmware keeps every position above the stop. Only the jog buttons can go lower.
export function PenLiftScreen({ penStop: initialStop, savedPenDistance, homed = true, modal = false, onDone }: Props) {
  const [stop, setStop] = useState(initialStop ?? -1)
  const [angle, setAngle] = useState<number | null>(null)
  const [findingStop, setFindingStop] = useState(false)
  const [settingPen, setSettingPen] = useState(modal)
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)

  const hasStop = stop >= 0
  const canUseSaved = hasStop && savedPenDistance !== undefined && savedPenDistance >= 0
  const showFindStop = !hasStop || findingStop
  const showSetPen = hasStop && !findingStop && (!canUseSaved || settingPen)

  async function guard(action: () => Promise<void>) {
    setBusy(true)
    try {
      await action()
    } catch (err) {
      await showAlert(`The pen holder did not move: ${err instanceof Error ? err.message : String(err)}`)
    }
    setBusy(false)
  }

  const jog = (delta: number) => guard(async () => setAngle(await penJog(delta)))

  const move = (position: PenPosition) => guard(async () => setAngle(await penTo(position)))

  const saveStop = () =>
    guard(async () => {
      const state = await penStop()
      setStop(state.penStop ?? -1)
      setAngle(state.penAngle ?? null)
      setFindingStop(false)
      setSettingPen(true)
    })

  const confirm = () =>
    guard(async () => {
      // The board works out the pen-down angle from the stop. The value only says that the pen is set.
      onDone(await (modal ? savePen() : setPenDistance(stop)))
    })

  // The board refuses a move unless the pen is up, because the pen would draw a line.
  async function moveMural(start: () => Promise<number>) {
    setMoving(true)
    try {
      const seconds = await start()
      await new Promise((r) => setTimeout(r, seconds * 1000))
    } catch (err) {
      await showAlert(`Mural did not move: ${err instanceof Error ? err.message : String(err)}`)
    }
    setMoving(false)
  }

  const corners: { corner: DrawingCorner; label: string }[] = [
    { corner: 'tl', label: 'Top left' },
    { corner: 'tr', label: 'Top right' },
    { corner: 'bl', label: 'Bottom left' },
    { corner: 'br', label: 'Bottom right' },
  ]

  return (
    <div className="space-y-4">
      {canUseSaved && !findingStop && !modal && (
        <Card
          title="Is the pen set?"
          subtitle="Choose this when the pen is in its holder and you set it before. Mural uses the saved positions."
        >
          <Button onClick={confirm} disabled={busy}>
            The pen is set
          </Button>
          {!settingPen && (
            <Button variant="quiet" onClick={() => setSettingPen(true)} disabled={busy}>
              Set the pen again
            </Button>
          )}
        </Card>
      )}

      {showFindStop && (
        <Card
          title="Find the stop of the pen holder"
          subtitle="Do this one time, and again after you take the servo horn off. Take the pen out."
        >
          <p className="text-sm text-muted">
            To put the horn on the servo: press this button, push the holder to the wall with the arm of the horn in its
            slot, and push the horn onto the shaft.
          </p>
          <Button variant="secondary" onClick={() => move('fit')} disabled={busy}>
            Horn fitting position
          </Button>
          <p className="text-sm text-muted">
            Move the pen holder along the pen by hand. It has a little play on the arm of the servo: you feel 2 soft
            stops. If it has no play, raise the arm until it has. Then lower the arm 1° at a time, and feel the play
            after each step. Stop at the first step with no play.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => jog(-5)} disabled={busy}>
              Lower 5°
            </Button>
            <Button variant="secondary" onClick={() => jog(5)} disabled={busy}>
              Raise 5°
            </Button>
            <Button variant="secondary" onClick={() => jog(-1)} disabled={busy}>
              Lower 1°
            </Button>
            <Button variant="secondary" onClick={() => jog(1)} disabled={busy}>
              Raise 1°
            </Button>
          </div>
          <p className="text-sm text-muted">
            {angle === null ? 'The first step can make a larger move.' : `Servo angle: ${angle}°`} Do not go lower when
            the play is gone: the servo then pushes the holder into its stop.
          </p>
          <Button onClick={saveStop} disabled={busy || angle === null}>
            The holder has no play
          </Button>
          {hasStop && (
            <Button variant="quiet" onClick={() => setFindingStop(false)} disabled={busy}>
              Keep the saved stop ({stop}°)
            </Button>
          )}
        </Card>
      )}

      {showSetPen && (
        <Card
          title="Set the pen"
          subtitle="Start with the pen out of the holder. These steps clamp the pen so that pen down presses its tip 3 mm into the wall."
        >
          <PenClampAnimation />
          <Button variant="secondary" onClick={() => move('load')} disabled={busy}>
            Move holder to insert pen
          </Button>

          <p className="text-sm text-muted">
            Try the pen. Pen down presses the tip 3 mm into the wall, so Mural moves a little off the wall. Pen up moves
            the tip about 8 mm off the wall.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => move('down')} disabled={busy}>
              Pen down
            </Button>
            <Button variant="secondary" onClick={() => move('up')} disabled={busy}>
              Pen up
            </Button>
          </div>

          {homed ? (
            <>
              <p className="text-sm text-muted">
                Move Mural to try the pen on another part of the wall. Press Pen up first. Try the corners of the
                drawing: there Mural hangs least flat, and the bottom corners are the hardest.
              </p>
              <div className="grid grid-cols-2 gap-2">
                {corners.map(({ corner, label }) => (
                  <Button
                    key={corner}
                    variant="secondary"
                    onClick={() => moveMural(() => botToCorner(corner))}
                    disabled={moving || busy}
                  >
                    {label}
                  </Button>
                ))}
                <Button variant="secondary" onClick={() => moveMural(raiseBot)} disabled={moving || busy}>
                  Raise Mural
                </Button>
                <Button variant="secondary" onClick={() => moveMural(lowerBot)} disabled={moving || busy}>
                  Lower Mural
                </Button>
              </div>
              <Button variant="secondary" onClick={() => moveMural(botToHome)} disabled={moving || busy}>
                Back to home
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted">
              Mural does not know its position, so it cannot move for the tests on the wall. Home it first with the Home
              button.
            </p>
          )}

          <Button onClick={confirm} disabled={busy}>
            The pen is set
          </Button>
          <Button variant="quiet" onClick={() => setFindingStop(true)} disabled={busy}>
            Find the stop again
          </Button>
        </Card>
      )}
    </div>
  )
}
