import { Card } from '../components/Card'
import { ProgressBar } from '../components/ProgressBar'
import { useDrawingStatus, type DrawingView } from '../drawingStatus'

// Shows what the board reports while it draws. This screen sends no commands.
export function DrawingBeganScreen() {
  const view = useDrawingStatus()
  const { status, finished } = view

  if (finished) {
    return (
      <Card title="The drawing is finished">
        <p className="text-muted leading-relaxed max-w-[60ch]">
          Mural is at its home position and restarts now. This page continues by itself in a few seconds.
        </p>
      </Card>
    )
  }

  return (
    <Card title="Mural is drawing">
      {status ? (
        <>
          <div className="flex items-baseline justify-between gap-4">
            <p className="text-[2.5rem] font-semibold leading-none tabular-nums text-ink">{status.progress}%</p>
            <p className="flex items-center gap-2 text-sm font-medium text-ink" role="status">
              <span
                className={`h-3 w-3 rounded-full border-2 border-marker ${status.penDown ? 'bg-marker' : 'bg-transparent'}`}
              />
              {status.penDown ? 'Pen down: drawing' : 'Pen up: moving'}
            </p>
          </div>
          <ProgressBar value={status.progress} />
          <DrawingMap view={view} />
        </>
      ) : (
        <p className="text-muted leading-relaxed" role="status">
          Waiting for the first status from Mural…
        </p>
      )}
      <p className="text-sm text-muted leading-relaxed max-w-[60ch]">
        This page only shows what Mural reports. It cannot stop or change the drawing. The lines appear
        from the moment this page started to listen.
      </p>
    </Card>
  )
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
