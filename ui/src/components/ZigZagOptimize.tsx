import { useEffect, useRef, useState } from 'react'
import type { BackendState, PrintScoreBreakdown, RenderResult } from '../types'
import { rasterizeImage, type RasterImageState } from '../rasterControl'
import { computeImageBoundsMm, type RendererParamValue } from '../renderers/index'
import { normalizeZigZagParams } from '../renderers/rasterZigZag'
import { formatDuration } from '../hooks/useDrawingTime'
import type { PenSpec } from '../penWidth'
import { formatPenSpec } from '../penWidth'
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

interface OptimizeProgressPayload {
  stage: string
  evaluations: number
  best: {
    seconds: number
    toneError: number
    lineSpacing: number
    angle: number
    modulation: string
    commandBytes: number
  } | null
}

interface OptimizeAlternative {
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

interface OptimizeResultPayload {
  bestParams: Record<string, RendererParamValue>
  preview?: OptimizerPreviewBuffer
  renderResult: RenderResult
  score: PrintScoreBreakdown
  seconds: number
  withinTimeLimit: boolean
  withinByteLimit: boolean
  limitedByBudget: boolean
  evaluations: number
  estimatedMinPossibleSec: number
  alternatives: OptimizeAlternative[]
}

interface Props {
  imageState: RasterImageState
  params: Record<string, RendererParamValue>
  penSpec: PenSpec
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
  /** Called with winning params AND the already-rendered result (avoids redundant re-render). */
  onFound: (
    params: Record<string, RendererParamValue>,
    result?: RenderResult,
    penKitUpdates?: undefined,
    meta?: { coalesceUndo?: boolean },
  ) => void
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`

const LOCKABLE_NUMERIC_KEYS = new Set([
  'lineSpacing',
  'maxAmplitudeRatio',
  'minPitchScale',
  'detailBoost',
  'brightness',
  'contrast',
  'blackPoint',
  'whitePoint',
  'gamma',
  'angle',
  'whiteLiftThreshold',
])

const LOCKABLE_BOOLEAN_KEYS = new Set(['liftOnBackground', 'continuousPath', 'matchTones'])

/** Converts the UI's locked setting IDs and current param values into worker `lockedParams`. */
export function buildLockedZigZagParams(
  params: Record<string, RendererParamValue>,
  lockedIds?: ReadonlySet<string>,
): Record<string, RendererParamValue> {
  if (!lockedIds || lockedIds.size === 0) return {}
  const normalized = normalizeZigZagParams(params)
  const locked: Record<string, RendererParamValue> = {}
  for (const id of lockedIds) {
    if (LOCKABLE_NUMERIC_KEYS.has(id) && normalized[id] !== undefined) {
      locked[id] = Number(normalized[id])
    } else if (LOCKABLE_BOOLEAN_KEYS.has(id) && normalized[id] !== undefined) {
      locked[id] = Boolean(normalized[id])
    } else if (id === 'modulation' && normalized[id] !== undefined) {
      locked[id] = String(normalized[id])
    }
  }
  return locked
}

/** In-worker full-parameter perceptual optimizer for Raster Zig-Zag. */
export function ZigZagOptimize({ imageState, params, penSpec, state, topDistance, paperLayout = null, drawSpeed, timeLimitMin, lockedIds, options, disabled, onRunning, onFound }: Props) {
  const [progress, setProgress] = useState<OptimizeProgressPayload | null>(null)
  const [resultInfo, setResultInfo] = useState<OptimizerResultInfo | null>(null)
  const [alternatives, setAlternatives] = useState<OptimizeAlternative[]>([])
  const workerRef = useRef<Worker | null>(null)
  const runIdRef = useRef(0)
  const cancelRejectRef = useRef<(() => void) | null>(null)
  const hasPushedSessionUndoRef = useRef(false)

  const penSpecKey = `${penSpec.style}|${penSpec.tipWidthMm}|${penSpec.minorWidthMm ?? ''}|${penSpec.nibAngleDeg ?? ''}|${penSpec.surface}`

  // Clear stale optimization breakdown & presets whenever the pen or image changes.
  useEffect(() => {
    setResultInfo(null)
    setAlternatives([])
  }, [penSpecKey, imageState])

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
      // Check if cancelled or superseded while decoding imageData.
      if (runId !== runIdRef.current) return

      const rawBounds = computeImageBoundsMm(imageState, imageData)
      const heightMm = rawBounds.heightMm
      const imageLeft = paperLayout ? Math.max(0, Math.min(paperLayout.canvasWidth, rawBounds.imageLeft)) : rawBounds.imageLeft
      const imageTop = paperLayout ? Math.max(0, Math.min(paperLayout.canvasHeight, rawBounds.imageTop)) : rawBounds.imageTop
      const imageRight = paperLayout ? Math.max(imageLeft, Math.min(paperLayout.canvasWidth, rawBounds.imageRight)) : rawBounds.imageRight
      const imageBottom = paperLayout ? Math.max(imageTop, Math.min(paperLayout.canvasHeight, rawBounds.imageBottom)) : rawBounds.imageBottom
      // Exact same 6% headroom as rasterZigZagRenderer; Paper-mode coordinate growth is measured
      // directly inside the worker via machine.paperOffsetX/paperOffsetY.
      const maxBytes = Math.round((state.freeKb ?? 2600) * 1024 * 0.94)

      const worker = new Worker(`./worker/worker.js?v=${Date.now()}`)
      runWorker = worker
      workerRef.current = worker

      const payload = await new Promise<OptimizeResultPayload>((resolve, reject) => {
        cancelRejectRef.current = () => reject(new DOMException('Cancelled', 'AbortError'))

        worker.onmessage = (e: MessageEvent<{ type: string; payload: unknown }>) => {
          if (runId !== runIdRef.current) return
          if (e.data.type === 'optimizeProgress') {
            setProgress(e.data.payload as OptimizeProgressPayload)
          } else if (e.data.type === 'optimizeResult') {
            cancelRejectRef.current = null
            resolve(e.data.payload as OptimizeResultPayload)
          }
        }
        worker.onerror = (err) => {
          cancelRejectRef.current = null
          reject(err)
        }

        worker.postMessage(
          {
            type: 'optimizeRasterZigZag',
            imageData,
            widthMm: imageState.width,
            heightMm,
            homeX: state.homeX ?? 0,
            homeY: state.homeY ?? 0,
            penWidthMm: penSpec.tipWidthMm,
            penSpec,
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
            lockedParams: buildLockedZigZagParams(params, lockedIds),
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

      const winnerPreviewUrl = previewBufferToDataUrl(payload.preview)
      const hydratedAlternatives = payload.alternatives.map((alt) => ({
        ...alt,
        previewUrl: alt.preview ? previewBufferToDataUrl(alt.preview) : alt.sameAsWinner ? winnerPreviewUrl : undefined,
        renderResult: alt.sameAsWinner ? payload.renderResult : alt.renderResult,
      }))

      setAlternatives(hydratedAlternatives.length > 1 ? hydratedAlternatives : [])
      const summaryText =
        payload.withinTimeLimit && payload.withinByteLimit
          ? `Optimized for ${formatPenSpec(penSpec)} (${payload.evaluations} tries): spacing ${p.lineSpacing} mm, ${p.modulation}, angle ${p.angle}°, ~${formatDuration(payload.seconds)}, ${kb} KB, structure ${ssimPct}%, error ${pct(payload.score.total)}.` +
              (payload.limitedByBudget
                ? effectiveLimit === null
                  ? ' Device storage limit prevented finer detail.'
                  : ' Longer time limit would allow finer detail.'
                : '')
          : `Closest fit for ${formatPenSpec(penSpec)}: ~${formatDuration(payload.seconds)}, ${kb} KB (estimated minimum for this pen & canvas is ~${formatDuration(payload.estimatedMinPossibleSec)}).`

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

      const coalesceUndo = hasPushedSessionUndoRef.current
      hasPushedSessionUndoRef.current = true
      onFound({ ...params, ...payload.bestParams }, payload.renderResult, undefined, { coalesceUndo })
    } catch (err) {
      // Only terminate the worker belonging to THIS run — never clobber a newer run's worker.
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

  function applyAlternative(alt: OptimizeAlternative) {
    const locked = buildLockedZigZagParams(params, lockedIds)
    const merged = { ...params, ...alt.params, ...locked }
    const p = alt.params
    const kb = Math.round(alt.commandBytes / 1024)
    const ssimPct = ((1 - alt.score.ssim) * 100).toFixed(0)
    const summaryText = `${alt.label.charAt(0).toUpperCase() + alt.label.slice(1)} preset for ${formatPenSpec(penSpec)}: spacing ${merged.lineSpacing ?? p.lineSpacing} mm, ${merged.modulation ?? p.modulation}, angle ${merged.angle ?? p.angle}°, ~${formatDuration(alt.seconds)}, ${kb} KB, structure ${ssimPct}%, error ${pct(alt.score.total)}.`
    setResultInfo({
      score: alt.score,
      withinTimeLimit: true,
      withinByteLimit: true,
      summaryText,
      activePresetLabel: alt.label,
      previewUrl: alt.previewUrl,
    })
    const coalesceUndo = hasPushedSessionUndoRef.current
    hasPushedSessionUndoRef.current = true
    onFound(merged, alt.renderResult, undefined, { coalesceUndo })
  }

  const progressInfo = progress
    ? {
        stage: progress.stage,
        evaluations: progress.evaluations + 1,
        percent: estimateOptimizerProgress(progress.stage, progress.evaluations, 'zigzag'),
        detail: progress.best
          ? `Best so far: ~${formatDuration(progress.best.seconds)} · spacing ${progress.best.lineSpacing} mm · error ${pct(progress.best.toneError)}`
          : undefined,
      }
    : null

  return (
    <OptimizerSummary
      running={progress !== null}
      disabled={disabled}
      options={{
        ...options,
        targetLabel: formatPenSpec(penSpec),
        description: 'Tunes line spacing, amplitude, pitch density, modulation, scan angle, tone curve, detail boost, and highlight lifts within your time limit and device storage.',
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
