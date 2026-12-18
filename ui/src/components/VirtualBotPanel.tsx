import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { formatDimensions, formatPaperSize, loadSavedPaperUnit, type PaperLayout } from '../paper'
import { HOME_Y, tangentPoints } from '../simulation/kinematics'
import { virtualBot, type VirtualActivity, type VirtualBotSnapshot } from '../simulation/virtualBot'

interface Props {
  /** Active paper layout (including custom drawing area), or null in Full wall mode. */
  paperLayout: PaperLayout | null
  /** Optional wall color hex for the virtual wall background. */
  wallColor?: string | null
}

const SPEED_OPTIONS = [1, 5, 20, 60, 200, 500, 1000] as const

function formatSimSpeed(speed: number): string {
  return speed >= 1000 ? `${speed / 1000}k×` : `${speed}×`
}

const ACTIVITY_LABELS: Record<VirtualActivity, string> = {
  idle: 'Homed',
  moving: 'Moving',
  jogging: 'Jogging belts',
  tracing: 'Tracing',
  marks: 'Registration marks',
  drawing: 'Drawing',
  paused: 'Paused',
  returningHome: 'Returning home',
}

interface Palette {
  wall: string
  paper: string
  plaster: string
  ink: string
  muted: string
  line: string
  nail: string
  marker: string
  caution: string
}

function readPalette(wallColor?: string | null): Palette {
  const styles = typeof document === 'undefined' ? null : getComputedStyle(document.documentElement)
  const rgb = (name: string, fallback: string) => {
    const raw = styles?.getPropertyValue(`--${name}`).trim()
    return raw ? `rgb(${raw})` : fallback
  }
  return {
    wall: wallColor || rgb('wall', '#E9EDEF'),
    paper: rgb('paper', '#ffffff'),
    plaster: rgb('plaster', '#F7F8F8'),
    ink: rgb('ink', '#2A2F33'),
    muted: rgb('muted', '#5B656C'),
    line: rgb('line', '#C9D0D5'),
    nail: rgb('nail', '#8A949B'),
    marker: rgb('marker', '#2348D8'),
    caution: rgb('caution', '#C8361D'),
  }
}

function drawBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  sx: number,
  sy: number,
  bg: string,
  fg: string,
  border?: string,
) {
  ctx.save()
  ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
  const tw = ctx.measureText(text).width
  const padX = 5
  const h = 15
  const w = tw + padX * 2
  const x = sx - w / 2
  const y = sy - h / 2
  ctx.fillStyle = bg
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 4)
  ctx.fill()
  if (border) {
    ctx.strokeStyle = border
    ctx.lineWidth = 1
    ctx.stroke()
  }
  ctx.fillStyle = fg
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, sx, sy + 0.5)
  ctx.restore()
}

function renderVirtualWall(
  canvas: HTMLCanvasElement,
  snap: VirtualBotSnapshot,
  paperLayout: PaperLayout | null,
  wallColor?: string | null,
) {
  const rect = canvas.getBoundingClientRect()
  if (rect.width < 10 || rect.height < 10) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const targetW = Math.round(rect.width * dpr)
  const targetH = Math.round(rect.height * dpr)
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW
    canvas.height = targetH
  }

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const p = readPalette(wallColor)
  const w = rect.width
  const h = rect.height
  const g = snap.geometry
  const unit = loadSavedPaperUnit()

  // Compute world bounds in wall-frame coordinates (left nail at 0,0; right nail at topDistance,0).
  const fx = g.offsetX + snap.x
  const fy = g.offsetY + snap.y
  const homeFx = g.offsetX + g.width / 2
  const homeFy = g.offsetY + HOME_Y

  const paperBottom = paperLayout ? g.offsetY + paperLayout.paperTop + paperLayout.paperHeight : 0
  const loadedBottom = snap.loadedHeight > 0 ? g.offsetY + snap.loadedHeight : 0
  const lowestInk = snap.inkStrokes.reduce((maxY, s) => {
    let m = maxY
    for (let i = 1; i < s.points.length; i += 2) {
      if (s.points[i] > m) m = s.points[i]
    }
    return m
  }, 0)
  const worldMaxY = Math.max(
    paperBottom,
    loadedBottom,
    g.offsetY + lowestInk,
    homeFy + 120,
    fy + 90,
    g.offsetY + g.width * 0.72,
  )

  const padLeft = Math.max(85, g.topDistance * 0.08)
  const padRight = padLeft
  const padTop = Math.max(70, g.topDistance * 0.065)
  const padBottom = Math.max(100, g.topDistance * 0.085)

  const worldW = g.topDistance + padLeft + padRight
  const worldH = worldMaxY + padTop + padBottom

  const scale = Math.min(w / worldW, h / worldH)
  const ox = (w - g.topDistance * scale) / 2
  const oy = (h - worldMaxY * scale) / 2 + (padTop - padBottom) * scale * 0.35
  const px = 1 / scale
  const toScreen = (wx: number, wy: number): [number, number] => [ox + wx * scale, oy + wy * scale]

  // Background
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.fillStyle = p.wall
  ctx.fillRect(0, 0, w, h)

  // World-space transform
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy)

  // Top nail-to-nail guide line
  ctx.strokeStyle = p.line
  ctx.lineWidth = 1 * px
  ctx.setLineDash([4 * px, 4 * px])
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(g.topDistance, 0)
  ctx.stroke()
  ctx.setLineDash([])

  // Safe zone guide
  const safeDrawH = Math.max(
    paperLayout ? paperLayout.paperTop + paperLayout.paperHeight : 0,
    snap.loadedHeight,
    HOME_Y + 120,
  )
  ctx.strokeStyle = p.line
  ctx.globalAlpha = paperLayout ? 0.38 : 0.75
  ctx.lineWidth = 1 * px
  ctx.setLineDash([5 * px, 5 * px])
  ctx.strokeRect(g.offsetX, g.offsetY, g.width, safeDrawH)
  ctx.setLineDash([])
  ctx.globalAlpha = 1

  // Paper border & drawing area border when Paper mode is active
  if (paperLayout) {
    const paperX = g.offsetX + paperLayout.paperLeft
    const paperY = g.offsetY + paperLayout.paperTop
    const canvasX = g.offsetX + paperLayout.canvasLeft
    const canvasY = g.offsetY + paperLayout.canvasTop

    // Physical paper sheet
    ctx.fillStyle = p.paper
    ctx.fillRect(paperX, paperY, paperLayout.paperWidth, paperLayout.paperHeight)
    ctx.strokeStyle = p.ink
    ctx.globalAlpha = 0.7
    ctx.lineWidth = 1.5 * px
    ctx.strokeRect(paperX, paperY, paperLayout.paperWidth, paperLayout.paperHeight)
    ctx.globalAlpha = 1

    // Drawing area border inside paper
    if (paperLayout.hasInsetCanvas) {
      ctx.fillStyle = p.marker
      ctx.globalAlpha = 0.06
      ctx.fillRect(canvasX, canvasY, paperLayout.canvasWidth, paperLayout.canvasHeight)
      ctx.globalAlpha = 1
    }
    ctx.strokeStyle = p.marker
    ctx.globalAlpha = 0.9
    ctx.lineWidth = 1.4 * px
    ctx.setLineDash([5 * px, 3.5 * px])
    ctx.strokeRect(canvasX, canvasY, paperLayout.canvasWidth, paperLayout.canvasHeight)
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  } else if (snap.loadedBounds) {
    // Full wall mode with loaded drawing bounds
    const b = snap.loadedBounds
    ctx.strokeStyle = p.marker
    ctx.globalAlpha = 0.85
    ctx.lineWidth = 1.4 * px
    ctx.setLineDash([5 * px, 3.5 * px])
    ctx.strokeRect(g.offsetX + b.minX, g.offsetY + b.minY, Math.max(1, b.maxX - b.minX), Math.max(1, b.maxY - b.minY))
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  // Home crosshair
  ctx.strokeStyle = p.nail
  ctx.lineWidth = 1.25 * px
  ctx.beginPath()
  ctx.moveTo(homeFx - 6 * px, homeFy)
  ctx.lineTo(homeFx + 6 * px, homeFy)
  ctx.moveTo(homeFx, homeFy - 6 * px)
  ctx.lineTo(homeFx, homeFy + 6 * px)
  ctx.stroke()

  // Drawn ink strokes
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const stroke of snap.inkStrokes) {
    const pts = stroke.points
    if (pts.length < 4) continue
    ctx.strokeStyle = stroke.color
    ctx.lineWidth = Math.max(stroke.widthMm, 1.15 * px)
    ctx.beginPath()
    ctx.moveTo(g.offsetX + pts[0], g.offsetY + pts[1])
    for (let i = 2; i < pts.length; i += 2) {
      ctx.lineTo(g.offsetX + pts[i], g.offsetY + pts[i + 1])
    }
    ctx.stroke()
  }

  // Pen-up travel target line
  if (snap.targetPoint) {
    ctx.strokeStyle = p.marker
    ctx.globalAlpha = 0.55
    ctx.lineWidth = 1.4 * px
    ctx.setLineDash([4 * px, 4 * px])
    ctx.beginPath()
    ctx.moveTo(fx, fy)
    ctx.lineTo(g.offsetX + snap.targetPoint.x, g.offsetY + snap.targetPoint.y)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  // Belts from pins to tangent points on the tilted bot
  const t = tangentPoints(g, fx, fy, snap.gamma)
  ctx.strokeStyle = p.ink
  ctx.globalAlpha = 0.78
  ctx.lineWidth = Math.max(1.25 * px, 1.4)
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(t.lx, t.ly)
  ctx.moveTo(g.topDistance, 0)
  ctx.lineTo(t.rx, t.ry)
  ctx.stroke()
  ctx.globalAlpha = 1

  // Virtual Mural Bot chassis (rotated by real kinematic gamma)
  ctx.save()
  ctx.translate(fx, fy)
  ctx.rotate(snap.gamma)
  const bodyW = Math.max(108, 42 * px)
  const bodyH = Math.max(56, 22 * px)
  const pulleyDx = Math.max(44.75, bodyW * 0.36)
  const pulleyDy = -g.dp
  ctx.fillStyle = p.plaster
  ctx.strokeStyle = p.ink
  ctx.lineWidth = 1.6 * px
  ctx.beginPath()
  ctx.roundRect(-bodyW / 2, -bodyH * 0.45, bodyW, bodyH, 8 * px)
  ctx.fill()
  ctx.stroke()

  // Pulleys
  ctx.fillStyle = p.ink
  for (const dx of [-pulleyDx, pulleyDx]) {
    ctx.beginPath()
    ctx.arc(dx, pulleyDy, Math.max(5.5, 2.8 * px), 0, Math.PI * 2)
    ctx.fill()
  }

  // Pen tip indicator right at (0, 0) in bot local frame
  if (snap.penDown) {
    ctx.fillStyle = snap.penColor
    ctx.globalAlpha = 0.25
    ctx.beginPath()
    ctx.arc(0, 0, 9.5 * px, 0, Math.PI * 2)
    ctx.fill()
    ctx.globalAlpha = 1
  }
  ctx.beginPath()
  ctx.arc(0, 0, 4.5 * px, 0, Math.PI * 2)
  ctx.fillStyle = snap.penDown ? snap.penColor : snap.penPosition === 'insert' ? p.caution : p.paper
  ctx.fill()
  ctx.strokeStyle = snap.penDown ? p.ink : snap.penPosition === 'insert' ? p.caution : p.marker
  ctx.lineWidth = 1.6 * px
  ctx.stroke()
  ctx.restore()

  // Nails / pins
  for (const nx of [0, g.topDistance]) {
    ctx.fillStyle = p.ink
    ctx.beginPath()
    ctx.arc(nx, 0, Math.max(5 * px, 3.5), 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = p.nail
    ctx.beginPath()
    ctx.arc(nx - 1.2 * px, -1.2 * px, Math.max(1.5 * px, 1), 0, Math.PI * 2)
    ctx.fill()
  }

  // Crisp screen-space labels
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const [midPinX, midPinY] = toScreen(g.topDistance / 2, 0)
  drawBadge(ctx, `${Math.round(g.topDistance)} mm pins`, midPinX, Math.max(11, midPinY - 11), p.wall, p.muted)

  if (paperLayout) {
    const [paperCx, paperBotY] = toScreen(
      g.offsetX + paperLayout.paperLeft + paperLayout.paperWidth / 2,
      g.offsetY + paperLayout.paperTop + paperLayout.paperHeight,
    )
    drawBadge(
      ctx,
      `Paper ${formatPaperSize(paperLayout.paper, unit)}`,
      paperCx,
      Math.min(h - 10, paperBotY + 11),
      p.plaster,
      p.ink,
      p.line,
    )

    const [drawCx, drawTopY] = toScreen(
      g.offsetX + paperLayout.canvasLeft + paperLayout.canvasWidth / 2,
      g.offsetY + paperLayout.canvasTop,
    )
    drawBadge(
      ctx,
      `Draw ${formatDimensions(paperLayout.canvasWidth, paperLayout.canvasHeight, unit)}`,
      drawCx,
      Math.max(28, drawTopY - 10),
      p.paper,
      p.marker,
      p.marker,
    )
  } else if (snap.loadedBounds) {
    const b = snap.loadedBounds
    const [drawCx, drawTopY] = toScreen(g.offsetX + (b.minX + b.maxX) / 2, g.offsetY + b.minY)
    drawBadge(
      ctx,
      `Draw ${Math.round(b.maxX - b.minX)} × ${Math.round(b.maxY - b.minY)} mm`,
      drawCx,
      Math.max(28, drawTopY - 10),
      p.paper,
      p.marker,
      p.marker,
    )
  }
}

/** Reusable live Virtual Bot canvas with telemetry, speed selector, and clear-ink control. */
export function VirtualBotViewport({
  paperLayout,
  wallColor = null,
  heightClass = 'h-56',
  showHeader = false,
}: {
  paperLayout: PaperLayout | null
  wallColor?: string | null
  heightClass?: string
  showHeader?: boolean
}) {
  const snap = useSyncExternalStore(virtualBot.subscribe, virtualBot.getSnapshot)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!canvasRef.current) return
    renderVirtualWall(canvasRef.current, snap, paperLayout, wallColor)
  }, [snap, paperLayout, wallColor, heightClass])

  useEffect(() => {
    if (!canvasRef.current || typeof ResizeObserver === 'undefined') return
    const el = canvasRef.current
    const redraw = () => renderVirtualWall(el, virtualBot.getSnapshot(), paperLayout, wallColor)
    const ro = new ResizeObserver(redraw)
    ro.observe(el)
    const theme = window.matchMedia('(prefers-color-scheme: dark)')
    theme.addEventListener('change', redraw)
    return () => {
      ro.disconnect()
      theme.removeEventListener('change', redraw)
    }
  }, [paperLayout, wallColor])

  const tiltDeg = (snap.gamma * 180) / Math.PI
  const statusColor =
    snap.paused
      ? 'bg-caution'
      : snap.moving || snap.drawing || snap.tracing
        ? 'bg-marker animate-pulse'
        : 'bg-ok'
  const activityText =
    snap.activity === 'drawing' ? `Drawing ${snap.progress}%` : ACTIVITY_LABELS[snap.activity]

  return (
    <div className="flex flex-col rounded-control border border-line bg-plaster overflow-hidden">
      {showHeader && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line bg-well/70 text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${statusColor}`} />
            <span className="font-semibold text-ink whitespace-nowrap">Virtual Bot</span>
            <span className="text-muted truncate tabular-nums">· {activityText}</span>
          </div>
          <span className="font-mono text-[11px] text-muted tabular-nums">
            load {snap.leftLoad.toFixed(2)}× / {snap.rightLoad.toFixed(2)}×
          </span>
        </div>
      )}

      {/* Live wall canvas */}
      <div className={`${heightClass} w-full`}>
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>

      {/* Footer telemetry & controls */}
      <div className="px-3 py-2 border-t border-line bg-well/60 space-y-1.5 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono tabular-nums text-muted">
          <span>
            x <strong className="text-ink">{snap.x.toFixed(1)}</strong> y{' '}
            <strong className="text-ink">{snap.y.toFixed(1)}</strong> mm
          </span>
          <span>
            tilt <strong className="text-ink">{tiltDeg.toFixed(1)}°</strong>
          </span>
          <span className="inline-flex items-center gap-1">
            <span
              className="w-2 h-2 rounded-full border border-ink/40"
              style={{
                backgroundColor:
                  snap.penDown ? snap.penColor : snap.penPosition === 'insert' ? 'rgb(var(--caution))' : 'transparent',
              }}
            />
            <strong className="text-ink">Pen {snap.penPosition}</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1">
            <span className="text-muted">Sim speed</span>
            <div className="inline-flex rounded border border-line bg-plaster p-0.5">
              {SPEED_OPTIONS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  onClick={() => virtualBot.setSpeedMultiplier(spd)}
                  className={`px-1.5 py-0.5 rounded text-[11px] font-mono tabular-nums transition-colors ${
                    snap.speedMultiplier === spd ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                  }`}
                >
                  {formatSimSpeed(spd)}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => virtualBot.clearInk()}
            disabled={snap.inkStrokes.length === 0}
            className="px-2 py-0.5 rounded border border-line bg-plaster text-ink hover:border-marker disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Clear ink
          </button>
        </div>
      </div>
    </div>
  )
}

export function VirtualBotPanel({ paperLayout, wallColor = null }: Props) {
  const snap = useSyncExternalStore(virtualBot.subscribe, virtualBot.getSnapshot)
  const [open, setOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1024 : false))
  const [expanded, setExpanded] = useState(false)

  const statusColor =
    snap.paused
      ? 'bg-caution'
      : snap.moving || snap.drawing || snap.tracing
        ? 'bg-marker animate-pulse'
        : 'bg-ok'

  const activityText =
    snap.activity === 'drawing' ? `Drawing ${snap.progress}%` : ACTIVITY_LABELS[snap.activity]

  if (!open) {
    return (
      <div className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 z-30">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex min-h-9 items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium border bg-plaster border-line text-ink shadow-md hover:border-marker transition-colors"
        >
          <span className={`w-2 h-2 rounded-full ${statusColor}`} />
          <span>Virtual Bot</span>
          <span className="text-muted tabular-nums">{activityText}</span>
        </button>
      </div>
    )
  }

  return (
    <aside
      aria-label="Virtual Mural bot simulator"
      className={`fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-3 z-30 flex flex-col rounded-panel border border-line bg-plaster/95 backdrop-blur shadow-xl overflow-hidden transition-[width] duration-150 ${
        expanded ? 'w-[min(740px,calc(100vw-1.5rem))]' : 'w-[min(380px,calc(100vw-1.5rem))]'
      }`}
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-line bg-well/70 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`w-2 h-2 rounded-full shrink-0 ${statusColor}`} />
          <span className="font-semibold text-ink whitespace-nowrap">Virtual Bot</span>
          <span className="text-muted truncate tabular-nums">{activityText}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            className="min-h-8 px-2.5 py-1 rounded-control border border-line bg-plaster text-xs text-ink hover:border-marker"
            title={expanded ? 'Compact view' : 'Larger view'}
          >
            {expanded ? 'Compact' : 'Expand'}
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="min-h-8 px-2.5 py-1 rounded-control border border-line bg-plaster text-xs text-muted hover:text-ink"
            title="Minimize virtual bot"
          >
            Hide
          </button>
        </div>
      </div>

      <VirtualBotViewport
        paperLayout={paperLayout}
        wallColor={wallColor}
        heightClass={expanded ? 'h-[min(60vh,32rem)]' : 'h-56'}
      />
    </aside>
  )
}
