import { useEffect, useRef, useState } from 'react'
import type { BackendState, PrintScoreBreakdown, RenderResult } from '../types'
import { rasterizeImage, type RasterImageState } from '../rasterControl'
import { computeImageBoundsMm, type RendererParamValue } from '../renderers/index'
import { formatDuration } from '../hooks/useDrawingTime'
import type { PenSpec } from '../penWidth'
import { formatPenSpec } from '../penWidth'
import { enabledKitPenSpecs, penKitLabel, type PenKitConfig } from '../penKit'
import type { PaperLayout } from '../paper'
import { showAlert } from './AlertModal'
import {
  OptimizerSummary,
  estimateOptimizerProgress,
  previewBufferToDataUrl,
  type OptimizerOptionsConfig,
  type OptimizerPreviewBuffer,
  type OptimizerResultInfo,
  type OptimizerRunRequest,
} from './OptimizerSummary'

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
  sameAsWinner?: boolean
  preview?: OptimizerPreviewBuffer
  renderResult?: RenderResult
  previewUrl?: string
}

interface CopperplateOptimizeResultPayload {
  bestParams: Record<string, RendererParamValue>
  isMultiPen: boolean
  preview?: OptimizerPreviewBuffer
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
  options,
  disabled,
  onRunning,
  onFound,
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
  /** Shared dialog configuration for time limit and locked parameter controls. */
  options: Omit<OptimizerOptionsConfig, 'targetLabel' | 'description'>
  disabled: boolean
  /** The search runs, or it ended. */
  onRunning: (running: boolean) => void
  /** Called with winning params, optional pre-rendered result, and optional penKit updates (colorSaturation). */
  onFound: (
    params: Record<string, RendererParamValue>,
    result?: RenderResult,
    penKitUpdates?: Partial<PenKitConfig>,
    meta?: { coalesceUndo?: boolean },
  ) => void
}) {
  const [progress, setProgress] = useState<CopperplateOptimizeProgressPayload | null>(null)
  const [resultInfo, setResultInfo] = useState<OptimizerResultInfo | null>(null)
  const [alternatives, setAlternatives] = useState<CopperplateOptimizeAlternative[]>([])
  const workerRef = useRef<Worker | null>(null)
  const runIdRef = useRef(0)
  const cancelRejectRef = useRef<(() => void) | null>(null)
  const hasPushedSessionUndoRef = useRef(false)

  const kitSpecs = penKit.multiPenEnabled ? enabledKitPenSpecs(penKit, penSpec.surface) : []
  const isMultiPen = penKit.multiPenEnabled && kitSpecs.length > 0
  const penLabel = isMultiPen
    ? `${penKitLabel(penKit)} (${penKit.selectionMode === 'auto' ? `up to ${penKit.maxPens}` : 'all'})`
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
    setResultInfo(null)
    setAlternatives([])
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

  async function optimize(req?: OptimizerRunRequest) {
    const effectiveLimit = req?.overrideTimeLimitMin === undefined ? timeLimitMin : req.overrideTimeLimitMin
    const feedback = req?.feedback ?? null
    const runId = ++runIdRef.current
    cancelRejectRef.current?.()
    cancelRejectRef.current = null
    workerRef.current?.terminate()
    workerRef.current = null

    setProgress({ stage: 'Preparing image', evaluations: 0, best: null })
    setResultInfo(null)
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
            timeLimitSec: effectiveLimit === null ? null : effectiveLimit * 60,
            maxBytes,
            initialParams,
            lockedParams: buildLockedCopperplateParams(params, lockedIds, penKit),
            feedback,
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

      const winnerPreviewUrl = previewBufferToDataUrl(payload.preview)
      const hydratedAlternatives = payload.alternatives.map((alt) => ({
        ...alt,
        previewUrl: alt.preview ? previewBufferToDataUrl(alt.preview) : alt.sameAsWinner ? winnerPreviewUrl : undefined,
        renderResult: alt.sameAsWinner ? payload.renderResult : alt.renderResult,
      }))

      setAlternatives(hydratedAlternatives.length > 1 ? hydratedAlternatives : [])
      const summaryText =
        payload.withinTimeLimit && payload.withinByteLimit
          ? `Optimized for ${penLabel} (${payload.evaluations} tries): density ${p.densityScale}, flow ${p.flowSmoothness}, sweep ${p.backgroundAngleDeg}°, γ ${p.gamma}${satPart}, ~${formatDuration(payload.seconds)}, ${kb} KB${payload.isMultiPen ? '/pass' : ''}, structure ${ssimPct}%${colorPart}, error ${pct(payload.score.total)}.` +
              (payload.limitedByBudget
                ? effectiveLimit === null
                  ? ' Device storage limit prevented denser engraving.'
                  : ' Longer time limit would allow denser engraving.'
                : '')
          : `Best quality at minimum density (${p.densityScale}) for ${penLabel}: ~${formatDuration(payload.seconds)} exceeds your ${effectiveLimit !== null ? formatDuration(effectiveLimit * 60) : 'time'} limit. Structure ${ssimPct}%${colorPart}, error ${pct(payload.score.total)}.`

      const activePreset = hydratedAlternatives.find(
        (alt) => alt.sameAsWinner || (Math.abs(alt.score.total - payload.score.total) < 1e-6 && Math.abs(alt.seconds - payload.seconds) < 0.5),
      )
      setResultInfo({
        score: payload.score,
        withinTimeLimit: payload.withinTimeLimit,
        withinByteLimit: payload.withinByteLimit,
        limitedByBudget: payload.limitedByBudget,
        summaryText,
        activePresetLabel: activePreset?.label,
        previewUrl: winnerPreviewUrl,
      })

      const { rendererParams, penKitUpdates } = splitCopperplateParams(payload.bestParams, payload.isMultiPen)
      const coalesceUndo = hasPushedSessionUndoRef.current
      hasPushedSessionUndoRef.current = true
      onFound({ ...params, ...rendererParams }, payload.renderResult, penKitUpdates, { coalesceUndo })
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
    const summaryText = `${alt.label.charAt(0).toUpperCase() + alt.label.slice(1)} preset for ${penLabel}: density ${merged.densityScale}, flow ${merged.flowSmoothness}, sweep ${merged.backgroundAngleDeg}°, ~${formatDuration(alt.seconds)}, ${kb} KB${isMultiPen ? '/pass' : ''}, structure ${ssimPct}%, error ${pct(alt.score.total)}.`
    setResultInfo({
      score: alt.score,
      withinTimeLimit: true,
      withinByteLimit: true,
      summaryText,
      activePresetLabel: alt.label,
      previewUrl: alt.previewUrl,
    })
    const safeKitUpdates =
      penKitUpdates && !(lockedIds?.has('colorSaturation')) ? penKitUpdates : undefined
    const coalesceUndo = hasPushedSessionUndoRef.current
    hasPushedSessionUndoRef.current = true
    onFound(merged, alt.renderResult, safeKitUpdates, { coalesceUndo })
  }

  const progressInfo = progress
    ? {
        stage: progress.stage,
        evaluations: progress.evaluations + 1,
        percent: estimateOptimizerProgress(progress.stage, progress.evaluations, 'copperplate'),
        detail: progress.best
          ? `Best so far: ~${formatDuration(progress.best.seconds)} · density ${progress.best.densityScale} · flow ${progress.best.flowSmoothness} · error ${pct(progress.best.toneError)}`
          : undefined,
      }
    : null

  return (
    <OptimizerSummary
      running={progress !== null}
      disabled={disabled}
      supportsColorFeedback={isMultiPen}
      options={{
        ...options,
        targetLabel: penLabel,
        description: `Tunes line density, tone curve, edge detail, flow smoothness, sweep angle${isMultiPen ? ', and color saturation' : ''} within your time limit and device storage.`,
      }}
      progress={progressInfo}
      result={resultInfo}
      presets={alternatives.map((alt) => ({
        label: alt.label,
        seconds: alt.seconds,
        totalError: alt.score.total,
        previewUrl: alt.previewUrl,
      }))}
      onRun={(req) => void optimize(req)}
      onCancel={cancel}
      onSelectPreset={(i) => applyAlternative(alternatives[i])}
      onSessionStart={() => {
        hasPushedSessionUndoRef.current = false
      }}
    />
  )
}
