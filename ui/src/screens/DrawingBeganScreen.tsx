import { useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { ProgressBar } from '../components/ProgressBar'
import { showErrorAlert } from '../components/AlertModal'
import { pauseDrawing, resumeDrawing, stopDrawing } from '../api'
import { checkEnded, useDrawingStatus, type DrawingView, type ViewEnd } from '../drawingStatus'

interface Props {
  /** Mural is at home after the drawing: go on to the next drawing. Resolves when that is done or failed. */
  onContinue: () => Promise<void>
}

// Shows what the board reports while it draws, with pause, resume and stop.
export function DrawingBeganScreen({ onContinue }: Props) {
  const view = useDrawingStatus()
  const { status, end } = view
  // The request that waits for its answer. The status from the board then shows the result.
  const [sending, setSending] = useState(false)
  // One continue at a time: a second answer would clear the drawing that the first one opened.
  const [continuing, setContinuing] = useState(false)

  async function handleContinue() {
    setContinuing(true)
    try {
      await onContinue()
    } finally {
      setContinuing(false)
    }
  }

  async function send(request: () => Promise<void>) {
    setSending(true)
    try {
      await request()
    } catch (e) {
      // 409: no drawing runs. It ended, and this page missed the 'done' event.
      if (e instanceof Error && e.message === 'No drawing runs') void checkEnded()
      // showErrorAlert never resolves, so do not await it.
      else void showErrorAlert(e instanceof Error ? e.message : 'Mural did not answer')
    } finally {
      setSending(false)
    }
  }

  function handleStop() {
    if (!window.confirm('Stop the drawing? Mural lifts the pen and goes home. You cannot continue this drawing.')) return
    void send(stopDrawing)
  }

  if (end) {
    return (
      <Card title={endTitle(end)}>
        <p className="text-muted leading-relaxed max-w-[60ch]">
          {'restarted' in end ? (
            'Mural restarted during the drawing and lost its position. Home it again before the next drawing.'
          ) : (
            <>
              {end.error && <>Mural could not make a move ({end.error}). </>}
              {end.atHome
                ? 'Mural is at its home position and keeps it. The next drawing needs no new homing.'
                : 'Mural did not get back to its home position. It still knows where it is, but check the pen and the belts before the next drawing.'}
            </>
          )}
        </p>
        <Button onClick={() => void handleContinue()} disabled={continuing}>
          {'restarted' in end ? 'Home Mural again' : 'Choose the next drawing'}
        </Button>
      </Card>
    )
  }

  const returningHome = status?.returningHome === true
  const paused = status?.paused === true

  return (
    <Card title={returningHome ? 'Mural goes home' : paused ? 'The drawing is paused' : 'Mural is drawing'}>
      {status ? (
        <>
          <div className="flex items-baseline justify-between gap-4">
            <p className="text-[2.5rem] font-semibold leading-none tabular-nums text-ink">{status.progress}%</p>
            <p className="flex items-center gap-2 text-sm font-medium text-ink" role="status">
              <span
                className={`h-3 w-3 rounded-full border-2 border-marker ${status.penDown ? 'bg-marker' : 'bg-transparent'}`}
              />
              {status.penDown ? 'Pen down: drawing' : paused ? 'Pen up: paused' : 'Pen up: moving'}
            </p>
          </div>
          <ProgressBar value={status.progress} />
          <DrawingMap view={view} />
          {!returningHome && (
            <div className="flex gap-3">
              {paused ? (
                <Button onClick={() => void send(resumeDrawing)} disabled={sending}>
                  Resume
                </Button>
              ) : (
                <Button variant="secondary" onClick={() => void send(pauseDrawing)} disabled={sending}>
                  Pause
                </Button>
              )}
              <Button variant="danger" onClick={handleStop} disabled={sending}>
                Stop
              </Button>
            </div>
          )}
          {paused && (
            <p className="text-sm text-muted leading-relaxed max-w-[60ch]">
              The pen is up and the motors hold the position. Do not move Mural.
            </p>
          )}
        </>
      ) : (
        <p className="text-muted leading-relaxed" role="status">
          Waiting for the first status from Mural…
        </p>
      )}
      <p className="text-sm text-muted leading-relaxed max-w-[60ch]">
        The lines appear from the moment this page started to listen.
      </p>
    </Card>
  )
}

function endTitle(end: ViewEnd): string {
  if ('restarted' in end) return 'Mural restarted'
  if (!end.stopped) return 'The drawing is finished'
  return end.error ? 'The drawing stopped' : 'You stopped the drawing'
}

// The drawing area from above the wall: the lines so far, and the pen.
function DrawingMap({ view }: { view: DrawingView }) {
  const status = view.status!
  if (!(status.width > 0)) return null
  // The home position can be below a short drawing, so the pen must stay inside the picture.
  const height = Math.max(status.height, status.y, ...view.strokes.map(lowest))
  const pad = status.width * 0.03
  return (
    <svg
      viewBox={`${-pad} ${-pad} ${status.width + 2 * pad} ${height + 2 * pad}`}
      className="w-full rounded-control border border-line bg-wall"
      role="img"
      aria-label={`Pen at ${Math.round(status.x)} mm from the left and ${Math.round(status.y)} mm from the top`}
    >
      <rect
        width={status.width}
        height={status.height}
        className="fill-plaster stroke-line"
        strokeDasharray="6 4"
        vectorEffect="non-scaling-stroke"
      />
      {view.strokes.map((points, i) => (
        <polyline
          key={i}
          points={points.join(' ')}
          className="fill-none stroke-ink"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <circle
        cx={status.x}
        cy={status.y}
        r={pad * 0.6}
        className={`stroke-marker ${status.penDown ? 'fill-marker' : 'fill-plaster'}`}
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function lowest(points: number[]): number {
  let y = 0
  for (let i = 1; i < points.length; i += 2) y = Math.max(y, points[i])
  return y
}
