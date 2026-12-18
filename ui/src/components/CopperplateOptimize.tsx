import { useEffect, useRef, useState } from 'react'
import type { BackendState, PrintScoreBreakdown, RenderResult } from '../types'
import { rasterizeImage, type RasterImageState } from '../rasterControl'
import { computeImageBoundsMm, type RendererParamValue } from '../renderers/index'
import { formatDuration } from '../hooks/useDrawingTime'
import type { PenSpec } from '../penWidth'
import { formatPenSpec } from '../penWidth'
import { enabledKitPenSpecs, type PenKitConfig } from '../penKit'
import type { PaperLayout } from '../paper'
import { showAlert } from './AlertModal'
import { Button } from './Button'

interface CopperplateOptimizeProgressPayload {
  stage: string
  evaluations: number
  best: {
    seconds: number
    toneError: number
    colorError?: number
    densityScale: number
    flowSmoothness: number
    backgroundAngleDeg: number
    gamma: number
    colorSaturation?: number
    commandBytes: number
  } | null
}

interface CopperplateOptimizeAlternative {
  label: 'fast' | 'balanced' | 'quality'
  params: Record<string, RendererParamValue>
  seconds: number
  commandBytes: number
  score: PrintScoreBreakdown
}

interface CopperplateOptimizeResultPayload {
  bestParams: Record<string, RendererParamValue>
  isMultiPen: boolean
  renderResult: RenderResult
  score: PrintScoreBreakdown
  seconds: number
  withinTimeLimit: boolean
  withinByteLimit: boolean
  limitedByBudget: boolean
  evaluations: number
  estimatedMinPossibleSec: number
  alternatives: CopperplateOptimizeAlternative[]
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`

const LOCKABLE_NUMERIC_KEYS = new Set([
  'densityScale',
  'flowSmoothness',
  'detailBoost',
  'backgroundAngleDeg',
  'brightness',
  'contrast',
  'blackPoint',
  'whitePoint',
  'gamma',
  'colorSaturation',
])

const LOCKABLE_BOOLEAN_KEYS = new Set(['protectHighlights', 'plateBorder'])

/** Converts the UI's locked setting IDs and current Copperplate param values into worker `lockedParams`. */
export function buildLockedCopperplateParams(
  params: Record<string, RendererParamValue>,
  lockedIds?: ReadonlySet<string>,
  penKit?: PenKitConfig,
): Record<string, RendererParamValue> {
  if (!lockedIds || lockedIds.size === 0) return {}
  const locked: Record<string, RendererParamValue> = {}
  for (const id of lockedIds) {
    if (id === 'colorSaturation' && penKit) {
      locked[id] = Number(penKit.colorSaturation)
    } else if (LOCKABLE_NUMERIC_KEYS.has(id) && params[id] !== undefined) {
      locked[id] = Number(params[id])
    } else if (LOCKABLE_BOOLEAN_KEYS.has(id) && params[id] !== undefined) {
      locked[id] = Boolean(params[id])
    }
  }
  return locked
}

function splitCopperplateParams(
  raw: Record<string, RendererParamValue>,
  isMultiPen: boolean,
): { rendererParams: Record<string, RendererParamValue>; penKitUpdates?: Partial<PenKitConfig> } {
  const { colorSaturation, ...rest } = raw
  if (isMultiPen && typeof colorSaturation === 'number' && Number.isFinite(colorSaturation)) {
    return { rendererParams: rest, penKitUpdates: { colorSaturation } }
  }
  return { rendererParams: rest }
}

/** In-worker full-parameter perceptual optimizer for Copperplate Flow (single-pen & multi-pen). */
export function CopperplateOptimize({
  imageState,
  params,
  penSpec,
  penKit,
  state,
  topDistance,
  paperLayout = null,
  drawSpeed,
  timeLimitMin,
  lockedIds,
  disabled,
  onRunning,
  onFound,
  onEnableUnlimited,
}: {
  imageState: RasterImageState
  params: Record<string, RendererParamValue>
  penSpec: PenSpec
  penKit: PenKitConfig
  state: BackendState
  topDistance: number
  /** Active Paper-mode layout when printing on paper (null on full wall). */
  paperLayout?: PaperLayout | null
  /** Steps/s of the Draw step. */
  drawSpeed: number
  /** Time limit in minutes, or null for unlimited time. */
  timeLimitMin: number | null
  /** Parameter IDs locked by the user so the optimizer keeps their current values. */
  lockedIds?: ReadonlySet<string>
  disabled: boolean
  /** The search runs, or it ended. */
  onRunning: (running: boolean) => void
  /** Called with winning params, optional pre-rendered result, and optional penKit updates (colorSaturation). */
  onFound: (
    params: Record<string, RendererParamValue>,
    result?: RenderResult,
    penKitUpdates?: Partial<PenKitConfig>,
  ) => void
  /** Optional callback to switch the optimizer time limit to Unlimited. */
  onEnableUnlimited?: () => void
}) {
  const [progress, setProgress] = useState<CopperplateOptimizeProgressPayload | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [timeExceeded, setTimeExceeded] = useState(false)
  const [lastScore, setLastScore] = useState<PrintScoreBreakdown | null>(null)
  const [alternatives, setAlternatives] = useState<CopperplateOptimizeAlternative[]>([])
  const workerRef = useRef<Worker | null>(null)
  const runIdRef = useRef(0)
  const cancelRejectRef = useRef<(() => void) | null>(null)

  const kitSpecs = penKit.multiPenEnabled ? enabledKitPenSpecs(penKit, penSpec.surface) : []
  const isMultiPen = penKit.multiPenEnabled && kitSpecs.length > 0
  const penLabel = isMultiPen
    ? `${kitSpecs.length}-pen kit (${penKit.selectionMode === 'auto' ? `up to ${penKit.maxPens}` : 'all'})`
    : formatPenSpec(penSpec)

  const configKey = [
    penSpec.style,
    penSpec.tipWidthMm,
    penSpec.minorWidthMm ?? '',
    penSpec.nibAngleDeg ?? '',
    penSpec.surface,
    penSpec.color ?? '',
    penKit.multiPenEnabled ? '1' : '0',
    penKit.selectionMode,
    penKit.maxPens,
    kitSpecs.map((s) => `${s.id ?? s.color}:${s.tipWidthMm}`).join(','),
  ].join('|')

  // Clear stale optimization breakdown & presets whenever the pen/kit or image changes.
  useEffect(() => {
    setLastScore(null)
    setAlternatives([])
    setNote(null)
    setTimeExceeded(false)
  }, [configKey, imageState])

  // Abort any in-flight decode or worker session if the screen unmounts.
  useEffect(() => {
    return () => {
      runIdRef.current += 1
      cancelRejectRef.current?.()
      cancelRejectRef.current = null
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [])

  function cancel() {
    runIdRef.current += 1
    cancelRejectRef.current?.()
    cancelRejectRef.current = null
    workerRef.current?.terminate()
    workerRef.current = null
    setProgress(null)
    onRunning(false)
  }

  async function optimize() {
    const runId = ++runIdRef.current
    cancelRejectRef.current?.()
    cancelRejectRef.current = null
    workerRef.current?.terminate()
    workerRef.current = null

    setProgress({ stage: 'Preparing image', evaluations: 0, best: null })
    setNote(null)
    setTimeExceeded(false)
    setAlternatives([])
    onRunning(true)

    let runWorker: Worker | null = null
    try {
      const imageData = await rasterizeImage(imageState)
      if (runId !== runIdRef.current) return

      const rawBounds = computeImageBoundsMm(imageState, imageData)
      const heightMm = rawBounds.heightMm
      const imageLeft = paperLayout ? Math.max(0, Math.min(paperLayout.canvasWidth, rawBounds.imageLeft)) : rawBounds.imageLeft
      const imageTop = paperLayout ? Math.max(0, Math.min(paperLayout.canvasHeight, rawBounds.imageTop)) : rawBounds.imageTop
      const imageRight = paperLayout ? Math.max(imageLeft, Math.min(paperLayout.canvasWidth, rawBounds.imageRight)) : rawBounds.imageRight
      const imageBottom = paperLayout ? Math.max(imageTop, Math.min(paperLayout.canvasHeight, rawBounds.imageBottom)) : rawBounds.imageBottom
      const maxBytes = Math.round((state.freeKb ?? 2600) * 1024 * 0.94)

      const worker = new Worker(`./worker/worker.js?v=${Date.now()}`)
      runWorker = worker
      workerRef.current = worker

      const num = (id: string, fallback: number) => Number(params[id] ?? fallback)
      const initialParams: Record<string, RendererParamValue> = {
        densityScale: num('densityScale', 1.2),
        flowSmoothness: num('flowSmoothness', 1.0),
        detailBoost: num('detailBoost', 0.22),
        backgroundAngleDeg: num('backgroundAngleDeg', -30),
        brightness: num('brightness', 0),
        contrast: num('contrast', 0),
        blackPoint: num('blackPoint', 5),
        whitePoint: num('whitePoint', 90),
        gamma: num('gamma', 0.9),
        protectHighlights: Boolean(params['protectHighlights'] ?? true),
        plateBorder: Boolean(params['plateBorder'] ?? false),
        ...(isMultiPen ? { colorSaturation: penKit.colorSaturation } : {}),
      }

      const payload = await new Promise<CopperplateOptimizeResultPayload>((resolve, reject) => {
        cancelRejectRef.current = () => reject(new DOMException('Cancelled', 'AbortError'))

        worker.onmessage = (e: MessageEvent<{ type: string; payload: unknown }>) => {
          if (runId !== runIdRef.current) return
          if (e.data.type === 'optimizeProgress') {
            setProgress(e.data.payload as CopperplateOptimizeProgressPayload)
          } else if (e.data.type === 'optimizeResult') {
            cancelRejectRef.current = null
            resolve(e.data.payload as CopperplateOptimizeResultPayload)
          }
        }
        worker.onerror = (err) => {
          cancelRejectRef.current = null
          reject(err)
        }

        worker.postMessage(
          {
            type: 'optimizeCopperplateFlow',
            imageData,
            widthMm: imageState.width,
            heightMm,
            homeX: state.homeX ?? 0,
            homeY: state.homeY ?? 0,
            penWidthMm: penSpec.tipWidthMm,
            penSpec,
            ...(isMultiPen
              ? {
                  penSpecs: kitSpecs,
                  penSelectionMode: penKit.selectionMode,
                  maxPens: penKit.maxPens,
                  colorSaturation: penKit.colorSaturation,
                }
              : {}),
            machine: {
              topDistance,
              pulleyDiameter: state.pulleyDiameter,
              pusherPen: state.pusherPen,
              penDownAngle: state.savedPenDistance,
              drawSpeed,
              ...(paperLayout
                ? {
                    paperOffsetX: paperLayout.canvasLeft,
                    paperOffsetY: paperLayout.canvasTop,
                    paperCanvasWidth: paperLayout.canvasWidth,
                    paperCanvasHeight: paperLayout.canvasHeight,
                  }
                : {}),
            },
            timeLimitSec: timeLimitMin === null ? null : timeLimitMin * 60,
            maxBytes,
            initialParams,
            lockedParams: buildLockedCopperplateParams(params, lockedIds, penKit),
            imageLeft,
            imageTop,
            imageRight,
            imageBottom,
          },
          [imageData.data.buffer],
        )
      })

      if (runId !== runIdRef.current) {
        worker.terminate()
        return
      }

      worker.terminate()
      workerRef.current = null

      const p = payload.bestParams
      const kb = Math.round((payload.renderResult.commandBytes ?? 0) / 1024)
      const ssimPct = ((1 - payload.score.ssim) * 100).toFixed(0)
      const colorPart =
        payload.score.colorError !== undefined
          ? `, color ${((1 - payload.score.colorError) * 100).toFixed(0)}%`
          : ''
      const satPart =
        payload.isMultiPen && typeof p.colorSaturation === 'number'
          ? `, sat ${p.colorSaturation.toFixed(2)}`
          : ''

      setLastScore(payload.score)
      setAlternatives(payload.alternatives.length > 1 ? payload.alternatives : [])
      setTimeExceeded(!payload.withinTimeLimit)
      setNote(
        payload.withinTimeLimit && payload.withinByteLimit
          ? `Optimized for ${penLabel} (${payload.evaluations} tries): density ${p.densityScale}, flow ${p.flowSmoothness}, sweep ${p.backgroundAngleDeg}°, γ ${p.gamma}${satPart}, ~${formatDuration(payload.seconds)}, ${kb} KB${payload.isMultiPen ? '/pass' : ''}, structure ${ssimPct}%${colorPart}, error ${pct(payload.score.total)}.` +
              (payload.limitedByBudget
                ? timeLimitMin === null
                  ? ' Device storage limit prevented denser engraving.'
                  : ' Longer time limit would allow denser engraving.'
                : '')
          : `Best quality at minimum density (${p.densityScale}) for ${penLabel}: ~${formatDuration(payload.seconds)} exceeds your ${timeLimitMin !== null ? formatDuration(timeLimitMin * 60) : 'time'} limit — enable Unlimited time or raise the limit for fuller detail. Structure ${ssimPct}%${colorPart}, error ${pct(payload.score.total)}.`,
      )

      const { rendererParams, penKitUpdates } = splitCopperplateParams(payload.bestParams, payload.isMultiPen)
      onFound({ ...params, ...rendererParams }, payload.renderResult, penKitUpdates)
    } catch (err) {
      if (runWorker) {
        runWorker.terminate()
        if (workerRef.current === runWorker) workerRef.current = null
      }
      if (runId !== runIdRef.current) return
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        await showAlert(`Optimize failed: ${err instanceof Error ? err.message : String(err)}`)
      }
    } finally {
      if (runId === runIdRef.current) {
        cancelRejectRef.current = null
        setProgress(null)
        onRunning(false)
      }
    }
  }

  function applyAlternative(alt: CopperplateOptimizeAlternative) {
    const locked = buildLockedCopperplateParams(params, lockedIds, penKit)
    const { rendererParams: altRenderer, penKitUpdates } = splitCopperplateParams(alt.params, isMultiPen)
    const { rendererParams: lockedRenderer } = splitCopperplateParams(locked, isMultiPen)
    const merged = { ...params, ...altRenderer, ...lockedRenderer }
    const kb = Math.round(alt.commandBytes / 1024)
    const ssimPct = ((1 - alt.score.ssim) * 100).toFixed(0)
    setLastScore(alt.score)
    setNote(
      `${alt.label.charAt(0).toUpperCase() + alt.label.slice(1)} preset for ${penLabel}: density ${merged.densityScale}, flow ${merged.flowSmoothness}, sweep ${merged.backgroundAngleDeg}°, ~${formatDuration(alt.seconds)}, ${kb} KB${isMultiPen ? '/pass' : ''}, structure ${ssimPct}%, error ${pct(alt.score.total)}.`,
    )
    const safeKitUpdates =
      penKitUpdates && !(lockedIds?.has('colorSaturation')) ? penKitUpdates : undefined
    onFound(merged, undefined, safeKitUpdates)
  }

  return (
    <div className="space-y-3 border-t border-line pt-3">
      <div className="flex items-center gap-2">
        {progress === null ? (
          <Button variant="secondary" onClick={() => void optimize()} disabled={disabled}>
            {lockedIds && lockedIds.size > 0
              ? `Auto-optimize (${lockedIds.size} locked)`
              : 'Auto-optimize all settings'}
          </Button>
        ) : (
          <Button variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        )}
      </div>

      <p className={`text-xs ${timeExceeded && progress === null ? 'text-warn' : 'text-muted'}`} role="status">
        {progress !== null
          ? `${progress.stage} (eval ${progress.evaluations + 1})` +
            (progress.best
              ? ` — best so far: ~${formatDuration(progress.best.seconds)}, density ${progress.best.densityScale}, flow ${progress.best.flowSmoothness}, error ${pct(progress.best.toneError)}.`
              : '…')
          : note ??
            `Automatically tunes line density, tone curve, edge detail, flow smoothness, sweep angle${isMultiPen ? ', and color saturation' : ''} for ${penLabel} ${timeLimitMin === null ? 'with no time limit (within device storage)' : `within ${formatDuration(timeLimitMin * 60)} and device storage`}.`}
        {timeExceeded && progress === null && timeLimitMin !== null && onEnableUnlimited && (
          <>
            {' '}
            <button
              type="button"
              disabled={disabled}
              onClick={onEnableUnlimited}
              className="underline font-medium text-marker hover:opacity-80"
            >
              Switch to Unlimited
            </button>
          </>
        )}
      </p>

      {lastScore && progress === null && (
        <div
          className={`grid grid-cols-2 ${lastScore.colorError !== undefined ? 'sm:grid-cols-5' : 'sm:grid-cols-4'} gap-1.5 text-[11px] bg-well rounded-control p-2 border border-line`}
        >
          {lastScore.colorError !== undefined && (
            <div>
              <span className="text-muted">Color match:</span>{' '}
              <span className="text-ink font-medium">{((1 - lastScore.colorError) * 100).toFixed(0)}%</span>
            </div>
          )}
          <div>
            <span className="text-muted">Tone match:</span>{' '}
            <span className="text-ink font-medium">{((1 - lastScore.toneFar) * 100).toFixed(0)}%</span>
          </div>
          <div>
            <span className="text-muted">Structure:</span>{' '}
            <span className="text-ink font-medium">{((1 - lastScore.ssim) * 100).toFixed(0)}%</span>
          </div>
          <div>
            <span className="text-muted">Highlights:</span>{' '}
            <span className="text-ink font-medium">{((1 - lastScore.highlight) * 100).toFixed(0)}%</span>
          </div>
          <div>
            <span className="text-muted">Peak passes:</span>{' '}
            <span className="text-ink font-medium">{lastScore.maxDose.toFixed(1)}×</span>
          </div>
        </div>
      )}

      {alternatives.length > 1 && progress === null && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Presets:</span>
          {alternatives.map((alt) => (
            <button
              key={alt.label}
              type="button"
              disabled={disabled}
              onClick={() => applyAlternative(alt)}
              className="px-2 py-1 rounded-full border border-line bg-well text-ink hover:border-marker capitalize"
            >
              {alt.label} ({formatDuration(alt.seconds)}, {pct(alt.score.total)})
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
