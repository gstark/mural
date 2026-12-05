import { useState } from 'react'
import { doneWithPhase, raiseBot, lowerBot } from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { Button } from '../components/Button'

interface Props {
  onDone: (state: BackendState) => void
}

export function PenInsertScreen({ onDone }: Props) {
  const [busy, setBusy] = useState(false)
  const [moving, setMoving] = useState(false)

  async function handleMove(direction: 'raise' | 'lower') {
    setMoving(true)
    try {
      const seconds = await (direction === 'raise' ? raiseBot() : lowerBot())
      await new Promise((resolve) => setTimeout(resolve, seconds * 1000))
    } catch {
      // ignore
    }
    setMoving(false)
  }

  async function handleDone() {
    setBusy(true)
    onDone(await doneWithPhase())
  }

  return (
    <Card
      title="Insert the Pen"
      subtitle="Push the pen into the tube until its tip touches the wall. Then tighten the thumb screw."
    >
      <div className="flex gap-3">
        <Button variant="secondary" onClick={() => handleMove('raise')} disabled={moving}>
          Raise
        </Button>
        <Button variant="secondary" onClick={() => handleMove('lower')} disabled={moving}>
          Lower
        </Button>
      </div>

      <Button onClick={handleDone} disabled={busy}>
        {busy ? 'Lifting…' : 'Pen is touching the wall'}
      </Button>
    </Card>
  )
}
