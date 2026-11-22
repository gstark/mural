import { useState, useEffect } from 'react'
import { run, doneWithPhase } from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { Slider } from '../components/Slider'

interface Props {
  onBegin: () => void
  onReset: (state: BackendState) => void
}

export function BeginDrawingScreen({ onBegin, onReset }: Props) {
  const [busy, setBusy] = useState(false)
  const [speed, setSpeed] = useState<number>(() =>
    parseInt(localStorage.getItem('muralSpeed') ?? '650', 10)
  )

  useEffect(() => {
    localStorage.setItem('muralSpeed', String(speed))
  }, [speed])

  async function handleBegin() {
    setBusy(true)
    await run(speed)
    onBegin()
  }

  async function handleReset() {
    setBusy(true)
    await doneWithPhase()
    location.reload()
  }

  return (
    <Card title="Ready to draw" subtitle="The drawing is on Mural and checked. Stay near the wall for the first lines.">
      <Slider label="Speed (steps/s)" min={300} max={2000} step={50} value={speed} onChange={setSpeed} />
      {speed !== 650 && (
        <p className="text-sm text-warn">Speed control is experimental. 650 gives the best results.</p>
      )}
      <Button onClick={handleBegin} disabled={busy}>
        {busy ? 'Starting…' : 'Start drawing'}
      </Button>
      <Button variant="quiet" onClick={handleReset} disabled={busy}>
        Start over
      </Button>
    </Card>
  )
}
