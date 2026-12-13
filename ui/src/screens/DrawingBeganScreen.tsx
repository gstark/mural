import { useEffect, useMemo, useRef, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { ProgressBar } from '../components/ProgressBar'
import { showErrorAlert } from '../components/AlertModal'
import { ApiError, pauseDrawing, resumeDrawing, stopDrawing } from '../api'
import { useConnectionResync } from '../connection'
import { checkEnded, useDrawingStatus, type DrawingView, type ViewEnd } from '../drawingStatus'
import { formatDuration } from '../hooks/useDrawingTime'
import {
  buildTimeline,
  doneSvgPath,
  plannedSvgPath,
  remainingSeconds,
  type Timeline,
} from '../simulation/timeline'
import type { BackendState } from '../types'

interface Props {
  /** Board-issued ID of the drawing to follow, or null until the first /getState or status. */
  drawingId: number | null
  /** Board state (geometry, pen mode) used to build the timeline on the uploading page. */
  state: BackendState | null
  /** Commands uploaded from this page. null on other devices or after a reload. */
  commands: string[] | null
  /** Speed [steps/s] selected when starting the drawing from this page. */
  speed: number
  /** Mural is at home after the drawing: go on to the next drawing. Resolves when that is done or failed. */
  onContinue: (drawingId: number | null) => Promise<void>
}

// Shows what the board reports while it draws, with pause, resume and stop.
export function DrawingBeganScreen({ drawingId, state, commands, speed, onContinue }: Props) {
  const view = useDrawingStatus(drawingId)
  const { status, end } = view
  const resync = useConnectionResync()
  const initialResync = useRef(resync)
  // The request that waits for its answer. The status from the board then shows the result.
  const [sending, setSending] = useState(false)
  // One continue at a time: a second answer would clear the drawing that the first one opened.
  const [continuing, setContinuing] = useState(false)
  const [timeline, setTimeline] = useState<Timeline | null>(null)

  const topDistance = state?.topDistance !== undefined && state.topDistance > 0 ? state.topDistance : null
  const pulleyDiameter = state?.pulleyDiameter
  const pusherPen = state?.pusherPen
  const savedPenDistance = state?.savedPenDistance

  useEffect(() => {
    setTimeline(null)
    if (!commands || !topDistance) return
    const controller = new AbortController()
    buildTimeline(
      { commands, topDistance, pulleyDiameter, speed, pusherPen, penDownAngle: savedPenDistance },
      () => {},
      controller.signal,
    )
      .then((tl) => {
        if (!controller.signal.aborted) setTimeline(tl)
      })
      .catch(() => {
        // Aborted on unmount or change; fall back to live strokes.
      })
    return () => controller.abort()
  }, [commands, topDistance, pulleyDiameter, speed, pusherPen, savedPenDistance])

  const planned = useMemo(() => (timeline ? plannedSvgPath(timeline) : null), [timeline])

  useEffect(() => {
    if (resync !== initialResync.current) void checkEnded()
  }, [resync])

  async function handleContinue() {
    setContinuing(true)
    try {
      await onContinue(view.drawingId)
    } finally {
      setContinuing(false)
    }
  }

  async function send(request: () => Promise<void>) {
    setSending(true)
    try {
      await request()
    } catch (e) {
      // 409: no drawing runs, or another drawing runs. This drawing ended, and this page missed it.
      if (e instanceof ApiError && e.status === 409) void checkEnded()
      // showErrorAlert never resolves, so do not await it.
      else void showErrorAlert(e instanceof Error ? e.message : 'Mural did not answer')
    } finally {
      setSending(false)
    }
  }

  function handleStop() {
    if (!status) return
    const id = status.id
    if (!window.confirm('Stop the drawing? Mural lifts the pen and goes home. You cannot continue this drawing.')) return
    void send(() => stopDrawing(id))
  }

  if (end) {
    return (
      <Card title={endTitle(end)}>
        <p className="text-muted leading-relaxed max-w-[60ch]">
          {'restarted' in end ? (
            'Mural restarted during the drawing and lost its position. Home it again before the next drawing.'
          ) : 'ended' in end ? (
            'Another drawing started after this one, so this page cannot show how it ended.'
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
          {'restarted' in end ? 'Home Mural again' : 'ended' in end ? 'Continue' : 'Choose the next drawing'}
        </Button>
      </Card>
    )
  }

  const returningHome = status?.returningHome === true
  const paused = status?.paused === true
  const hasPlannedProgress = Boolean(timeline && planned && status && status.commandIndex !== undefined)
  const remainingSec =
    hasPlannedProgress && timeline && status && status.commandIndex !== undefined
      ? remainingSeconds(timeline, status.commandIndex, status)
      : null

  return (
    <Card title={returningHome ? 'Mural goes home' : paused ? 'The drawing is paused' : 'Mural is drawing'}>
      {status ? (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1.3fr)_minmax(18rem,1fr)] lg:gap-8 lg:items-start">
          <div className="min-w-0 order-2 lg:order-1">
            <DrawingMap view={view} timeline={timeline} planned={planned} />
          </div>
          <div className="min-w-0 space-y-5 order-1 lg:order-2 lg:border-l lg:border-line lg:pl-7">
            <div className="flex items-baseline justify-between gap-4">
              <div>
                <p className="text-[2.5rem] font-semibold leading-none tabular-nums text-ink">{status.progress}%</p>
                {remainingSec !== null && (
                  <p className="mt-1 text-sm text-muted tabular-nums">
                    about {formatDuration(remainingSec)} left
                  </p>
                )}
              </div>
              <p className="flex items-center gap-2 text-sm font-medium text-ink" role="status">
                <span
                  className={`h-3 w-3 rounded-full border-2 border-marker ${status.penDown ? 'bg-marker' : 'bg-transparent'}`}
                />
                {status.penDown ? 'Pen down: drawing' : paused ? 'Pen up: paused' : 'Pen up: moving'}
              </p>
            </div>
            <ProgressBar value={status.progress} />
            {!returningHome && (
              <div className="flex gap-3">
                {paused ? (
                  <Button onClick={() => void send(() => resumeDrawing(status.id))} disabled={sending}>
                    Resume
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={() => void send(() => pauseDrawing(status.id))} disabled={sending}>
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
            {!hasPlannedProgress && (
              <p className="text-sm text-muted leading-relaxed max-w-[60ch]">
                The lines appear from the moment this page started to listen.
              </p>
            )}
          </div>
        </div>
      ) : (
        <p className="text-muted leading-relaxed" role="status">
          Waiting for the first status from Mural…
        </p>
      )}
    </Card>
  )
}

function endTitle(end: ViewEnd): string {
  if ('restarted' in end) return 'Mural restarted'
  if ('ended' in end) return 'This drawing ended'
  if (!end.stopped) return 'The drawing is finished'
  return end.error ? 'The drawing stopped' : 'You stopped the drawing'
}

// The drawing area from above the wall: the full planned path when available (grey) and the
// lines drawn so far (ink), plus the pen.
function DrawingMap({
  view,
  timeline,
  planned,
}: {
  view: DrawingView
  timeline: Timeline | null
  planned: { d: string; maxY: number } | null
}) {
  const status = view.status!
  if (!(status.width > 0)) return null
  const done =
    timeline && status.commandIndex !== undefined ? doneSvgPath(timeline, status.commandIndex, status) : null
  // The home position can be below a short drawing, so the pen must stay inside the picture.
  const height = Math.max(status.height, status.y, planned?.maxY ?? 0, ...view.strokes.map(lowest))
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
      {planned && planned.d && (
        <path
          d={planned.d}
          className="fill-none stroke-line"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {done ? (
        done.d && (
          <path
            d={done.d}
            className="fill-none stroke-ink"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        )
      ) : (
        view.strokes.map((points, i) => (
          <polyline
            key={i}
            points={points.join(' ')}
            className="fill-none stroke-ink"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))
      )}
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
