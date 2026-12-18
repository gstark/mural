import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { isMockMode } from '../api'
import type { LibraryMeta, LibrarySaveRequest } from '../library'
import type { BackendState, RenderLayer, RenderProgress, RenderResult } from '../types'
import type { SvgState } from '../svgControl'
import { getRenderedHeight } from '../svgControl'
import { getRasterPreviewDataUrl, getRasterRenderedHeight, type RasterImageState } from '../rasterControl'
import type { RendererDefinition, RendererParam, RendererParamLeaf, RendererParamValue } from '../renderers/index'
import { normalizeZigZagParams } from '../renderers/rasterZigZag'
import { useWorkerRenderer } from '../hooks/useWorkerRenderer'
import { formatDuration, savedDrawSpeed, useDrawingWork } from '../hooks/useDrawingTime'
import { drawingSeconds } from '../simulation/timeline'
import { Card } from '../components/Card'
import { Slider } from '../components/Slider'
import { UndoControls } from '../components/UndoControls'
import { Button } from '../components/Button'
import { DrawingSimulation } from '../components/DrawingSimulation'
import { buildStitchedMultiPassSimulation } from '../multiPass'
import { ZigZagOptimize } from '../components/ZigZagOptimize'
import { CopperplateOptimize } from '../components/CopperplateOptimize'
import { RenderProgressView } from '../components/RenderProgressView'
import { CommandPreviewCanvas } from '../components/CommandPreviewCanvas'
import { Disclosure } from '../components/Disclosure'
import { PenKitPanel } from '../components/PenKitPanel'
import { SegmentedControl } from '../components/SegmentedControl'
import { Spinner } from '../components/Spinner'
import { useWallColor } from '../hooks/useWallColor'
import { applyPaperCanvasToCommands, loadSavedPaperUnit, type PaperLayout } from '../paper'
import { drawBadgeLabel, DrawPillBadge, paperBadgeLabel, PaperPillBadge } from '../components/PaperSizeBadges'
import {
  DEFAULT_INK_COLOR,
  MAX_PEN_WIDTH_MM,
  MIN_PEN_WIDTH_MM,
  PEN_STYLE_OPTIONS,
  PEN_STYLE_PRESETS,
  PEN_WIDTH_STEP_MM,
  SURFACE_OPTIONS,
  formatPenSpec,
  loadSavedPenSpec,
  normalizePenSpec,
  savePenSpec,
  type PenSpec,
  type PenStyle,
  type SurfaceAbsorbency,
} from '../penWidth'
import {
  QUICK_INK_SWATCHES,
  clonePenKitConfig,
  enabledKitPenSpecs,
  normalizePenKitConfig,
  previewPenKit,
  savePenKit,
  type PenKitConfig,
} from '../penKit'

const TONE_PARAM_IDS = new Set(['brightness', 'contrast', 'blackPoint', 'whitePoint', 'gamma'])
const ADVANCED_PARAM_IDS = new Set([
  'angle',
  'backgroundAngleDeg',
  'whiteLiftThreshold',
  'liftOnBackground',
  'continuousPath',
  'matchTones',
  'protectHighlights',
  'plateBorder',
])

function leavesOf(param: RendererParam): RendererParamLeaf[] {
  return param.type === 'row' ? param.items : [param]
}

function splitRendererParams(all: RendererParam[]): {
  primary: RendererParam[]
  tone: RendererParam[]
  advanced: RendererParam[]
} {
  const primary: RendererParam[] = []
  const tone: RendererParam[] = []
  const advanced: RendererParam[] = []
  for (const param of all) {
    const ids = leavesOf(param).map((item) => item.id)
    if (ids.every((id) => TONE_PARAM_IDS.has(id))) {
      tone.push(param)
    } else if (ids.every((id) => ADVANCED_PARAM_IDS.has(id))) {
      advanced.push(param)
    } else {
      primary.push(param)
    }
  }
  return { primary, tone, advanced }
}

function countModifiedParams(group: RendererParam[], params: Record<string, RendererParamValue>): number {
  let count = 0
  for (const param of group) {
    for (const leaf of leavesOf(param)) {
      if (params[leaf.id] !== leaf.default) count++
    }
  }
  return count
}

const PREVIEW_STEP: RenderProgress = { label: 'Rendering physical preview', step: 0, steps: 0, fraction: null }

const hatchStyle: React.CSSProperties = {
  backgroundColor: 'rgb(var(--well))',
  backgroundImage: [
    'repeating-linear-gradient(45deg, rgb(var(--line) / 0.55) 0 1px, transparent 1px, transparent 50%)',
    'repeating-linear-gradient(-45deg, rgb(var(--line) / 0.55) 0 1px, transparent 1px, transparent 50%)',
  ].join(', '),
  backgroundSize: '8px 8px',
}

const fmtMm = (v: number) => `${Math.round(v)} mm`

const dimLineClass = 'absolute border-dashed border-line pointer-events-none z-10'

function DimLabel({ left, top, centerY = true, children }: {
  left: string
  top: string
  centerY?: boolean
  children: React.ReactNode
}) {
  return (
    <span
      className={`absolute -translate-x-1/2 ${centerY ? '-translate-y-1/2' : ''} text-[10px] leading-none px-1 py-0.5 rounded bg-plaster/80 text-ink whitespace-nowrap tabular-nums pointer-events-none z-20`}
      style={{ left, top }}
    >
      {children}
    </span>
  )
}

interface Props {
  state: BackendState
  svgState?: SvgState
  imageState?: RasterImageState
  renderer: RendererDefinition
  /** All compatible drawing styles for this input type, enabling inline switching. */
  availableRenderers?: RendererDefinition[]
  onChangeRenderer?: (renderer: RendererDefinition) => void
  onAccept: (commands: string, library: LibrarySaveRequest) => void
  /** Name of the library entry being edited, or null for a new drawing */
  editingName: string | null
  libraryEntry: LibraryMeta | null
  /** Renders with the current settings and accepts at once, without the editor */
  autoAccept?: boolean
  /** Active paper layout when in Paper mode (null in Full wall mode). */
  paperLayout?: PaperLayout | null
  onBack: () => void
}

function defaultParams(renderer: RendererDefinition): Record<string, RendererParamValue> {
  const p: Record<string, RendererParamValue> = {}
  for (const param of renderer.params) {
    if (param.type === 'row') {
      for (const item of param.items) p[item.id] = item.default
    } else {
      p[param.id] = param.default
    }
  }
  return p
}

function LockToggle({
  label,
  locked,
  onToggle,
}: {
  label: string
  locked: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onToggle()
      }}
      aria-pressed={locked}
      aria-label={locked ? `Unlock ${label} for optimizer` : `Lock ${label} for optimizer`}
      title={locked ? 'Locked — Auto-optimize will keep this value' : 'Lock this setting so Auto-optimize cannot change it'}
      className={`inline-flex items-center justify-center w-6 h-6 rounded border shrink-0 transition-colors ${
        locked
          ? 'border-marker bg-marker/10 text-marker'
          : 'border-transparent text-muted/60 hover:text-ink hover:border-line'
      }`}
    >
      {locked ? (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="7.5" width="9" height="6.5" rx="1.5" />
          <path d="M5.5 7.5V5.2a2.5 2.5 0 0 1 5 0v2.3" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="7.5" width="9" height="6.5" rx="1.5" />
          <path d="M5.5 7.5V5.2a2.5 2.5 0 0 1 4.8-1" />
        </svg>
      )}
    </button>
  )
}

function renderLeaf(
  param: RendererParamLeaf,
  params: Record<string, RendererParamValue>,
  onChange: (id: string, value: RendererParamValue) => void,
  lockOptions?: { lockedIds: ReadonlySet<string>; onToggleLock: (id: string) => void },
) {
  const locked = lockOptions ? lockOptions.lockedIds.has(param.id) : false
  const lockButton = lockOptions ? (
    <LockToggle
      label={param.label}
      locked={locked}
      onToggle={() => lockOptions.onToggleLock(param.id)}
    />
  ) : undefined

  if (param.type === 'slider') {
    const disabled = param.disabledWhen ? params[param.disabledWhen.id] === param.disabledWhen.value : false
    return (
      <Slider
        id={param.id}
        label={param.label}
        min={param.min}
        max={param.max}
        step={param.step}
        value={Number(params[param.id] ?? param.default)}
        onChange={(v) => onChange(param.id, v)}
        commitOnRelease
        disabled={disabled}
        labelAdornment={lockButton}
      />
    )
  }
  if (param.type === 'checkbox') {
    const disabled = param.disabledWhen ? params[param.disabledWhen.id] === param.disabledWhen.value : false
    return (
      <div className={`flex items-center gap-1.5 ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
        {lockButton}
        <label className="flex items-center gap-2 cursor-pointer min-w-0">
          <input
            type="checkbox"
            checked={Boolean(params[param.id] ?? param.default)}
            onChange={(e) => onChange(param.id, e.target.checked)}
            disabled={disabled}
            className="w-4 h-4 rounded accent-marker shrink-0"
          />
          <span className="text-sm text-ink leading-tight">{param.label}</span>
        </label>
      </div>
    )
  }
  if (param.type === 'select') {
    return (
      <div className="space-y-1">
        <div className="flex items-center gap-1.5">
          {lockButton}
          <label className="text-sm text-muted">{param.label}</label>
        </div>
        <select
          value={String(params[param.id] ?? param.default)}
          onChange={(e) => onChange(param.id, e.target.value)}
          className="w-full bg-well border border-line text-ink rounded-control px-4 py-2 focus:outline-none focus:ring-2 focus:ring-marker"
        >
          {param.options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
    )
  }
  return null
}

interface PreviewSnapshot {
  params: Record<string, RendererParamValue>
  penSpec: PenSpec
  penKit: PenKitConfig
}

const MAX_UNDO_HISTORY = 50

export function DrawingPreviewScreen({
  state,
  svgState,
  imageState,
  renderer,
  availableRenderers,
  onChangeRenderer,
  onAccept,
  onBack,
  editingName,
  libraryEntry,
  autoAccept = false,
  paperLayout = null,
}: Props) {
  const [saveToLibrary, setSaveToLibrary] = useState(!autoAccept)
  const [params, setParams] = useState<Record<string, RendererParamValue>>(() => {
    const defaults = defaultParams(renderer)
    try {
      const saved = localStorage.getItem(`muralParams_${renderer.id}`)
      if (saved) {
        const parsed = JSON.parse(saved) as Record<string, RendererParamValue>
        // Migrate legacy zig-zag params (e.g. amplitude in mm) BEFORE merging defaults so default
        // maxAmplitudeRatio does not shadow a legacy amplitude setting.
        return renderer.id === 'rasterZigZag'
          ? { ...defaults, ...normalizeZigZagParams(parsed) }
          : { ...defaults, ...parsed }
      }
    } catch {}
    return defaults
  })
  const { render, adoptResult, isRendering, progress, result, error: renderError } = useWorkerRenderer()

  const [previewState, setPreviewState] = useState<{ url: string | null; forCommands: string[] | null }>({
    url: null,
    forCommands: null,
  })
  const [previewErrorState, setPreviewErrorState] = useState<{ error: string | null; forCommands: string[] | null }>({
    error: null,
    forCommands: null,
  })
  const previewUrl = previewState.url
  const [previewBusy, setPreviewBusy] = useState(false)
  const [sourceCompareUrl, setSourceCompareUrl] = useState<string | null>(null)
  const [busySince, setBusySince] = useState(Date.now)
  const [showContext, setShowContext] = useState(false)
  const [penSpec, setPenSpec] = useState<PenSpec>(loadSavedPenSpec)
  const [penKit, setPreviewKit] = useState(() => previewPenKit(libraryEntry))
  const [undoStack, setUndoStack] = useState<PreviewSnapshot[]>([])
  const [redoStack, setRedoStack] = useState<PreviewSnapshot[]>([])
  const [commandsText, setCommandsText] = useState<string | null>(null)
  const [simulating, setSimulating] = useState(false)
  const [optimizing, setOptimizing] = useState(false)
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(true)
  const [showLocks, setShowLocks] = useState(false)
  const isCopperplate = renderer.id === 'copperplateFlow'
  const timeLimitKey = isCopperplate ? 'muralCopperplateTimeLimitMin' : 'muralTimeLimitMin'
  const unlimitedKey = isCopperplate ? 'muralCopperplateTimeLimitUnlimited' : 'muralTimeLimitUnlimited'
  const timeLimitMax = 1440
  const timeLimitMinBound = 15
  const timeLimitStep = 15
  const [timeLimitMin, setTimeLimitMin] = useState<number>(() => {
    const raw = localStorage.getItem(timeLimitKey)
    const parsed = raw ? parseInt(raw, 10) : (isCopperplate ? 240 : 60)
    return Number.isFinite(parsed) && parsed >= timeLimitMinBound && parsed <= timeLimitMax
      ? parsed
      : (isCopperplate ? 240 : 60)
  })
  const [unlimitedTime, setUnlimitedTime] = useState<boolean>(() => {
    const raw = localStorage.getItem(unlimitedKey)
    if (raw === null) return true
    return raw === 'true'
  })
  useEffect(() => {
    localStorage.setItem(timeLimitKey, String(timeLimitMin))
  }, [timeLimitKey, timeLimitMin])
  useEffect(() => {
    localStorage.setItem(unlimitedKey, String(unlimitedTime))
  }, [unlimitedKey, unlimitedTime])
  const supportsOptimize = renderer.id === 'rasterZigZag' || renderer.id === 'copperplateFlow'
  const [lockedIds, setLockedIds] = useState<Set<string>>(() => {
    if (!supportsOptimize) return new Set()
    try {
      const raw = localStorage.getItem(`muralParamLocks_${renderer.id}`)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) return new Set(parsed.filter((v): v is string => typeof v === 'string'))
      }
    } catch {}
    return new Set()
  })

  const handleToggleLock = useCallback((id: string) => {
    setLockedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      try {
        localStorage.setItem(`muralParamLocks_${renderer.id}`, JSON.stringify([...next]))
      } catch {}
      return next
    })
  }, [renderer.id])

  const handleUnlockAll = useCallback(() => {
    setLockedIds(new Set())
    try {
      localStorage.removeItem(`muralParamLocks_${renderer.id}`)
    } catch {}
  }, [renderer.id])

  const penWidthMm = penSpec.tipWidthMm
  const previewWidth = paperLayout
    ? paperLayout.canvasWidth
    : (svgState?.width ?? imageState?.width ?? state.safeWidth ?? 1000)
  const previewHeight = paperLayout
    ? paperLayout.canvasHeight
    : svgState
      ? getRenderedHeight(svgState)
      : imageState ? getRasterRenderedHeight(imageState) : 1000

  // Transformed source preview URL for side-by-side / toggle comparison.
  useEffect(() => {
    if (!imageState) {
      setSourceCompareUrl(null)
      return
    }
    let revokedUrl: string | null = null
    let cancelled = false
    void getRasterPreviewDataUrl(imageState).then((url) => {
      if (cancelled) {
        URL.revokeObjectURL(url)
      } else {
        revokedUrl = url
        setSourceCompareUrl(url)
      }
    })
    return () => {
      cancelled = true
      if (revokedUrl) URL.revokeObjectURL(revokedUrl)
    }
  }, [imageState])

  // Context-view geometry (only valid when topDistance is known)
  const topDist = (state.topDistance && state.topDistance > 0) ? state.topDistance : null
  const wallColor = useWallColor(topDist)
  const wallStyle = wallColor ? { backgroundColor: wallColor } : undefined
  const ctxBoxX = paperLayout
    ? paperLayout.minSafeX + paperLayout.paperLeft
    : topDist ? topDist * state.safeXFraction : 0
  const ctxBoxY = paperLayout
    ? paperLayout.minSafeY + paperLayout.paperTop
    : topDist ? topDist * state.safeYFraction : 0
  const ctxBoxW = paperLayout ? paperLayout.paperWidth : previewWidth
  const ctxBoxH = paperLayout ? paperLayout.paperHeight : previewHeight
  const ctxCanvasX = paperLayout ? paperLayout.minSafeX + paperLayout.canvasLeft : ctxBoxX
  const ctxCanvasY = paperLayout ? paperLayout.minSafeY + paperLayout.canvasTop : ctxBoxY
  const ctxCanvasW = paperLayout ? paperLayout.canvasWidth : previewWidth
  const ctxCanvasH = paperLayout ? paperLayout.canvasHeight : previewHeight
  const ctxOffsetX = ctxBoxX
  const ctxOffsetY = ctxBoxY
  const paperUnit = useMemo(loadSavedPaperUnit, [])
  const ctxPaperPadBottom = paperLayout ? Math.max(85, (topDist ?? 1000) * 0.085) : 0
  const ctxTotalH = Math.max(ctxBoxY + ctxBoxH + ctxPaperPadBottom, ctxCanvasY + previewHeight)
  const ctxBoxLeftPct = topDist ? (ctxBoxX / topDist) * 100 : 0
  const ctxBoxTopPct = topDist ? (ctxBoxY / ctxTotalH) * 100 : 0
  const ctxBoxWidthPct = topDist ? (ctxBoxW / topDist) * 100 : 100
  const ctxBoxHeightPct = topDist ? (ctxBoxH / ctxTotalH) * 100 : 100
  const ctxDrawingLeftPct  = topDist ? (ctxCanvasX / topDist) * 100 : 0
  const ctxDrawingTopPct   = topDist ? (ctxCanvasY / ctxTotalH) * 100 : 0
  const ctxDrawingWidthPct = topDist ? (ctxCanvasW / topDist) * 100 : 100
  const ctxDrawingHeightPct = topDist ? (ctxCanvasH / ctxTotalH) * 100 : 100
  const ctxLeftGapXPct  = ctxBoxLeftPct / 2
  const ctxRightGapXPct = ctxBoxLeftPct + ctxBoxWidthPct + Math.max(0, 100 - (ctxBoxLeftPct + ctxBoxWidthPct)) / 2
  const ctxMidYPct      = ctxBoxTopPct + ctxBoxHeightPct / 2

  const contextActive = showContext && !!topDist

  // Trigger initial render
  useEffect(() => {
    triggerRender(params, penSpec, penKit)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    localStorage.setItem(`muralParams_${renderer.id}`, JSON.stringify(params))
  }, [params, renderer.id])

  useEffect(() => {
    savePenSpec(penSpec)
  }, [penSpec])

  // Opening a library drawing must not replace the user's kit.
  function setPenKit(next: PenKitConfig) {
    setPreviewKit(next)
    savePenKit(next)
  }

  // Translate local paper commands into wall coordinates so drawing time and path simulation
  // measure the true belt loads at the paper's vertical drop. For multi-pass drawings, stitch
  // all passes with a pen-up return to wall home between passes and keep the true translated
  // header height + per-pass color/width segments for the simulation.
  const wallSimulation = useMemo(() => {
    if (!result) return null
    if (result.layers && result.layers.length > 1) {
      const wallHomeX = paperLayout ? paperLayout.safeWidth / 2 : (state.homeX ?? 0)
      const wallHomeY = paperLayout ? 0 : (state.homeY ?? 0)
      const fallbackHeight = paperLayout ? paperLayout.canvasTop + paperLayout.canvasHeight : previewHeight
      return buildStitchedMultiPassSimulation(
        result.layers,
        wallHomeX,
        wallHomeY,
        fallbackHeight,
        paperLayout ? (raw) => applyPaperCanvasToCommands(raw, paperLayout) : undefined,
      )
    }
    const commands = paperLayout
      ? applyPaperCanvasToCommands(result.commands.join('\n'), paperLayout).split('\n')
      : result.commands
    return { commands, passSegments: null }
  }, [result, paperLayout, state.homeX, state.homeY, previewHeight])

  const wallCommands = wallSimulation?.commands ?? null

  const drawingWork = useDrawingWork(wallCommands, state)
  const drawSpeed = savedDrawSpeed()
  const drawingSec = useMemo(() => (drawingWork ? drawingSeconds(drawingWork, drawSpeed) : null), [drawingWork, drawSpeed])

  const previewReadyForResult = result !== null && previewState.forCommands === result.commands && previewState.url !== null
  const previewErrorForResult = result !== null && previewErrorState.forCommands === result.commands ? previewErrorState.error : null
  // When autoAccept is true (Quick Draw), CommandPreviewCanvas is not mounted and no thumbnail is saved.
  // When a preview error occurs, never deadlock busy/Accept — allow accepting valid commands without a thumbnail.
  const waitingForPreview = !autoAccept && result !== null && !previewReadyForResult && previewErrorForResult === null
  const busy = isRendering || previewBusy || optimizing || waitingForPreview

  useEffect(() => {
    if (!result) {
      setCommandsText(null)
      return
    }
    setCommandsText(result.commands.join('\n'))
  }, [result])

  // Compute the exact final upload payload size (including Paper-mode coordinate translation & clipping)
  // so RAM/storage limits are checked against what will actually be uploaded.
  // For multi-pass drawings, each pass uploads independently so check the largest pass.
  const finalUploadBytes = useMemo(() => {
    if (result?.layers && result.layers.length > 0) {
      let maxBytes = 0
      for (const layer of result.layers) {
        const raw = layer.commands.join('\n')
        const uploadText = paperLayout ? applyPaperCanvasToCommands(raw, paperLayout) : raw
        const size = new Blob([uploadText]).size
        if (size > maxBytes) maxBytes = size
      }
      return maxBytes
    }
    if (commandsText === null) return null
    const uploadText = paperLayout ? applyPaperCanvasToCommands(commandsText, paperLayout) : commandsText
    return new Blob([uploadText]).size
  }, [commandsText, result?.layers, paperLayout])
  const commandsKb = finalUploadBytes === null ? null : Math.round(finalUploadBytes / 1024)
  const maxStorageBytes = (state.freeKb ?? 2600) * 1024
  const exceedsStorage = Boolean(result?.exceedsByteLimit) || (finalUploadBytes !== null && finalUploadBytes > maxStorageBytes)

  function pushUndoSnapshot(snapshot: PreviewSnapshot) {
    setUndoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_HISTORY - 1)),
      {
        params: { ...snapshot.params },
        penSpec: { ...snapshot.penSpec },
        penKit: clonePenKitConfig(snapshot.penKit),
      },
    ])
    setRedoStack([])
  }

  function triggerRender(p: Record<string, RendererParamValue>, nextPen = penSpec, nextKit = penKit) {
    setBusySince(Date.now())
    render(renderer, { svgState, imageState }, p, nextPen.tipWidthMm, state, nextPen, paperLayout, nextKit)
  }

  function updatePenSpec(next: PenSpec, rerenderOnColorOnly = false) {
    const clean = normalizePenSpec(next)
    const geometryChanged =
      clean.style !== penSpec.style ||
      clean.tipWidthMm !== penSpec.tipWidthMm ||
      clean.minorWidthMm !== penSpec.minorWidthMm ||
      clean.nibAngleDeg !== penSpec.nibAngleDeg ||
      clean.surface !== penSpec.surface
    pushUndoSnapshot({ params, penSpec, penKit })
    setBusySince(Date.now())
    setPenSpec(clean)
    if (renderer.usesPenWidth && (geometryChanged || rerenderOnColorOnly)) {
      triggerRender(params, clean, penKit)
    }
  }

  function handlePenKitChange(next: PenKitConfig) {
    const clean = normalizePenKitConfig(next)
    pushUndoSnapshot({ params, penSpec, penKit })
    setPenKit(clean)
    if (renderer.supportsMultiPen) {
      triggerRender(params, penSpec, clean)
    }
  }

  function handlePenStyleChange(style: PenStyle) {
    const presets = PEN_STYLE_PRESETS[style]
    const keepCurrent =
      penSpec.tipWidthMm >= presets[0] && penSpec.tipWidthMm <= presets[presets.length - 1]
    const nextWidth = keepCurrent ? penSpec.tipWidthMm : presets[Math.floor(presets.length / 2)]
    updatePenSpec({
      ...penSpec,
      style,
      tipWidthMm: nextWidth,
    })
  }

  function handlePenWidthChange(mm: number) {
    updatePenSpec({ ...penSpec, tipWidthMm: mm })
  }

  function handleSurfaceChange(surface: SurfaceAbsorbency) {
    updatePenSpec({ ...penSpec, surface })
  }

  function handleOptimized(
    found: Record<string, RendererParamValue>,
    optimizedResult?: RenderResult,
    penKitUpdates?: Partial<PenKitConfig>,
  ) {
    const clean = renderer.id === 'rasterZigZag' ? normalizeZigZagParams(found) : found
    const nextKit = penKitUpdates ? normalizePenKitConfig({ ...penKit, ...penKitUpdates }) : penKit
    pushUndoSnapshot({ params, penSpec, penKit })
    setParams(clean)
    if (penKitUpdates) setPenKit(nextKit)
    if (optimizedResult) {
      adoptResult(optimizedResult)
    } else {
      triggerRender(clean, penSpec, nextKit)
    }
  }

  function handleParamChange(id: string, value: RendererParamValue) {
    if (params[id] === value) return
    pushUndoSnapshot({ params, penSpec, penKit })
    const newParams = { ...params, [id]: value }
    setParams(newParams)
    triggerRender(newParams, penSpec, penKit)
  }

  function handleUndo() {
    if (optimizing || undoStack.length === 0) return
    const previous = undoStack[undoStack.length - 1]
    setUndoStack((prev) => prev.slice(0, -1))
    setRedoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_HISTORY - 1)),
      { params: { ...params }, penSpec: { ...penSpec }, penKit: clonePenKitConfig(penKit) },
    ])
    setParams(previous.params)
    setPenSpec(previous.penSpec)
    setPenKit(previous.penKit)
    triggerRender(previous.params, previous.penSpec, previous.penKit)
  }

  function handleRedo() {
    if (optimizing || redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setRedoStack((prev) => prev.slice(0, -1))
    setUndoStack((prev) => [
      ...prev.slice(-(MAX_UNDO_HISTORY - 1)),
      { params: { ...params }, penSpec: { ...penSpec }, penKit: clonePenKitConfig(penKit) },
    ])
    setParams(next.params)
    setPenSpec(next.penSpec)
    setPenKit(next.penKit)
    triggerRender(next.params, next.penSpec, next.penKit)
  }

  const undoRef = useRef(handleUndo)
  undoRef.current = handleUndo
  const redoRef = useRef(handleRedo)
  redoRef.current = handleRedo

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'text'))) {
        return
      }
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undoRef.current()
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault()
        redoRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function handleDownloadCommands() {
    if (!commandsText) return
    const text = paperLayout ? applyPaperCanvasToCommands(commandsText, paperLayout) : commandsText
    const blob = new Blob([text], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${editingName ? editingName.replace(/[^a-z0-9_-]+/gi, '-') : renderer.id}-commands.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  function handleDownloadLayer(layer: RenderLayer) {
    const raw = layer.commands.join('\n')
    const text = paperLayout ? applyPaperCanvasToCommands(raw, paperLayout) : raw
    const blob = new Blob([text], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const base = editingName ? editingName.replace(/[^a-z0-9_-]+/gi, '-') : renderer.id
    const penSlug = (layer.pen.name ?? layer.pen.style).replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()
    a.href = url
    a.download = `${base}-pass${layer.passIndex + 1}-${penSlug}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  const isMultiPenActive = Boolean(renderer.supportsMultiPen && penKit.multiPenEnabled)

  function handleAccept() {
    if (!result || !commandsText || exceedsStorage) return
    onAccept(commandsText, {
      save: saveToLibrary && !state.commandsInRam,
      previewDataUrl: previewReadyForResult ? previewUrl : null,
      rendererId: renderer.id,
      params,
      penWidthMm,
      penSpec,
      penKit: isMultiPenActive ? penKit : undefined,
      layers: result.layers && result.layers.length > 1 ? result.layers : undefined,
    })
  }

  const accepted = useRef(false)
  useEffect(() => {
    if (autoAccept && result && commandsText && !isRendering && !exceedsStorage && !accepted.current) {
      accepted.current = true
      handleAccept()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoAccept, result, commandsText, isRendering, exceedsStorage])

  function handleReset() {
    const defaults = defaultParams(renderer)
    pushUndoSnapshot({ params, penSpec, penKit })
    setParams(defaults)
    triggerRender(defaults, penSpec, penKit)
  }

  const handlePreviewDataUrl = useCallback((url: string | null, forCommands: string[] | null) => {
    setPreviewState({ url, forCommands })
  }, [])
  const handlePreviewBusy = useCallback((b: boolean) => setPreviewBusy(b), [])
  const handlePreviewError = useCallback((error: string | null, forCommands: string[] | null) => {
    setPreviewErrorState({ error, forCommands })
  }, [])

  const contextPaperStyle: React.CSSProperties = {
    position: 'absolute',
    left:   `${ctxBoxLeftPct}%`,
    top:    `${ctxBoxTopPct}%`,
    width:  `${ctxBoxWidthPct}%`,
    height: `${ctxBoxHeightPct}%`,
  }

  const contextDrawingStyle: React.CSSProperties = {
    position: 'absolute',
    left:   `${ctxDrawingLeftPct}%`,
    top:    `${ctxDrawingTopPct}%`,
    width:  `${ctxDrawingWidthPct}%`,
    height: `${ctxDrawingHeightPct}%`,
  }

  if (autoAccept) {
    return (
      <Card title="Preparing the drawing" subtitle="Mural renders it with the saved settings, then sends it.">
        {renderError ? (
          <p className="text-sm text-caution" role="alert">
            Render failed: {renderError}
          </p>
        ) : exceedsStorage ? (
          <p className="text-sm text-caution" role="alert">
            This drawing ({commandsKb} KB) exceeds available device storage ({state.freeKb ?? 2600} KB). Open Edit settings to adjust it.
          </p>
        ) : (
          <RenderProgressView progress={isRendering ? progress : PREVIEW_STEP} since={busySince} />
        )}
        <Button variant="secondary" onClick={onBack}>
          {renderError || exceedsStorage ? 'Back' : 'Cancel'}
        </Button>
      </Card>
    )
  }

  const stylePresets = PEN_STYLE_PRESETS[penSpec.style]
  const activeStyleMeta = PEN_STYLE_OPTIONS.find((o) => o.value === penSpec.style)
  const hasMultiLayers = Boolean(result?.layers && result.layers.length > 0)
  const { primary: primaryParams, tone: toneParams, advanced: advancedParams } = useMemo(
    () => splitRendererParams(renderer.params),
    [renderer.params],
  )
  const toneModified = countModifiedParams(toneParams, params)
  const advancedModified = countModifiedParams(advancedParams, params)
  const surfaceLabel = SURFACE_OPTIONS.find((s) => s.value === penSpec.surface)?.label ?? penSpec.surface
  const penSummary = isMultiPenActive
    ? `${enabledKitPenSpecs(penKit, penSpec.surface).length}-pen kit (${surfaceLabel})`
    : `${formatPenSpec(penSpec)} (${surfaceLabel})`
  const timeLimitLabel = unlimitedTime
    ? 'Unlimited'
    : timeLimitMin >= 60
      ? `${Math.floor(timeLimitMin / 60)}h${timeLimitMin % 60 ? ` ${timeLimitMin % 60}m` : ''}`
      : `${timeLimitMin} min`
  const optimizerSummaryText =
    lockedIds.size > 0 ? `${timeLimitLabel}, ${lockedIds.size} locked` : timeLimitLabel
  const lockOptions =
    supportsOptimize && (showLocks || lockedIds.size > 0)
      ? { lockedIds, onToggleLock: handleToggleLock }
      : undefined

  function renderParamGroup(group: RendererParam[]) {
    return group.map((param, idx) => {
      if (param.type === 'row') {
        return (
          <div key={idx} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 2xl:grid-cols-2 gap-4">
            {param.items.map((item) => (
              <div key={item.id} className={item.type === 'checkbox' ? 'min-w-0 flex items-end pb-1' : 'min-w-0'}>
                {renderLeaf(item, params, handleParamChange, lockOptions)}
              </div>
            ))}
          </div>
        )
      }
      return (
        <div key={'id' in param ? param.id : idx}>
          {renderLeaf(param, params, handleParamChange, lockOptions)}
        </div>
      )
    })
  }

  const acceptDisabled = !result || !commandsText || busy || exceedsStorage

  return (
    <Card title={editingName ? `${editingName} (${renderer.label})` : `Drawing preview: ${renderer.label}`}>
      <div className="space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_420px] xl:grid-cols-[minmax(0,1fr)_480px] 2xl:grid-cols-[minmax(0,1fr)_540px] lg:gap-8 lg:items-start">
        {/* Preview column — sticky preview on phones (collapsible) and sticky column on desktop */}
        <div className="min-w-0 space-y-4 lg:sticky lg:top-16">
          <div className="sticky top-12 z-20 -mx-4 px-4 py-2 bg-plaster/95 backdrop-blur border-b border-line sm:-mx-6 sm:px-6 lg:static lg:mx-0 lg:px-0 lg:py-0 lg:bg-transparent lg:backdrop-blur-none lg:border-b-0">
            <div className="flex items-center justify-between gap-2 lg:hidden mb-1.5">
              <span className="text-xs font-medium text-muted">
                {busy ? 'Updating preview…' : 'Live preview'}
              </span>
              <button
                type="button"
                aria-expanded={mobilePreviewOpen}
                onClick={() => setMobilePreviewOpen((o) => !o)}
                className="min-h-8 px-2 text-xs font-medium text-marker hover:underline"
              >
                {mobilePreviewOpen ? 'Hide preview' : 'Show preview'}
              </button>
            </div>
            <div className={mobilePreviewOpen ? '' : 'hidden lg:block'}>
              <CommandPreviewCanvas
                commands={result?.commands ?? null}
                layers={result?.layers ?? null}
                widthMm={previewWidth}
                heightMm={previewHeight}
                penSpec={penSpec}
                wallColor={wallColor}
                sourceUrl={sourceCompareUrl}
                rendering={isRendering}
                contextActive={contextActive}
                onToggleContext={topDist ? () => setShowContext((v) => !v) : undefined}
                paperLayout={paperLayout}
                onPreviewDataUrl={handlePreviewDataUrl}
                onPreviewBusyChange={handlePreviewBusy}
                onPreviewError={handlePreviewError}
                onDownloadLayer={handleDownloadLayer}
                contextSlot={(url, pBusy, onEnlarge) =>
                  url ? (
                    <div
                      className={`absolute inset-0 flex items-center justify-center ${pBusy ? 'cursor-wait' : 'cursor-zoom-in'}`}
                      style={{ ...hatchStyle, containerType: 'size' }}
                      onClick={onEnlarge}
                    >
                      <div
                        className="relative"
                        style={{ aspectRatio: `${topDist} / ${ctxTotalH}`, width: `min(100cqw, calc(100cqh * ${topDist! / ctxTotalH}))`, ...wallStyle }}
                      >
                        {paperLayout && (
                          <div className="absolute bg-white border-[1.5px] border-ink/75 shadow-sm pointer-events-none" style={contextPaperStyle} />
                        )}
                        <div className="absolute overflow-hidden pointer-events-none" style={contextDrawingStyle}>
                          <img
                            src={url}
                            alt="Render preview in wall context"
                            className={`block w-full h-auto transition-opacity duration-150 ${pBusy ? 'opacity-40' : 'opacity-100'}`}
                          />
                        </div>
                        <div
                          className={`absolute border-[1.5px] border-dashed pointer-events-none z-10 ${
                            paperLayout ? 'border-marker' : 'border-line'
                          }`}
                          style={contextDrawingStyle}
                        />
                        {paperLayout && (
                          <>
                            <div
                              className={`absolute z-20 pointer-events-none -translate-x-1/2 ${
                                ctxDrawingTopPct - ctxBoxTopPct >= 6 ? '-translate-y-[calc(100%+3px)]' : 'translate-y-1'
                              }`}
                              style={{ left: `${ctxDrawingLeftPct + ctxDrawingWidthPct / 2}%`, top: `${ctxDrawingTopPct}%` }}
                            >
                              <DrawPillBadge label={drawBadgeLabel(paperLayout, paperUnit)} className="text-[10px] px-1.5 py-0.5" />
                            </div>
                            <div
                              className="absolute z-20 pointer-events-none -translate-x-1/2 translate-y-1"
                              style={{ left: `${ctxBoxLeftPct + ctxBoxWidthPct / 2}%`, top: `${ctxBoxTopPct + ctxBoxHeightPct}%` }}
                            >
                              <PaperPillBadge label={paperBadgeLabel(paperLayout, paperUnit)} className="text-[10px] px-1.5 py-0.5" />
                            </div>
                          </>
                        )}
                        <div className="absolute w-2.5 h-2.5 rounded-full bg-nail -translate-x-1/2 -translate-y-1/2" style={{ left: '0%', top: '0%' }} />
                        <div className="absolute w-2.5 h-2.5 rounded-full bg-nail translate-x-1/2 -translate-y-1/2" style={{ right: '0%', top: '0%' }} />
                        <div className={`${dimLineClass} border-t`} style={{ left: 0, right: 0, top: 0 }} />
                        <DimLabel left="50%" top="2px" centerY={false}>{fmtMm(topDist!)}</DimLabel>
                        <div className={`${dimLineClass} border-l`} style={{ left: `${ctxLeftGapXPct}%`, top: 0, height: `${ctxBoxTopPct}%` }} />
                        <DimLabel left={`min(${ctxLeftGapXPct}%, calc(50% - 60px))`} top={`max(${ctxBoxTopPct / 2}%, 8px)`}>{fmtMm(ctxOffsetY)}</DimLabel>
                        <div className={`${dimLineClass} border-t`} style={{ left: 0, width: `${ctxBoxLeftPct}%`, top: `${ctxMidYPct}%` }} />
                        <DimLabel left={`${ctxLeftGapXPct}%`} top={`${ctxMidYPct}%`}>{fmtMm(ctxOffsetX)}</DimLabel>
                        {!paperLayout && (
                          <>
                            <DimLabel left={`${ctxBoxLeftPct + ctxBoxWidthPct / 2}%`} top={`max(calc(${ctxBoxTopPct}% - 9px), 25px)`}>{fmtMm(ctxBoxW)}</DimLabel>
                            <div className={`${dimLineClass} border-l`} style={{ left: `${ctxRightGapXPct}%`, top: `${ctxBoxTopPct}%`, height: `${ctxBoxHeightPct}%` }} />
                            <DimLabel left={`${ctxRightGapXPct}%`} top={`${ctxMidYPct}%`}>{fmtMm(ctxBoxH)}</DimLabel>
                          </>
                        )}
                      </div>
                      {pBusy && (
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                          <Spinner />
                        </div>
                      )}
                    </div>
                  ) : null
                }
              />
            </div>
          </div>

          {/* Status row: progress, error, or metrics */}
          <div className="flex min-h-[2.5rem] flex-col justify-center">
            {optimizing ? null : busy ? (
              <RenderProgressView progress={isRendering ? progress : PREVIEW_STEP} since={busySince} />
            ) : renderError ? (
              <p className="text-center text-xs text-caution" role="alert">
                Render failed: {renderError}
              </p>
            ) : result ? (
              <div className="text-center text-xs 2xl:text-sm text-muted">
                <p>
                  Total:{' '}
                  <span className="text-ink font-medium">{(result.distance / 1000).toFixed(1)}m</span>
                  {' '}/ Draw:{' '}
                  <span className="text-ink font-medium">{(result.drawDistance / 1000).toFixed(1)}m</span>
                  {' '}/ Lifts:{' '}
                  <span className="text-ink font-medium">{result.penLiftCount}</span>
                  {result.layers && result.layers.length > 1 && (
                    <>
                      {' '}/ Passes:{' '}
                      <span className="text-ink font-medium">{result.layers.length}</span>
                    </>
                  )}
                  {result.toneError !== undefined && (
                    <>
                      {' '}/ Error:{' '}
                      <span className="text-ink font-medium whitespace-nowrap">{(result.toneError * 100).toFixed(1)}%</span>
                    </>
                  )}
                </p>
                {previewErrorForResult && (
                  <p className="text-xs text-warn" role="status">
                    Preview could not render ({previewErrorForResult}), but the generated commands are valid and ready to accept.
                  </p>
                )}
                {topDist && (
                  <p role="status">
                    Drawing time:{' '}
                    {drawingSec !== null ? (
                      <>
                        <span className="text-ink font-medium">about {formatDuration(drawingSec)}</span>
                        {' '}at {drawSpeed} steps/s
                      </>
                    ) : (
                      'calculating…'
                    )}
                  </p>
                )}
              </div>
            ) : null}
          </div>

          {topDist && (
            <Button variant="secondary" onClick={() => setSimulating(true)} disabled={!result || busy}>
              Preview drawing path
            </Button>
          )}
        </div>

        {/* Controls column */}
        <div className="min-w-0 space-y-5 border-t border-line pt-4 lg:border-t-0 lg:pt-0 lg:border-l lg:border-line lg:pl-8">
          {/* History toolbar */}
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-ink">Settings</span>
            <div className="flex items-center gap-2">
              <UndoControls
                canUndo={undoStack.length > 0}
                onUndo={handleUndo}
                canRedo={redoStack.length > 0}
                onRedo={handleRedo}
                disabled={optimizing}
              />
              <button
                type="button"
                disabled={optimizing}
                onClick={handleReset}
                className="min-h-9 px-2 text-xs font-medium text-muted hover:text-ink transition-colors disabled:opacity-40"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Inline drawing style switcher */}
          {availableRenderers && availableRenderers.length > 1 && onChangeRenderer && (
            <label className="block space-y-1">
              <span className="text-xs font-medium text-muted">Drawing style</span>
              <select
                value={renderer.id}
                disabled={optimizing}
                onChange={(e) => {
                  const next = availableRenderers.find((r) => r.id === e.target.value)
                  if (next && next.id !== renderer.id) onChangeRenderer(next)
                }}
                className="w-full min-h-10 rounded-control bg-well border border-line px-3 py-2 text-sm font-medium text-ink cursor-pointer disabled:opacity-40"
              >
                {availableRenderers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Physical Pen & Surface disclosure */}
          <Disclosure
            title={isMultiPenActive ? 'Pen kit & colors' : 'Pen & surface'}
            summary={penSummary}
            className={optimizing ? 'opacity-40 pointer-events-none' : ''}
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted">Surface absorbency</span>
                <SegmentedControl
                  ariaLabel="Surface absorbency"
                  size="sm"
                  value={penSpec.surface}
                  options={SURFACE_OPTIONS}
                  disabled={optimizing}
                  onChange={handleSurfaceChange}
                />
              </div>

              {renderer.supportsMultiPen && (
                <SegmentedControl
                  ariaLabel="Color mode"
                  fullWidth
                  value={isMultiPenActive ? 'multi' : 'single'}
                  options={[
                    { value: 'single', label: 'Single pen' },
                    { value: 'multi', label: 'Multi-pen / Color' },
                  ]}
                  disabled={optimizing}
                  onChange={(next) => {
                    const multi = next === 'multi'
                    if (penKit.multiPenEnabled !== multi) {
                      handlePenKitChange({ ...penKit, multiPenEnabled: multi })
                    }
                  }}
                />
              )}

              {isMultiPenActive ? (
                <PenKitPanel
                  config={penKit}
                  disabled={optimizing}
                  onChange={handlePenKitChange}
                />
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Pen tip style">
                    {PEN_STYLE_OPTIONS.map((opt) => {
                      const active = penSpec.style === opt.value
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          disabled={optimizing}
                          onClick={() => handlePenStyleChange(opt.value)}
                          className={`min-h-9 px-2.5 py-1.5 rounded-control text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-marker border-marker text-marker-ink'
                              : 'bg-well border-line text-ink hover:border-marker'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                  {activeStyleMeta && (
                    <p className="text-xs text-muted">{activeStyleMeta.hint}</p>
                  )}

                  <Slider
                    id="penTipSize"
                    label={penSpec.style === 'chisel' ? 'Chisel broad width (mm)' : 'Drawing pen tip size (mm)'}
                    min={MIN_PEN_WIDTH_MM}
                    max={MAX_PEN_WIDTH_MM}
                    step={PEN_WIDTH_STEP_MM}
                    value={penWidthMm}
                    onChange={handlePenWidthChange}
                    commitOnRelease
                    disabled={optimizing}
                  />

                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Pen tip presets">
                    {stylePresets.map((preset) => {
                      const active = Math.abs(penWidthMm - preset) < 0.001
                      return (
                        <button
                          key={preset}
                          type="button"
                          aria-pressed={active}
                          disabled={optimizing}
                          onClick={() => handlePenWidthChange(preset)}
                          className={`min-h-9 px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-marker border-marker text-marker-ink'
                              : 'bg-well border-line text-ink hover:border-marker'
                          }`}
                        >
                          {preset.toFixed(1)} mm
                        </button>
                      )
                    })}
                  </div>

                  {penSpec.style === 'chisel' && (
                    <div className="grid grid-cols-2 gap-3 pt-1">
                      <Slider
                        id="chiselMinorWidth"
                        label="Narrow edge (mm)"
                        min={Math.min(0.3, penWidthMm)}
                        max={penWidthMm}
                        step={0.1}
                        value={penSpec.minorWidthMm ?? Math.min(penWidthMm, Math.max(Math.min(0.3, penWidthMm), Math.round(penWidthMm * 0.32 * 10) / 10))}
                        onChange={(v) => updatePenSpec({ ...penSpec, minorWidthMm: v })}
                        commitOnRelease
                        disabled={optimizing}
                      />
                      <Slider
                        id="chiselNibAngle"
                        label="Nib angle (°)"
                        min={-90}
                        max={90}
                        step={5}
                        value={penSpec.nibAngleDeg ?? 35}
                        onChange={(v) => updatePenSpec({ ...penSpec, nibAngleDeg: v })}
                        commitOnRelease
                        disabled={optimizing}
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <span className="text-xs text-muted">Ink color</span>
                    <div className="flex items-center gap-1 flex-wrap justify-end">
                      {QUICK_INK_SWATCHES.slice(0, 7).map((sw) => {
                        const active = (penSpec.color ?? DEFAULT_INK_COLOR).toLowerCase() === sw.color.toLowerCase()
                        return (
                          <button
                            key={sw.color}
                            type="button"
                            title={sw.name}
                            aria-label={`Ink color ${sw.name}`}
                            aria-pressed={active}
                            onClick={() => updatePenSpec({ ...penSpec, color: sw.color })}
                            className="flex h-8 w-8 items-center justify-center rounded-full"
                          >
                            <span
                              className={`block w-5 h-5 rounded-full border transition-transform ${
                                active ? 'ring-2 ring-marker scale-110 border-white' : 'border-ink/25 hover:scale-105'
                              }`}
                              style={{ backgroundColor: sw.color }}
                            />
                          </button>
                        )
                      })}
                      <input
                        type="color"
                        aria-label="Custom ink color"
                        value={penSpec.color ?? DEFAULT_INK_COLOR}
                        onChange={(e) => updatePenSpec({ ...penSpec, color: e.target.value })}
                        className="w-8 h-8 rounded-control cursor-pointer border border-line bg-plaster p-0.5"
                      />
                    </div>
                  </div>
                </>
              )}

              <p className="text-xs text-muted">
                {isMultiPenActive
                  ? 'Copperplate Flow plans ordered passes from your available pens using shared RGB ink physics and paper-soak protection.'
                  : renderer.usesPenWidth
                    ? 'Drives the physical ink model, preview, and Auto-optimize. Match this to the pen loaded on Mural.'
                    : 'Sets the physical pen tip and bleed simulated in the preview.'}
              </p>
            </div>
          </Disclosure>

      {renderer.id === 'rasterZigZag' && imageState && topDist && (
        <ZigZagOptimize
          imageState={imageState}
          params={params}
          penSpec={penSpec}
          state={state}
          topDistance={topDist}
          paperLayout={paperLayout}
          drawSpeed={drawSpeed}
          timeLimitMin={unlimitedTime ? null : timeLimitMin}
          lockedIds={lockedIds}
          disabled={busy}
          onRunning={setOptimizing}
          onFound={handleOptimized}
        />
      )}

      {renderer.id === 'copperplateFlow' && imageState && topDist && (
        <CopperplateOptimize
          imageState={imageState}
          params={params}
          penSpec={penSpec}
          penKit={penKit}
          state={state}
          topDistance={topDist}
          paperLayout={paperLayout}
          drawSpeed={drawSpeed}
          timeLimitMin={unlimitedTime ? null : timeLimitMin}
          lockedIds={lockedIds}
          disabled={busy}
          onRunning={setOptimizing}
          onFound={handleOptimized}
          onEnableUnlimited={() => setUnlimitedTime(true)}
        />
      )}

      {supportsOptimize && imageState && topDist && (
        <Disclosure
          title="Optimizer options"
          summary={optimizerSummaryText}
          className={optimizing ? 'opacity-40 pointer-events-none' : ''}
        >
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="optimizerTimeLimit" className="text-xs font-medium text-muted">
                  Time limit
                </label>
                <div className="flex items-center gap-3">
                  <label className="flex items-center gap-1.5 text-xs text-muted hover:text-ink cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={unlimitedTime}
                      onChange={(e) => setUnlimitedTime(e.target.checked)}
                      className="w-4 h-4 rounded accent-marker shrink-0"
                    />
                    <span>Unlimited</span>
                  </label>
                  <span className="text-xs font-semibold text-ink min-w-[4rem] text-right tabular-nums">
                    {timeLimitLabel}
                  </span>
                </div>
              </div>
              <input
                id="optimizerTimeLimit"
                type="range"
                min={timeLimitMinBound}
                max={timeLimitMax}
                step={timeLimitStep}
                value={timeLimitMin}
                disabled={unlimitedTime}
                onChange={(e) => setTimeLimitMin(Number(e.target.value))}
                className={`w-full h-[8px] rounded-full accent-marker ${
                  unlimitedTime ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                }`}
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-line/70">
              <label className="flex items-center gap-2 text-xs text-ink cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={showLocks || lockedIds.size > 0}
                  onChange={(e) => {
                    if (!e.target.checked) {
                      setShowLocks(false)
                      if (lockedIds.size > 0) handleUnlockAll()
                    } else {
                      setShowLocks(true)
                    }
                  }}
                  className="w-4 h-4 rounded accent-marker shrink-0"
                />
                <span>Show parameter lock icons</span>
              </label>
              {lockedIds.size > 0 && (
                <button
                  type="button"
                  onClick={handleUnlockAll}
                  className="text-xs font-medium text-marker hover:underline"
                >
                  Unlock all ({lockedIds.size})
                </button>
              )}
            </div>
          </div>
        </Disclosure>
      )}

      {/* Renderer parameter sliders */}
      <fieldset disabled={optimizing} className={`space-y-4 min-w-0 ${optimizing ? 'opacity-40' : ''}`}>
        {primaryParams.length > 0 && (
          <div className="space-y-4">{renderParamGroup(primaryParams)}</div>
        )}

        {toneParams.length > 0 && (
          <Disclosure
            title="Tone & levels"
            summary={toneModified > 0 ? `${toneModified} adjusted` : 'Default'}
          >
            <div className="space-y-4">{renderParamGroup(toneParams)}</div>
          </Disclosure>
        )}

        {advancedParams.length > 0 && (
          <Disclosure
            title="Advanced options"
            summary={advancedModified > 0 ? `${advancedModified} adjusted` : 'Default'}
          >
            <div className="space-y-4">{renderParamGroup(advancedParams)}</div>
          </Disclosure>
        )}
      </fieldset>

      {commandsKb !== null && (() => {
        const MAX_KB = state.freeKb ?? 2600
        const WARN_KB = Math.round(MAX_KB * 0.8)
        const sizeKb = commandsKb
        const pct = Math.min(100, (sizeKb / MAX_KB) * 100)
        const barColor = sizeKb >= MAX_KB ? 'bg-caution' : sizeKb >= WARN_KB ? 'bg-warn' : 'bg-ok'
        const labelColor = sizeKb >= MAX_KB ? 'text-caution' : sizeKb >= WARN_KB ? 'text-warn' : 'text-muted'
        return (
          <div className="space-y-1">
            <div className="flex justify-between items-baseline">
              <p className={`text-xs ${labelColor}`}>{hasMultiLayers && result!.layers!.length > 1 ? 'Largest pass upload' : 'Upload size'}</p>
              <p className={`text-xs font-medium ${labelColor}`}>{sizeKb} / {MAX_KB} KB</p>
            </div>
            <div className="w-full h-2 bg-well rounded-full overflow-hidden">
              <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            {exceedsStorage && (
              <p className="text-xs text-caution">
                {renderer.id === 'rasterZigZag'
                  ? 'Upload exceeds device storage even after pitch adjustment. Increase line spacing or enable Highlight Lift.'
                  : 'Upload exceeds available device storage. Reduce detail or simplify the drawing before accepting.'}
              </p>
            )}
            {result?.byteLimited && !exceedsStorage && (
              <p className="text-xs text-warn">Zig-zag pitch was slightly widened automatically to stay inside device storage.</p>
            )}
            {state.commandsInRam && (
              <p className="text-xs text-muted">No SD card: the drawing goes to memory. A restart erases it.</p>
            )}
          </div>
        )
      })()}

      {!state.commandsInRam && <label className="flex items-center gap-3 text-sm text-ink cursor-pointer select-none">
        <input
          type="checkbox"
          checked={saveToLibrary}
          onChange={(e) => setSaveToLibrary(e.target.checked)}
          className="w-4 h-4 accent-marker"
        />
        {editingName ? `Save these settings to "${editingName}"` : 'Save to the library'}
      </label>}

      <div className="space-y-3 pt-1">
        <Button onClick={handleAccept} disabled={acceptDisabled}>
          Send to Mural
        </Button>
        {isMockMode() && (
          <Button variant="quiet" onClick={handleDownloadCommands} disabled={!result || !commandsText || busy}>
            Download commands (.txt)
          </Button>
        )}
        <Button variant="secondary" onClick={onBack}>
          Back
        </Button>
      </div>
        </div>
      </div>

      {/* Sticky mobile bottom summary + primary action bar */}
      <div className="lg:hidden sticky bottom-0 z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-plaster/95 backdrop-blur border-t border-line flex items-center justify-between gap-3">
        <div className="min-w-0 text-xs text-muted tabular-nums">
          {exceedsStorage ? (
            <p className="font-medium text-caution">Exceeds storage ({commandsKb} KB)</p>
          ) : busy ? (
            <p className="font-medium text-ink">{optimizing ? 'Optimizing…' : 'Rendering…'}</p>
          ) : (
            <>
              <p className="font-medium text-ink truncate">
                {drawingSec !== null ? `About ${formatDuration(drawingSec)}` : 'Ready to send'}
              </p>
              {commandsKb !== null && (
                <p className="truncate">{commandsKb} KB</p>
              )}
            </>
          )}
        </div>
        <Button fullWidth={false} onClick={handleAccept} disabled={acceptDisabled} className="shrink-0 px-6">
          Send to Mural
        </Button>
      </div>

      {simulating && wallCommands && topDist && (
        <DrawingSimulation
          commands={wallCommands}
          topDistance={topDist}
          pulleyDiameter={state.pulleyDiameter}
          pusherPen={state.pusherPen}
          penDownAngle={state.savedPenDistance}
          speed={drawSpeed}
          penWidthMm={penWidthMm}
          inkColor={penSpec.color}
          passSegments={wallSimulation?.passSegments ?? null}
          paperLayout={paperLayout}
          onClose={() => setSimulating(false)}
        />
      )}
    </Card>
  )
}
