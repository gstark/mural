import { useEffect, useState } from 'react'
import { doneWithPhase, savePen, penTo, raiseBot, lowerBot, botToCorner, botToHome } from '../api'
import type { BackendState, DrawingCorner, PenPosition } from '../types'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { showAlert } from '../components/AlertModal'

interface Props {
  homed?: boolean
  /** Opened from the Pen button, not as a step of the setup sequence. */
  modal?: boolean
  onDone: (state: BackendState) => void
}

export function PenInsertScreen({ homed = true, modal = false, onDone }: Props) {
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)

  // In the setup step the firmware already moved the pusher to insert on phase entry.
  // When opened as a modal from the Pen button, move it to insert now.
  useEffect(() => {
    if (!modal) return
    penTo('insert').catch(() => {})
  }, [modal])

  async function movePusher(position: PenPosition) {
    setBusy(true)
    try {
      await penTo(position)
    } catch (err) {
      await showAlert(`The pusher did not move: ${err instanceof Error ? err.message : String(err)}`)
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

  const disabled = busy || moving

  return (
    <Card
      title="Insert the pen"
      subtitle="Push the pen into the tube until its tip touches the wall, then tighten the thumb screw."
    >
      <div className="space-y-2">
        <p className="text-sm text-muted">Test the pusher.</p>
        <div className="grid grid-cols-3 gap-2">
          <Button variant="secondary" onClick={() => movePusher('up')} disabled={disabled}>
            Up
          </Button>
          <Button variant="secondary" onClick={() => movePusher('insert')} disabled={disabled}>
            Insert
          </Button>
          <Button variant="secondary" onClick={() => movePusher('down')} disabled={disabled}>
            Down
          </Button>
        </div>
      </div>

      {homed && (
        <div className="space-y-2">
          <p className="text-sm text-muted">Move Mural to try the pen on another part of the wall.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={() => moveBot(raiseBot)} disabled={disabled}>
              Raise Mural
            </Button>
            <Button variant="secondary" onClick={() => moveBot(lowerBot)} disabled={disabled}>
              Lower Mural
            </Button>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="secondary" onClick={moveCorner('tl')} disabled={disabled}>
              Top left
            </Button>
            <Button variant="secondary" onClick={moveCorner('tr')} disabled={disabled}>
              Top right
            </Button>
            <Button variant="secondary" onClick={moveCorner('bl')} disabled={disabled}>
              Bottom left
            </Button>
            <Button variant="secondary" onClick={moveCorner('br')} disabled={disabled}>
              Bottom right
            </Button>
          </div>
          <Button variant="secondary" onClick={() => moveBot(botToHome)} disabled={disabled}>
            Home
          </Button>
        </div>
      )}

      <Button onClick={handleDone} disabled={disabled}>
        {busy ? 'Lifting…' : 'Pen is touching the wall'}
      </Button>
    </Card>
  )
}
