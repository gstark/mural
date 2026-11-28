import { useState, useEffect } from 'react'
import { run, doneWithPhase } from '../api'
import type { BackendState } from '../types'
import { Card } from '../components/Card'
import { showErrorAlert } from '../components/AlertModal'
import { Button } from '../components/Button'
import { Slider } from '../components/Slider'
import { DrawingSimulation } from '../components/DrawingSimulation'
import { formatDuration, useDrawingWork } from '../hooks/useDrawingTime'
import { drawingSeconds } from '../simulation/timeline'

interface Props {
  state: BackendState
  /** The commands that this page sent to Mural. null after a reload: the board keeps them only on its SD card. */
  commands: string[] | null
  onBegin: (drawingId: number | null, speed: number) => void
  onReset: (state: BackendState) => void
}

export function BeginDrawingScreen({ state, commands, onBegin, onReset }: Props) {
  const [busy, setBusy] = useState(false)
  const [simulating, setSimulating] = useState(false)
  const topDistance = state.topDistance !== undefined && state.topDistance > 0 ? state.topDistance : null
  const [speed, setSpeed] = useState<number>(() =>
    parseInt(localStorage.getItem('muralSpeed') ?? '650', 10)
  )

  useEffect(() => {
    localStorage.setItem('muralSpeed', String(speed))
  }, [speed])

  // null after a reload: the page then has no commands to measure.
  const drawingWork = useDrawingWork(commands, state)

  async function handleBegin() {
    setBusy(true)
    let drawingId: number | null = null
    try {
      const answer = await run(speed)
      if (typeof answer?.id === 'number') drawingId = answer.id
    } catch (e) {
      setBusy(false)
      // showErrorAlert never resolves, so do not await it.
      void showErrorAlert(e instanceof Error ? e.message : 'Failed to start the drawing')
      return
    }
    onBegin(drawingId, speed)
  }

  async function handleReset() {
    setBusy(true)
    await doneWithPhase()
    location.reload()
  }

  return (
    <Card title="Ready to draw" subtitle="The drawing is on Mural and checked. Stay near the wall for the first lines.">
      <Slider label="Speed (steps/s)" min={300} max={2000} step={50} value={speed} onChange={setSpeed} />
      {commands && topDistance && (
        <p className="text-sm text-muted" role="status">
          Drawing time:{' '}
          {drawingWork ? (
            <span className="text-ink font-medium">about {formatDuration(drawingSeconds(drawingWork, speed))}</span>
          ) : (
            'calculating…'
          )}
        </p>
      )}
      {speed !== 650 && (
        <p className="text-sm text-warn">Speed control is experimental. 650 gives the best results.</p>
      )}
      <Button onClick={handleBegin} disabled={busy}>
        {busy ? 'Starting…' : 'Start drawing'}
      </Button>
      {commands && topDistance && (
        <Button variant="secondary" onClick={() => setSimulating(true)} disabled={busy}>
          Preview drawing path
        </Button>
      )}
      {simulating && commands && topDistance && (
        <DrawingSimulation
          commands={commands}
          topDistance={topDistance}
          pulleyDiameter={state.pulleyDiameter}
          penMode={state.penMode}
          penDownAngle={state.savedPenDistance}
          speed={speed}
          penWidthMm={parseFloat(localStorage.getItem('muralPenWidthMm') ?? '1.5') || 1.5}
          onClose={() => setSimulating(false)}
        />
      )}
      <Button variant="quiet" onClick={handleReset} disabled={busy}>
        Start over
      </Button>
    </Card>
  )
}
