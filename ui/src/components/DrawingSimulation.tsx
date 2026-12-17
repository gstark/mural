import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { HOME_Y, PULLEY_AXIS_DISTANCE, tangentPoints } from '../simulation/kinematics'
import { buildTimeline, CURVE, MOVE, poseAt, type Pose, type Timeline } from '../simulation/timeline'
import { subCubic } from '../simulation/cubicCurve'
import { formatDuration } from '../hooks/useDrawingTime'
import { formatDimensions, formatMeasurement, formatPaperSize, loadSavedPaperUnit, type PaperLayout, type PaperUnit } from '../paper'

export interface SimulationPassSegment {
  /** Inclusive start event index in the timeline (0-based command event index). */
  startEvent: number
  /** Exclusive end event index in the timeline. */
  endEvent: number
  color: string
  widthMm: number
  label: string
}

interface Props {
  commands: string[]
  topDistance: number
  pulleyDiameter?: number
  pusherPen?: boolean
  penDownAngle?: number
  /** Steps/s, as set on the Draw step. */
  speed: number
  /** Line width of the ink [mm]. */
  penWidthMm: number
  /** Optional ink color hex for single-pen drawings. */
  inkColor?: string
  /** Optional ordered per-pass color/width segments when simulating a multi-pen drawing. */
  passSegments?: SimulationPassSegment[] | null
  /** Optional Paper-mode layout to show the paper boundary inside the wall drawing area. */
  paperLayout?: PaperLayout | null
  onClose: () => void
}

const PLAYBACK = [1, 5, 10, 50, 200, 1000]
const DEFAULT_PLAYBACK = 5

// The bot as seen from the front, in mm, around the pen. Two NEMA 17 motors carry the pulleys.
const PULLEY_X = PULLEY_AXIS_DISTANCE / 2
const MOTOR = 42
const BODY = { x: -70, y: -30, w: 140, h: 88, r: 12 }
const PEN_BORE_R = 10.5
const FOLLOW_SPAN_MM = 420

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

interface Palette {
  wall: string
  plaster: string
  well: string
  line: string
  nail: string
  ink: string
  muted: string
  marker: string
  paper: string
  drawn: string
  belt: string
}

function readPalette(): Palette {
  const css = getComputedStyle(document.documentElement)
  const c = (name: string) => `rgb(${css.getPropertyValue(`--${name}`).trim()})`
  return {
    wall: c('wall'),
    plaster: c('plaster'),
    well: c('well'),
    line: c('line'),
    nail: c('nail'),
    ink: c('ink'),
    muted: c('muted'),
    marker: c('marker'),
    paper: c('paper'),
    drawn: c('drawn'),
    belt: c('belt'),
  }
}

function formatTime(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m)
  return `${h > 0 ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`
}

// Full screen: Mural on the wall at its home position. It moves through the drawing with the
// firmware's increments, speeds and tilt, and the ink appears where the pen is down.
export function DrawingSimulation({
  commands,
  topDistance,
  pulleyDiameter,
  pusherPen,
  penDownAngle,
  speed,
  penWidthMm,
  inkColor,
  passSegments = null,
  paperLayout = null,
  onClose,
}: Props) {
  const [timeline, setTimeline] = useState<Timeline | null>(null)
  const [planned, setPlanned] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [playback, setPlayback] = useState(DEFAULT_PLAYBACK)
  const [follow, setFollow] = useState(false)
  const [pose, setPose] = useState<Pose | null>(null)
  const [time, setTime] = useState(0)

  const canvas = useRef<HTMLCanvasElement>(null)
  const strip = useRef<HTMLCanvasElement>(null)
  const playButton = useRef<HTMLButtonElement>(null)
  const timeRef = useRef(0)
  const dirty = useRef(true)

  useEffect(() => {
    const abort = new AbortController()
    buildTimeline({ commands, topDistance, pulleyDiameter, pusherPen, penDownAngle, speed }, setPlanned, abort.signal)
      .then((tl) => {
        setTimeline(tl)
        setPose(poseAt(tl, 0))
        if (!reducedMotion()) setPlaying(true)
      })
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === 'AbortError')) throw e
      })
    return () => abort.abort()
  }, [commands, topDistance, pulleyDiameter, pusherPen, penDownAngle, speed])

  useEffect(() => {
    playButton.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      const target = e.target as HTMLElement
      if (e.key === ' ' && !['BUTTON', 'INPUT'].includes(target.tagName)) {
        e.preventDefault()
        setPlaying((p) => !p)
      }
    }
    window.addEventListener('keydown', onKey)
    const scroll = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = scroll
    }
  }, [onClose])

  const scene = useScene(canvas, timeline, timeRef, dirty, follow, penWidthMm, inkColor, passSegments, paperLayout)

  // The clock. React gets the time about 15 times each second, for the readouts.
  useEffect(() => {
    if (!timeline) return
    let frame = 0
    let last = performance.now()
    let lastReport = 0
    let reported = -1
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000)
      last = now
      if (playing) {
        timeRef.current = Math.min(timeline.total, timeRef.current + dt * playback)
        dirty.current = true
        if (timeRef.current >= timeline.total) setPlaying(false)
      }
      scene.draw()
      if (reported !== timeRef.current && (now - lastReport > 66 || !playing)) {
        lastReport = now
        reported = timeRef.current
        setTime(timeRef.current)
        setPose(poseAt(timeline, timeRef.current))
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [timeline, playing, playback, scene])

  useTimelineStrip(strip, timeline)

  function seek(t: number) {
    timeRef.current = t
    dirty.current = true
  }

  function togglePlay() {
    if (!timeline) return
    if (!playing && timeRef.current >= timeline.total) seek(0)
    setPlaying(!playing)
  }

  const total = timeline?.total ?? 0
  const activePass =
    pose && passSegments && passSegments.length > 0
      ? (passSegments.find((seg) => pose.index >= seg.startEvent && pose.index < seg.endEvent) ??
        passSegments[passSegments.length - 1])
      : null

  const overlay = (
    <div className="fixed inset-0 z-50 !m-0 flex flex-col bg-wall" role="dialog" aria-modal="true" aria-labelledby="sim-title">
      <header className="flex items-start justify-between gap-4 px-4 pt-3 pb-2 sm:px-6 shrink-0">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h2 id="sim-title" className="text-lg font-semibold leading-tight text-ink">
              Simulation
            </h2>
            {activePass && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-well px-2.5 py-0.5 text-xs font-medium text-ink">
                <span
                  className="w-2.5 h-2.5 rounded-full border border-ink/25 shrink-0"
                  style={{ backgroundColor: activePass.color }}
                />
                {activePass.label}
              </span>
            )}
          </div>
          <p className="text-sm text-muted leading-snug">
            {timeline
              ? `Mural needs about ${formatDuration(total)} at ${speed} steps/s.`
              : 'Mural plans each move the way the firmware does.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="shrink-0 rounded-control px-4 py-2 text-sm font-medium text-ink bg-well hover:bg-line transition-colors"
        >
          Close
        </button>
      </header>

      <div className="relative min-h-0 flex-1">
        <canvas
          ref={canvas}
          className="absolute inset-0 h-full w-full"
          role="img"
          aria-label={
            pose
              ? `Mural at ${Math.round(pose.x)} mm from the left and ${Math.round(pose.y)} mm from the top of the drawing area, pen ${pose.lift < 0.5 ? 'down' : 'up'}`
              : 'Mural at its home position'
          }
        />
        {!timeline && (
          <div className="absolute inset-0 flex items-center justify-center">
            <p className="rounded-control bg-plaster px-4 py-2 text-sm text-muted tabular-nums" role="status">
              Planning the moves… {Math.round(planned * 100)}%
            </p>
          </div>
        )}
      </div>

      <footer className="border-t border-line bg-plaster px-4 pt-3 pb-4 sm:px-6">
        <div className="mx-auto grid max-w-5xl gap-x-8 gap-y-3 md:grid-cols-[1fr_auto]">
          <div className="min-w-0 space-y-3">
            <div className="flex items-center gap-3">
              <button
                ref={playButton}
                type="button"
                onClick={togglePlay}
                disabled={!timeline}
                aria-label={playing ? 'Pause' : 'Play'}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-marker text-marker-ink hover:bg-marker-strong disabled:opacity-40 transition-colors"
              >
                {playing ? (
                  <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
                    <rect x="3" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
                    <rect x="9.5" y="2" width="3.5" height="12" rx="1" fill="currentColor" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 16 16" className="ml-0.5 h-4 w-4" aria-hidden>
                    <path d="M4 2.5v11a1 1 0 0 0 1.5.86l9-5.5a1 1 0 0 0 0-1.72l-9-5.5A1 1 0 0 0 4 2.5z" fill="currentColor" />
                  </svg>
                )}
              </button>
              <div className="relative h-8 min-w-0 flex-1">
                <canvas ref={strip} className="absolute inset-x-0 top-2.5 h-3 w-full rounded-full" aria-hidden />
                <div
                  className="pointer-events-none absolute top-2.5 h-3 rounded-l-full bg-marker/25"
                  style={{ width: total > 0 ? `${(time / total) * 100}%` : 0 }}
                />
                <input
                  type="range"
                  className="sim-scrub absolute inset-0 h-full w-full"
                  min={0}
                  max={total || 1}
                  step="any"
                  value={time}
                  disabled={!timeline}
                  aria-label="Time in the drawing"
                  aria-valuetext={`${formatTime(time)} of ${formatTime(total)}`}
                  onChange={(e) => seek(Number(e.target.value))}
                />
              </div>
              <p className="shrink-0 text-sm tabular-nums text-muted">
                <span className="text-ink">{formatTime(time)}</span> / {formatTime(total)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <Segmented label="Playback speed">
                {PLAYBACK.map((p) => (
                  <SegmentButton key={p} active={playback === p} onClick={() => setPlayback(p)}>
                    {p}×
                  </SegmentButton>
                ))}
              </Segmented>
              <Segmented label="View">
                <SegmentButton active={!follow} onClick={() => setFollow(false)}>
                  Whole wall
                </SegmentButton>
                <SegmentButton active={follow} onClick={() => setFollow(true)}>
                  Follow Mural
                </SegmentButton>
              </Segmented>
            </div>
          </div>

          <PenPanel pose={pose} penColor={activePass?.color ?? inkColor} />
        </div>
      </footer>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(overlay, document.body) : overlay
}

function Segmented({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-control bg-well p-0.5">
      {children}
    </div>
  )
}

function SegmentButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-[8px] px-3 py-1.5 text-sm tabular-nums transition-colors ${
        active ? 'bg-plaster font-semibold text-ink shadow-[0_0_0_1px_rgb(var(--line))]' : 'text-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  )
}

// The pen from the side: the wall at the left, the pen tip on it or lifted away.
function PenPanel({ pose, penColor }: { pose: Pose | null; penColor?: string }) {
  const lift = pose?.lift ?? 1
  const state = !pose
    ? 'Pen up'
    : pose.penMoving === 'down'
      ? 'Lowering the pen'
      : pose.penMoving === 'up'
        ? 'Lifting the pen'
        : lift < 0.5
          ? 'Pen down'
          : 'Pen up'
  const gap = lift * 26
  const tilt = pose ? (pose.gamma * 180) / Math.PI : 0
  // gamma > 0 turns the bot clockwise on the wall: its right side is lower.
  const tiltText = Math.abs(tilt) < 0.05 ? 'level' : `${Math.abs(tilt).toFixed(1)}°, ${tilt > 0 ? 'right' : 'left'} side low`
  const hasColor = Boolean(penColor)

  return (
    <div className="flex items-center gap-3 sm:gap-4">
      <svg viewBox="0 0 132 64" className="h-12 w-[100px] shrink-0 sm:h-16 sm:w-[132px]" aria-hidden>
        <rect x="0" y="0" width="16" height="64" className="fill-well" />
        <line x1="16" y1="0" x2="16" y2="64" className="stroke-line" strokeWidth="1.5" />
        {lift < 0.02 && (
          <rect
            x="13.5"
            y="27"
            width="2.5"
            height="10"
            rx="1"
            className={hasColor ? undefined : 'fill-ink'}
            style={hasColor ? { fill: penColor } : undefined}
          />
        )}
        <g transform={`translate(${gap} 0)`}>
          <path
            d="M17 32 L27 26.5 L27 37.5 Z"
            className={hasColor ? 'stroke-line' : 'fill-ink'}
            strokeWidth={hasColor ? 0.9 : undefined}
            style={hasColor ? { fill: penColor } : undefined}
          />
          <rect x="27" y="23" width="18" height="18" rx="2" className="fill-nail" />
          <rect x="45" y="21" width="62" height="22" rx="4" className="fill-plaster stroke-ink" strokeWidth="1.5" />
          <rect
            x="52"
            y="28"
            width="30"
            height="8"
            rx="4"
            className={hasColor ? 'stroke-ink/35' : lift < 0.5 ? 'fill-marker' : 'fill-line'}
            strokeWidth={hasColor ? 0.8 : undefined}
            style={hasColor ? { fill: penColor, opacity: lift < 0.5 ? 1 : 0.45 } : undefined}
          />
        </g>
        <path d="M118 14 v36" className="stroke-nail" strokeWidth="1.5" strokeDasharray="3 3" />
      </svg>
      <dl className="grid grid-cols-[auto_auto] gap-x-3 sm:gap-x-4 [&>dd]:whitespace-nowrap gap-y-0.5 text-sm tabular-nums">
        <dt className="col-span-2 font-semibold text-ink" role="status">
          {state}
        </dt>
        <dt className="text-muted">Tilt</dt>
        <dd className="text-ink">{tiltText}</dd>
        <dt className="text-muted">Belts</dt>
        <dd className="text-ink">
          {pose ? `${Math.round(pose.left)} / ${Math.round(pose.right)} mm` : '–'}
        </dd>
        <dt className="text-muted">Mural shows</dt>
        <dd className="text-ink">{pose ? `${pose.progress}%` : '0%'}</dd>
      </dl>
    </div>
  )
}

// The bar under the scrubber: dark where the pen is down, so the drawing time and the travel
// time are visible before playing.
function useTimelineStrip(ref: React.RefObject<HTMLCanvasElement>, timeline: Timeline | null) {
  useEffect(() => {
    const el = ref.current
    if (!el || !timeline) return
    const paint = () => {
      const dpr = window.devicePixelRatio || 1
      const w = Math.max(1, Math.round(el.clientWidth * dpr))
      const h = Math.max(1, Math.round(el.clientHeight * dpr))
      el.width = w
      el.height = h
      const ctx = el.getContext('2d')!
      const p = readPalette()
      ctx.fillStyle = p.well
      ctx.fillRect(0, 0, w, h)
      const cover = new Float32Array(w)
      const scale = w / timeline.total
      for (let i = 0; i < timeline.count; i++) {
        if ((timeline.kind[i] !== MOVE && timeline.kind[i] !== CURVE) || !timeline.down[i]) continue
        let a = timeline.start[i] * scale
        const b = timeline.start[i + 1] * scale
        while (a < b) {
          const col = Math.floor(a)
          const next = Math.min(b, col + 1)
          if (col < w) cover[col] += next - a
          a = next
        }
      }
      ctx.fillStyle = p.ink
      for (let x = 0; x < w; x++) {
        if (cover[x] <= 0) continue
        ctx.globalAlpha = Math.min(1, cover[x]) * 0.75
        ctx.fillRect(x, 0, 1, h)
      }
      ctx.globalAlpha = 1
    }
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(el)
    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    scheme.addEventListener('change', paint)
    return () => {
      observer.disconnect()
      scheme.removeEventListener('change', paint)
    }
  }, [ref, timeline])
}

interface Camera {
  /** Center of the view in frame coordinates [mm]. */
  cx: number
  cy: number
  /** Pixels per mm. */
  scale: number
}

interface Ink {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  ppm: number
  /** Image coordinates of the canvas origin. */
  ox: number
  oy: number
  /** Drawn up to this event and fraction. */
  index: number
  fraction: number
  /** Line width that the ink on the canvas has [mm]. */
  width: number
  /** Style fingerprint (color / multi-pass segments) for invalidation. */
  styleKey: string
}

// The wall scene. Ink goes to its own canvas in image coordinates, and only the new part of each
// line is added on each frame. A jump back in time draws the ink again from the start.
function useScene(
  ref: React.RefObject<HTMLCanvasElement>,
  timeline: Timeline | null,
  timeRef: React.MutableRefObject<number>,
  dirty: React.MutableRefObject<boolean>,
  follow: boolean,
  penWidthMm: number,
  inkColor?: string,
  passSegments?: SimulationPassSegment[] | null,
  paperLayout?: PaperLayout | null,
) {
  const camera = useRef<Camera | null>(null)
  const ink = useRef<Ink | null>(null)
  const palette = useRef<Palette | null>(null)
  const size = useRef({ w: 0, h: 0, dpr: 1 })
  const followRef = useRef(follow)
  const [api] = useState(() => ({ draw: () => {} }))

  useEffect(() => {
    followRef.current = follow
    dirty.current = true
  }, [follow, dirty])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const resize = () => {
      const dpr = window.devicePixelRatio || 1
      size.current = { w: el.clientWidth, h: el.clientHeight, dpr }
      el.width = Math.round(el.clientWidth * dpr)
      el.height = Math.round(el.clientHeight * dpr)
      camera.current = null
      dirty.current = true
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    const onScheme = () => {
      palette.current = null
      if (ink.current) ink.current.index = -1
      dirty.current = true
    }
    scheme.addEventListener('change', onScheme)
    return () => {
      observer.disconnect()
      scheme.removeEventListener('change', onScheme)
    }
  }, [ref, dirty])

  useEffect(() => {
    if (!timeline) return
    const g = timeline.geometry
    const paperBottom = paperLayout ? paperLayout.paperTop + paperLayout.paperHeight : 0
    const h = Math.max(timeline.height, paperBottom, HOME_Y) + 10
    const w = g.width + 10
    const ppm = Math.min(4, Math.sqrt(14e6 / (w * h)))
    const c = document.createElement('canvas')
    c.width = Math.ceil(w * ppm)
    c.height = Math.ceil(h * ppm)
    ink.current = { canvas: c, ctx: c.getContext('2d')!, ppm, ox: -5, oy: -5, index: -1, fraction: 0, width: 0, styleKey: '' }
    dirty.current = true
  }, [timeline, paperLayout, dirty])

  useEffect(() => {
    dirty.current = true
  }, [penWidthMm, inkColor, passSegments, paperLayout, dirty])

  api.draw = () => {
    const el = ref.current
    if (!el || !palette.current) palette.current = readPalette()
    if (!el || !dirty.current) return
    const p = palette.current
    const ctx = el.getContext('2d')!
    const { w, h, dpr } = size.current
    const tl = timeline
    const top = tl?.geometry.topDistance ?? 1000

    // The whole wall: both nails, the drawing/paper area, and full clearance for the bot body even
    // when drawing at the bottom edge of the canvas, plus room for dimension labels.
    const paperBottom = paperLayout ? paperLayout.paperTop + paperLayout.paperHeight : 0
    const maxDrawBottom = tl ? Math.max(tl.height, paperBottom, HOME_Y) : 600
    const botBottomClearance = BODY.y + BODY.h + 16
    const sceneBottom = tl ? tl.geometry.offsetY + maxDrawBottom + botBottomClearance : 600
    const pad = { x: 44, top: 52, bottom: 52 }
    const fitScale = Math.max(0.05, Math.min((w - 2 * pad.x) / top, (h - pad.top - pad.bottom) / sceneBottom))
    const fitTop = pad.top + (h - pad.top - pad.bottom - sceneBottom * fitScale) / 2
    const pose = tl ? poseAt(tl, timeRef.current) : null
    const bx = pose && tl ? pose.x + tl.geometry.offsetX : top / 2
    const by = pose && tl ? pose.y + tl.geometry.offsetY : 0
    const target: Camera = followRef.current
      ? { cx: bx, cy: by, scale: Math.max(fitScale * 1.5, Math.min(w, h * 1.4) / FOLLOW_SPAN_MM) }
      : { cx: top / 2, cy: (h / 2 - fitTop) / fitScale, scale: fitScale }
    const cam = camera.current
    let settled = true
    if (!cam || reducedMotion()) {
      camera.current = target
    } else {
      const k = 0.18
      cam.cx += (target.cx - cam.cx) * k
      cam.cy += (target.cy - cam.cy) * k
      cam.scale += (target.scale - cam.scale) * k
      settled =
        Math.abs(target.cx - cam.cx) * cam.scale < 0.5 &&
        Math.abs(target.cy - cam.cy) * cam.scale < 0.5 &&
        Math.abs(target.scale - cam.scale) / target.scale < 0.002
      if (settled) camera.current = target
    }
    const view = camera.current!
    const s = view.scale
    const px = 1 / s // one CSS pixel in mm

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = p.wall
    ctx.fillRect(0, 0, w, h)
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (w / 2 - view.cx * s), dpr * (h / 2 - view.cy * s))

    if (tl && pose) {
      const g = tl.geometry
      if (paperLayout) {
        // Paper mode: render the physical paper sheet with crisp dark solid border, and the
        // active drawing area with the signature dashed marker border.
        const px0 = g.offsetX + paperLayout.paperLeft
        const py0 = g.offsetY + paperLayout.paperTop
        ctx.fillStyle = p.paper
        ctx.fillRect(px0, py0, paperLayout.paperWidth, paperLayout.paperHeight)
        ctx.strokeStyle = p.ink
        ctx.globalAlpha = 0.72
        ctx.lineWidth = 1.5 * px
        ctx.strokeRect(px0, py0, paperLayout.paperWidth, paperLayout.paperHeight)
        ctx.globalAlpha = 1

        ctx.strokeStyle = p.marker
        ctx.globalAlpha = 0.9
        ctx.lineWidth = 1.4 * px
        ctx.setLineDash([5 * px, 3.5 * px])
        ctx.strokeRect(
          g.offsetX + paperLayout.canvasLeft,
          g.offsetY + paperLayout.canvasTop,
          paperLayout.canvasWidth,
          paperLayout.canvasHeight,
        )
        ctx.setLineDash([])
        ctx.globalAlpha = 1
      } else {
        // Full wall mode: white drawing area filling the safe zone.
        ctx.fillStyle = p.paper
        ctx.fillRect(g.offsetX, g.offsetY, g.width, tl.height)
        ctx.strokeStyle = p.line
        ctx.lineWidth = 1.5 * px
        ctx.setLineDash([6 * px, 5 * px])
        ctx.strokeRect(g.offsetX, g.offsetY, g.width, tl.height)
        ctx.setLineDash([])
      }

      // Home position
      const hx = g.offsetX + g.width / 2
      const hy = g.offsetY + HOME_Y
      ctx.strokeStyle = p.nail
      ctx.lineWidth = 1.5 * px
      ctx.beginPath()
      ctx.moveTo(hx - 7 * px, hy)
      ctx.lineTo(hx + 7 * px, hy)
      ctx.moveTo(hx, hy - 7 * px)
      ctx.lineTo(hx, hy + 7 * px)
      ctx.stroke()

      // Ink
      const layer = ink.current
      if (layer) {
        updateInk(layer, tl, pose, penWidthMm, inkColor ?? p.drawn, passSegments ?? null)
        ctx.drawImage(layer.canvas, g.offsetX + layer.ox, g.offsetY + layer.oy, layer.canvas.width / layer.ppm, layer.canvas.height / layer.ppm)
      }

      // Where a pen-up move goes
      const i = pose.index
      if (tl.kind[i] === MOVE && !tl.down[i] && pose.fraction < 1) {
        ctx.strokeStyle = p.marker
        ctx.globalAlpha = 0.55
        ctx.lineWidth = 1.5 * px
        ctx.setLineDash([5 * px, 5 * px])
        ctx.beginPath()
        ctx.moveTo(bx, by)
        ctx.lineTo(tl.x1[i] + g.offsetX, tl.y1[i] + g.offsetY)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.globalAlpha = 1
      }

      // Belts, from the tangent points to the nails
      const t = tangentPoints(g, bx, by, pose.gamma)
      ctx.strokeStyle = p.belt
      ctx.lineWidth = Math.max(1.25 * px, 1.5)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(t.lx, t.ly)
      ctx.moveTo(top, 0)
      ctx.lineTo(t.rx, t.ry)
      ctx.stroke()

      // Dimensions, in screen pixels so that they keep their size at each zoom. Over the belts,
      // so the labels stay readable.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      drawDimensions(ctx, p, tl, (x, y) => [w / 2 + (x - view.cx) * s, h / 2 + (y - view.cy) * s], w, paperLayout ?? null)
      drawScaleBar(ctx, p, s, h)
      ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * (w / 2 - view.cx * s), dpr * (h / 2 - view.cy * s))

      const botSeg =
        passSegments && passSegments.length > 0
          ? (passSegments.find((seg) => pose.index >= seg.startEvent && pose.index < seg.endEvent) ??
            passSegments[passSegments.length - 1])
          : null
      drawBot(ctx, p, bx, by, pose, g.q, px, botSeg?.color ?? inkColor)
    }

    // Nails
    for (const x of [0, top]) {
      ctx.fillStyle = p.ink
      ctx.beginPath()
      ctx.arc(x, 0, Math.max(6 * px, 3), 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = p.nail
      ctx.beginPath()
      ctx.arc(x - 1.5 * px, -1.5 * px, Math.max(1.8 * px, 1), 0, Math.PI * 2)
      ctx.fill()
    }

    dirty.current = !settled
  }

  return api
}

type ToScreen = (x: number, y: number) => [number, number]

const DIM_FONT = '500 12px "Schibsted Grotesk", ui-sans-serif, system-ui, sans-serif'

/** A label on a small wall-colored plate, so a line under it does not cut through the text. */
function label(ctx: CanvasRenderingContext2D, p: Palette, text: string, x: number, y: number, align: 'center' | 'left' | 'right' = 'center') {
  ctx.font = DIM_FONT
  const tw = ctx.measureText(text).width
  const left = align === 'center' ? x - tw / 2 : align === 'left' ? x : x - tw
  ctx.fillStyle = p.wall
  ctx.beginPath()
  ctx.roundRect(left - 5, y - 9, tw + 10, 18, 5)
  ctx.fill()
  ctx.fillStyle = p.ink
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(text, left, y + 0.5)
}

const PILL_FONT = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'

/** Pill badge matching the Virtual Bot's `Paper W × H` and `Draw W × H` style. */
function pillBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  bg: string,
  fg: string,
  border: string,
) {
  ctx.save()
  ctx.font = PILL_FONT
  const tw = ctx.measureText(text).width
  const padX = 6
  const h = 18
  const w = tw + padX * 2
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(cx - w / 2, cy - h / 2, w, h, 5)
  ctx.fill()
  ctx.strokeStyle = border
  ctx.lineWidth = 1.25
  ctx.stroke()
  ctx.fillStyle = fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, cx, cy + 0.5)
  ctx.restore()
}

/** A dimension line between two screen points, with end ticks across it. */
function dimension(ctx: CanvasRenderingContext2D, p: Palette, a: [number, number], b: [number, number]) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
  const nx = (-(b[1] - a[1]) / len) * 5
  const ny = ((b[0] - a[0]) / len) * 5
  ctx.strokeStyle = p.muted
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(a[0], a[1])
  ctx.lineTo(b[0], b[1])
  for (const [x, y] of [a, b]) {
    ctx.moveTo(x - nx, y - ny)
    ctx.lineTo(x + nx, y + ny)
  }
  ctx.stroke()
}

const mm = (v: number) => `${Math.round(v).toLocaleString('en-US')} mm`

function fmtDim(v: number, unit: PaperUnit | null): string {
  if (!unit || unit === 'mm') return mm(v)
  return `${formatMeasurement(v, unit)} (${Math.round(v)} mm)`
}

// The layout of the firmware: in Full wall mode, shows the safe drawing area; in Paper mode,
// shows the physical paper sheet dimensions and pin-to-paper measurements (drop, inset, diagonal).
function drawDimensions(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  tl: Timeline,
  at: ToScreen,
  viewWidth: number,
  paperLayout: PaperLayout | null,
) {
  const g = tl.geometry
  const unit: PaperUnit | null = paperLayout ? loadSavedPaperUnit() : null

  const boxLeft = paperLayout ? g.offsetX + paperLayout.paperLeft : g.offsetX
  const boxTop = paperLayout ? g.offsetY + paperLayout.paperTop : g.offsetY
  const boxWidth = paperLayout ? paperLayout.paperWidth : g.width
  const boxHeight = paperLayout ? paperLayout.paperHeight : tl.height
  const boxRight = boxLeft + boxWidth
  const boxBottom = boxTop + boxHeight

  const [nl, ny] = at(0, 0)
  const [nr] = at(g.topDistance, 0)
  const [al, at_] = at(boxLeft, boxTop)
  const [ar, ab] = at(boxRight, boxBottom)

  // Plumb lines down from the nails, and guides across to the paper / drawing area.
  ctx.save()
  ctx.strokeStyle = p.line
  ctx.lineWidth = 1
  ctx.setLineDash([3, 4])
  ctx.beginPath()
  ctx.moveTo(nl, ny)
  ctx.lineTo(nl, at_)
  ctx.lineTo(al, at_)
  ctx.moveTo(nr, ny)
  ctx.lineTo(nr, at_)
  ctx.lineTo(ar, at_)
  ctx.stroke()

  // In Paper mode, also draw subtle nail-to-top-corner diagonal tape-measure lines.
  if (paperLayout) {
    ctx.strokeStyle = p.muted
    ctx.globalAlpha = 0.55
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(nl, ny)
    ctx.lineTo(al, at_)
    ctx.moveTo(nr, ny)
    ctx.lineTo(ar, at_)
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  ctx.restore()

  // Between the nails, above them.
  const yTop = ny - 26
  dimension(ctx, p, [nl, yTop], [nr, yTop])
  label(ctx, p, `${fmtDim(g.topDistance, unit)} between the nails`, (nl + nr) / 2, yTop)

  // Down from the nails to the top of the paper / drawing area, on the left plumb line.
  const xDown = nl + 14
  dimension(ctx, p, [xDown, ny + 10], [xDown, at_])
  label(
    ctx,
    p,
    `${fmtDim(paperLayout ? paperLayout.wallTopBelowNailsMm : g.offsetY, unit)} down`,
    xDown + 6,
    ny + (at_ - ny) * 0.45,
    'left',
  )

  // In from each plumb line to the paper / drawing area, just above its top edge.
  const yIn = at_ - 14
  dimension(ctx, p, [nl, yIn], [al, yIn])
  dimension(ctx, p, [ar, yIn], [nr, yIn])
  const inText = `${fmtDim(paperLayout ? paperLayout.wallLeftFromLeftNailMm : g.offsetX, unit)} in`
  ctx.font = DIM_FONT
  const yInLabel = ctx.measureText(inText).width + 24 < al - nl ? yIn : yIn - 16
  label(ctx, p, inText, (nl + al) / 2, yInLabel)
  label(ctx, p, inText, (ar + nr) / 2, yInLabel)

  // Diagonal nail-to-top-corner measurement on the right diagonal (keeps the left clear for the drop label).
  if (paperLayout) {
    const diagText = `${fmtDim(paperLayout.wallDiagonalToTopCornerMm, unit)} diag`
    const mx = nr + (ar - nr) * 0.52
    const my = ny + (at_ - ny) * 0.52
    label(ctx, p, diagText, mx, my)
  }

  // The size of the paper / drawing area.
  if (paperLayout) {
    const u = unit ?? 'in'
    // Signature `Paper W × H` pill centered cleanly below the paper's bottom edge.
    pillBadge(ctx, `Paper ${formatPaperSize(paperLayout.paper, u)}`, (al + ar) / 2, ab + 15, p.plaster, p.ink, p.line)

    // Signature `Draw W × H` pill centered right above the drawing area's top edge.
    const [dl, dt] = at(g.offsetX + paperLayout.canvasLeft, g.offsetY + paperLayout.canvasTop)
    const [dr] = at(g.offsetX + paperLayout.canvasLeft + paperLayout.canvasWidth, g.offsetY + paperLayout.canvasTop)
    const drawY = dt - at_ >= 24 ? dt - 13 : dt + 13
    pillBadge(
      ctx,
      `Draw ${formatDimensions(paperLayout.canvasWidth, paperLayout.canvasHeight, u)}`,
      (dl + dr) / 2,
      drawY,
      p.paper,
      p.marker,
      p.marker,
    )
  } else {
    const yW = ab + 20
    dimension(ctx, p, [al, yW], [ar, yW])
    label(ctx, p, `${mm(boxWidth)} wide`, (al + ar) / 2, yW)

    const xH = ar + 16
    dimension(ctx, p, [xH, at_], [xH, ab])
    const high = `${mm(boxHeight)} high`
    ctx.font = DIM_FONT
    // At the right of the line when it fits on the screen, else at its left, inside the area.
    const fits = xH + 6 + ctx.measureText(high).width + 8 < viewWidth
    label(ctx, p, high, fits ? xH + 6 : xH - 6, (at_ + ab) / 2, fits ? 'left' : 'right')
  }
}

/** A scale bar at the bottom left, 60 to 160 px long, with a round number of mm. */
function drawScaleBar(ctx: CanvasRenderingContext2D, p: Palette, scale: number, h: number) {
  const steps = [10, 20, 50, 100, 200, 500, 1000, 2000]
  const lengthMm = [...steps].reverse().find((v) => v * scale <= 160) ?? steps[0]
  const len = lengthMm * scale
  const x = 16
  const y = h - 18
  ctx.strokeStyle = p.ink
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(x, y - 5)
  ctx.lineTo(x, y)
  ctx.lineTo(x + len, y)
  ctx.lineTo(x + len, y - 5)
  ctx.stroke()
  label(ctx, p, `${lengthMm} mm`, x + len + 8, y - 2, 'left')
}

function drawBot(
  ctx: CanvasRenderingContext2D,
  p: Palette,
  x: number,
  y: number,
  pose: Pose,
  q: number,
  px: number,
  penColor?: string,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(pose.gamma)
  const lw = Math.max(1.5 * px, 1.2)

  ctx.fillStyle = p.plaster
  ctx.strokeStyle = p.ink
  ctx.lineWidth = lw
  // The body, with the pen bore cut out: the ink under the pen shows through it.
  ctx.beginPath()
  ctx.roundRect(BODY.x, BODY.y, BODY.w, BODY.h, BODY.r)
  ctx.moveTo(PEN_BORE_R, 0)
  ctx.arc(0, 0, PEN_BORE_R, 0, Math.PI * 2)
  ctx.fill('evenodd')
  ctx.stroke()

  for (const side of [-1, 1]) {
    const mx = side * PULLEY_X
    ctx.fillStyle = p.well
    ctx.strokeStyle = p.nail
    ctx.lineWidth = lw * 0.8
    ctx.beginPath()
    ctx.roundRect(mx - MOTOR / 2, -MOTOR / 2, MOTOR, MOTOR, 5)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = p.nail
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      ctx.beginPath()
      ctx.arc(mx + sx * 15.5, sy * 15.5, 1.6, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.fillStyle = p.ink
    ctx.beginPath()
    ctx.arc(mx, 0, q * Math.SQRT2, 0, Math.PI * 2)
    ctx.fill()
  }

  // Pen tip. It grows and fills as it reaches the wall.
  const down = 1 - pose.lift
  const r = 3 + 2.5 * down
  const tipColor = penColor ?? p.marker
  ctx.beginPath()
  ctx.arc(0, 0, r, 0, Math.PI * 2)
  ctx.fillStyle = tipColor
  ctx.globalAlpha = 0.25 + 0.75 * down
  ctx.fill()
  ctx.globalAlpha = 1
  ctx.strokeStyle = tipColor
  ctx.lineWidth = lw
  ctx.stroke()
  ctx.restore()
}

function updateInk(
  layer: Ink,
  tl: Timeline,
  pose: Pose,
  penWidthMm: number,
  defaultColor: string,
  passSegments: SimulationPassSegment[] | null,
) {
  const { ctx, ppm } = layer
  const styleKey = passSegments && passSegments.length > 0
    ? passSegments.map((s) => `${s.startEvent}:${s.endEvent}:${s.color}:${s.widthMm}`).join('|')
    : `${defaultColor}:${penWidthMm}`
  const behind = layer.index > pose.index || (layer.index === pose.index && layer.fraction > pose.fraction)
  if (layer.index < 0 || behind || layer.width !== penWidthMm || layer.styleKey !== styleKey) {
    layer.width = penWidthMm
    layer.styleKey = styleKey
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, layer.canvas.width, layer.canvas.height)
    layer.index = 0
    layer.fraction = 0
  }
  ctx.setTransform(ppm, 0, 0, ppm, -layer.ox * ppm, -layer.oy * ppm)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  let segCursor = 0
  const styleForEvent = (eventIdx: number): { color: string; width: number } => {
    if (!passSegments || passSegments.length === 0) {
      return { color: defaultColor, width: penWidthMm }
    }
    while (segCursor < passSegments.length - 1 && eventIdx >= passSegments[segCursor].endEvent) {
      segCursor++
    }
    const seg = passSegments[segCursor]
    return { color: seg.color, width: seg.widthMm }
  }

  let curColor = ''
  let curWidth = -1
  let any = false
  let lastX = NaN
  let lastY = NaN

  const flush = () => {
    if (!any) return
    ctx.stroke()
    any = false
    lastX = NaN
    lastY = NaN
  }

  for (let i = layer.index; i <= pose.index; i++) {
    const k = tl.kind[i]
    if ((k !== MOVE && k !== CURVE) || !tl.down[i]) continue
    const a = i === layer.index ? layer.fraction : 0
    const b = i === pose.index ? pose.fraction : 1
    if (b <= a) continue

    const st = styleForEvent(i)
    if (st.color !== curColor || st.width !== curWidth) {
      flush()
      curColor = st.color
      curWidth = st.width
      ctx.strokeStyle = curColor
      ctx.lineWidth = curWidth
      ctx.beginPath()
    }

    if (k === CURVE) {
      const [s0, s1, s2, s3] = subCubic(
        { x: tl.x0[i], y: tl.y0[i] },
        { x: tl.cx1[i], y: tl.cy1[i] },
        { x: tl.cx2[i], y: tl.cy2[i] },
        { x: tl.x1[i], y: tl.y1[i] },
        a,
        b,
      )
      if (s0.x !== lastX || s0.y !== lastY) ctx.moveTo(s0.x, s0.y)
      ctx.bezierCurveTo(s1.x, s1.y, s2.x, s2.y, s3.x, s3.y)
      lastX = s3.x
      lastY = s3.y
    } else {
      const dx = tl.x1[i] - tl.x0[i]
      const dy = tl.y1[i] - tl.y0[i]
      const sx = tl.x0[i] + dx * a
      const sy = tl.y0[i] + dy * a
      if (sx !== lastX || sy !== lastY) ctx.moveTo(sx, sy)
      lastX = tl.x0[i] + dx * b
      lastY = tl.y0[i] + dy * b
      ctx.lineTo(lastX, lastY)
    }
    any = true
  }
  flush()
  layer.index = pose.index
  layer.fraction = pose.fraction
}
