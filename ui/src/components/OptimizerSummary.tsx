import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Button } from './Button'
import { Sheet } from './Sheet'
import { formatDuration } from '../hooks/useDrawingTime'

export type FeedbackIssue = 'tooDark' | 'tooLight' | 'harshLines' | 'moreDetail' | 'colorOff'

export interface FeedbackRegion {
  x0: number
  y0: number
  x1: number
  y1: number
}

export interface OptimizeFeedback {
  region?: FeedbackRegion | null
  issues: FeedbackIssue[]
}

export interface OptimizerRunRequest {
  overrideTimeLimitMin?: number | null
  feedback?: OptimizeFeedback | null
}

const FEEDBACK_ISSUE_OPTIONS: ReadonlyArray<{ id: FeedbackIssue; label: string; colorOnly?: boolean }> = [
  { id: 'tooDark', label: 'Too dark / heavy' },
  { id: 'tooLight', label: 'Too light / washed out' },
  { id: 'harshLines', label: 'Harsh / striped lines' },
  { id: 'moreDetail', label: 'Needs sharper detail' },
  { id: 'colorOff', label: 'Colors look off', colorOnly: true },
]

function issueLabel(id: FeedbackIssue): string {
  return FEEDBACK_ISSUE_OPTIONS.find((o) => o.id === id)?.label ?? id
}

export interface OptimizerScoreMetrics {
  total: number
  toneFar: number
  ssim: number
  highlight: number
  maxDose: number
  colorError?: number
}

export interface OptimizerPreviewBuffer {
  width: number
  height: number
  rgba: ArrayBuffer
}

/** Converts an RGBA preview buffer captured during worker scoring into a PNG data URL. */
export function previewBufferToDataUrl(preview?: OptimizerPreviewBuffer): string | undefined {
  if (!preview || preview.width <= 0 || preview.height <= 0 || typeof document === 'undefined') {
    return undefined
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = preview.width
    canvas.height = preview.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined
    const pixels = new Uint8ClampedArray(preview.rgba)
    if (pixels.length !== preview.width * preview.height * 4) return undefined
    ctx.putImageData(new ImageData(pixels, preview.width, preview.height), 0, 0)
    return canvas.toDataURL('image/png')
  } catch {
    return undefined
  }
}

export interface OptimizerPresetItem {
  label: string
  seconds: number
  totalError: number
  previewUrl?: string
}

export interface OptimizerLockedItem {
  id: string
  label: string
}

export interface OptimizerOptionsConfig {
  /** Short description of the target pen/kit + surface (e.g. "Staedtler 322 · Paper"). */
  targetLabel: string
  /** One-sentence explanation of what this optimizer tunes. */
  description: string
  timeLimitMin: number
  unlimitedTime: boolean
  timeLimitMinBound: number
  timeLimitMax: number
  timeLimitStep: number
  onTimeLimitChange: (min: number) => void
  onUnlimitedChange: (unlimited: boolean) => void
  lockedItems: OptimizerLockedItem[]
  onUnlockParam: (id: string) => void
  onUnlockAll: () => void
}

export interface OptimizerProgressInfo {
  stage: string
  evaluations: number
  percent: number
  detail?: string
}

export interface OptimizerResultInfo {
  score: OptimizerScoreMetrics
  withinTimeLimit: boolean
  withinByteLimit: boolean
  limitedByBudget?: boolean
  summaryText: string
  activePresetLabel?: string
  previewUrl?: string
}

export interface OptimizerVerdict {
  tone: 'good' | 'warn'
  label: string
  summary: string
}

const COPPERPLATE_STAGE_PERCENT: ReadonlyArray<[string, number]> = [
  ['Preparing image', 4],
  ['Analyzing image', 8],
  ['Calibrating timing', 13],
  ['Evaluating current settings', 13],
  ['Testing tone baselines', 22],
  ['Tuning line density', 32],
  ['Checking minimum density', 36],
  ['Tuning tonal gamma', 43],
  ['Tuning edge detail', 50],
  ['Tuning color saturation', 56],
  ['Tuning contrast', 61],
  ['Tuning highlights', 65],
  ['Tuning brightness', 68],
  ['Tuning shadow depth', 71],
  ['Checking highlight glints', 73],
  ['Tuning flow smoothness', 77],
  ['Tuning sweep angle', 81],
  ['Polishing density', 84],
  ['Polishing tone curve', 86],
  ['Polishing edge detail', 88],
  ['Verifying at full quality', 91],
  ['Fitting time & size budget', 93],
  ['Checking fastest fallback', 94],
  ['Finalizing render', 96],
  ['Verifying fast preset', 98],
]

const ZIGZAG_STAGE_PERCENT: ReadonlyArray<[string, number]> = [
  ['Preparing image', 4],
  ['Analyzing image', 8],
  ['Calibrating timing', 14],
  ['Searching spacing', 24],
  ['Refining spacing', 32],
  ['Testing scan angles', 40],
  ['Testing background lift', 46],
  ['Testing modulation', 52],
  ['Tuning amplitude', 59],
  ['Tuning pitch density', 65],
  ['Tuning tonal curve', 71],
  ['Tuning contrast', 76],
  ['Tuning edge detail', 81],
  ['Tuning highlight lift', 85],
  ['Verifying top candidates', 90],
  ['Fitting time budget', 93],
  ['Finalizing render', 96],
  ['Verifying fast preset', 98],
]

/** Estimates a 0-98 progress percentage from the worker's current stage and evaluation count. */
export function estimateOptimizerProgress(
  stage: string,
  evaluations: number,
  kind: 'copperplate' | 'zigzag',
): number {
  const table = kind === 'copperplate' ? COPPERPLATE_STAGE_PERCENT : ZIGZAG_STAGE_PERCENT
  const lower = stage.toLowerCase()
  for (const [label, pctVal] of table) {
    if (lower === label.toLowerCase() || lower.startsWith(label.toLowerCase())) {
      return pctVal
    }
  }
  return Math.min(92, Math.max(8, Math.round(10 + evaluations * 2.5)))
}

/** Summarizes how well the optimizer performed based on perceptual error and budget fit. */
export function assessOptimizerResult(result: OptimizerResultInfo): OptimizerVerdict {
  if (!result.withinTimeLimit) {
    return {
      tone: 'warn',
      label: 'Time limit reached',
      summary: 'Even at minimum density, this drawing needs more time than your limit. Try Unlimited or a longer time limit.',
    }
  }
  if (!result.withinByteLimit) {
    return {
      tone: 'warn',
      label: 'Storage limit reached',
      summary: 'Device storage capped the maximum detail. Reduce drawing size or simplify the image for finer lines.',
    }
  }
  if (result.score.total <= 0.14) {
    return {
      tone: 'good',
      label: 'Great match',
      summary: result.limitedByBudget
        ? 'Strong tone and structure fidelity within your budget (a longer limit could add slight extra detail).'
        : 'Strong tone and structure fidelity for your pen and surface.',
    }
  }
  if (result.score.total <= 0.24) {
    return {
      tone: 'good',
      label: 'Good match',
      summary: result.limitedByBudget
        ? 'Balanced detail and tone within your budget. Raise the time limit if you want denser shading.'
        : 'Balanced detail and tone for your pen and surface.',
    }
  }
  return {
    tone: 'warn',
    label: 'Fair match',
    summary: 'Best achievable with the current pen, surface, and budget. Try adjusting tone or using a finer pen for sharper detail.',
  }
}

function pct(err: number): string {
  return `${(err * 100).toFixed(1)}%`
}

function formatTimeLimit(min: number, unlimited: boolean): string {
  if (unlimited) return 'Unlimited'
  if (min >= 60) {
    const h = Math.floor(min / 60)
    const m = min % 60
    return m ? `${h}h ${m}m` : `${h}h`
  }
  return `${min} min`
}

interface OptimizerSummaryProps {
  running: boolean
  disabled?: boolean
  supportsColorFeedback?: boolean
  options: OptimizerOptionsConfig
  progress: OptimizerProgressInfo | null
  result: OptimizerResultInfo | null
  presets: OptimizerPresetItem[]
  onRun: (req?: OptimizerRunRequest) => void
  onCancel: () => void
  onSelectPreset: (index: number) => void
  onSessionStart?: () => void
}

/** Auto-optimize trigger button plus modal dialog for options, live progress bar, result verdict, and area feedback. */
export function OptimizerSummary({
  running,
  disabled = false,
  supportsColorFeedback = false,
  options,
  progress,
  result,
  presets,
  onRun,
  onCancel,
  onSelectPreset,
  onSessionStart,
}: OptimizerSummaryProps) {
  const [dialogOpen, setDialogOpen] = useState(false)
  const [phase, setPhase] = useState<'configure' | 'running' | 'done' | 'feedback'>('configure')
  const [cancelledNotice, setCancelledNotice] = useState(false)
  const [maxPercent, setMaxPercent] = useState(0)
  const [feedbackRegion, setFeedbackRegion] = useState<FeedbackRegion | null>(null)
  const [feedbackIssues, setFeedbackIssues] = useState<FeedbackIssue[]>([])
  const [appliedFeedback, setAppliedFeedback] = useState<OptimizeFeedback | null>(null)
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(null)
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null)
  const feedbackImgRef = useRef<HTMLImageElement | null>(null)
  const wasRunningRef = useRef(false)
  const cancelledRef = useRef(false)

  // Keep progress bar strictly monotonic during a single run.
  useEffect(() => {
    if (!running || !progress) {
      if (!running) setMaxPercent(0)
      return
    }
    setMaxPercent((prev) => Math.max(prev, progress.percent))
  }, [running, progress])

  // Transition cleanly from running -> done (or back to configure on cancel/error).
  useEffect(() => {
    if (running) {
      setPhase('running')
      wasRunningRef.current = true
      return
    }
    if (wasRunningRef.current) {
      wasRunningRef.current = false
      if (cancelledRef.current) {
        cancelledRef.current = false
        setCancelledNotice(true)
        setPhase('configure')
      } else if (result) {
        setPhase('done')
      } else {
        setPhase('configure')
      }
    }
  }, [running, result])

  function openConfigure() {
    onSessionStart?.()
    setCancelledNotice(false)
    setFeedbackRegion(null)
    setFeedbackIssues([])
    setAppliedFeedback(null)
    setPhase('configure')
    setDialogOpen(true)
  }

  function openResults() {
    onSessionStart?.()
    setCancelledNotice(false)
    setPhase(result ? 'done' : 'configure')
    setDialogOpen(true)
  }

  function handleStartRun(req?: OptimizerRunRequest) {
    cancelledRef.current = false
    setCancelledNotice(false)
    setMaxPercent(4)
    setAppliedFeedback(req?.feedback ?? null)
    setPhase('running')
    onRun(req)
  }

  function toggleFeedbackIssue(id: FeedbackIssue) {
    setFeedbackIssues((prev) => {
      if (prev.includes(id)) return prev.filter((item) => item !== id)
      const filtered =
        id === 'tooDark'
          ? prev.filter((item) => item !== 'tooLight')
          : id === 'tooLight'
            ? prev.filter((item) => item !== 'tooDark')
            : prev
      return [...filtered, id]
    })
  }

  function normalizedPointerPos(e: PointerEvent<HTMLDivElement>): { x: number; y: number } | null {
    const img = feedbackImgRef.current
    if (!img) return null
    const rect = img.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    }
  }

  function handleRegionPointerDown(e: PointerEvent<HTMLDivElement>) {
    const pos = normalizedPointerPos(e)
    if (!pos) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragOrigin(pos)
    setDragCurrent(pos)
  }

  function handleRegionPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (!dragOrigin) return
    const pos = normalizedPointerPos(e)
    if (pos) setDragCurrent(pos)
  }

  function finishRegionDrag(e: PointerEvent<HTMLDivElement>) {
    if (!dragOrigin) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const end = normalizedPointerPos(e) ?? dragCurrent ?? dragOrigin
    const x0 = Math.min(dragOrigin.x, end.x)
    const x1 = Math.max(dragOrigin.x, end.x)
    const y0 = Math.min(dragOrigin.y, end.y)
    const y1 = Math.max(dragOrigin.y, end.y)
    if (x1 - x0 >= 0.03 && y1 - y0 >= 0.03) {
      setFeedbackRegion({ x0, y0, x1, y1 })
    }
    setDragOrigin(null)
    setDragCurrent(null)
  }

  const activeDrawBox: FeedbackRegion | null =
    dragOrigin && dragCurrent
      ? {
          x0: Math.min(dragOrigin.x, dragCurrent.x),
          y0: Math.min(dragOrigin.y, dragCurrent.y),
          x1: Math.max(dragOrigin.x, dragCurrent.x),
          y1: Math.max(dragOrigin.y, dragCurrent.y),
        }
      : feedbackRegion

  const visibleIssueOptions = FEEDBACK_ISSUE_OPTIONS.filter(
    (opt) => !opt.colorOnly || supportsColorFeedback,
  )
  const canRunFeedback = Boolean(feedbackRegion || feedbackIssues.length > 0)

  function handleCancelRun() {
    cancelledRef.current = true
    onCancel()
  }

  function handleCloseDialog() {
    if (running) {
      cancelledRef.current = true
      onCancel()
    }
    setDialogOpen(false)
  }

  const verdict = result ? assessOptimizerResult(result) : null
  const lockedCount = options.lockedItems.length
  const timeLabel = formatTimeLimit(options.timeLimitMin, options.unlimitedTime)
  const progressPct = running ? Math.max(4, maxPercent) : 0

  return (
    <>
      <div className="space-y-2">
        <Button variant="secondary" onClick={openConfigure} disabled={disabled || running}>
          {lockedCount > 0 ? `Auto-optimize… (${lockedCount} locked)` : 'Auto-optimize…'}
        </Button>

        {result && verdict && !dialogOpen && (
          <div className="flex items-center justify-between gap-2 rounded-control border border-line bg-well/60 px-3 py-1.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`inline-block w-2 h-2 rounded-full shrink-0 ${
                  verdict.tone === 'good' ? 'bg-ok' : 'bg-warn'
                }`}
                aria-hidden="true"
              />
              <span className="font-medium text-ink truncate">{verdict.label}</span>
              <span className="text-muted tabular-nums shrink-0">
                {((1 - result.score.ssim) * 100).toFixed(0)}% structure
              </span>
            </div>
            <button
              type="button"
              onClick={openResults}
              className="text-marker font-medium hover:underline shrink-0"
            >
              Results
            </button>
          </div>
        )}
      </div>

      {dialogOpen && (
        <Sheet
          title={phase === 'feedback' ? 'Refine an area' : 'Auto-optimize'}
          onClose={handleCloseDialog}
          dismissOnBackdrop={!running}
          size={phase === 'feedback' || (phase === 'done' && presets.length > 1) ? 'lg' : 'md'}
        >
          <div className="bg-plaster border border-line rounded-panel p-4 sm:p-5 space-y-4">
            {/* CONFIGURE PHASE */}
            {phase === 'configure' && (
              <>
                <div className="rounded-control border border-line bg-well/50 px-3 py-2 text-xs">
                  <div className="text-muted">Optimizing for</div>
                  <div className="font-medium text-ink truncate">{options.targetLabel}</div>
                </div>

                {/* Time limit */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="optimizerModalTimeLimit" className="text-sm font-medium text-ink">
                      Time limit
                    </label>
                    <div className="flex items-center gap-3">
                      <label className="flex items-center gap-1.5 text-xs text-muted hover:text-ink cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={options.unlimitedTime}
                          onChange={(e) => options.onUnlimitedChange(e.target.checked)}
                          className="w-4 h-4 rounded accent-marker shrink-0"
                        />
                        <span>Unlimited</span>
                      </label>
                      <span className="text-xs font-semibold text-ink min-w-[4rem] text-right tabular-nums">
                        {timeLabel}
                      </span>
                    </div>
                  </div>
                  <input
                    id="optimizerModalTimeLimit"
                    type="range"
                    min={options.timeLimitMinBound}
                    max={options.timeLimitMax}
                    step={options.timeLimitStep}
                    value={options.timeLimitMin}
                    disabled={options.unlimitedTime}
                    onChange={(e) => options.onTimeLimitChange(Number(e.target.value))}
                    className={`w-full h-[8px] rounded-full accent-marker ${
                      options.unlimitedTime ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  />
                </div>

                {/* Locked settings */}
                <div className="space-y-2 border-t border-line/70 pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-ink">Locked settings</span>
                    {lockedCount > 0 && (
                      <button
                        type="button"
                        onClick={options.onUnlockAll}
                        className="text-xs font-medium text-marker hover:underline"
                      >
                        Unlock all ({lockedCount})
                      </button>
                    )}
                  </div>
                  {lockedCount > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {options.lockedItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => options.onUnlockParam(item.id)}
                          aria-label={`Unlock ${item.label}`}
                          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-well px-2.5 py-1 text-xs text-ink hover:border-marker transition-colors"
                        >
                          <span>{item.label}</span>
                          <span aria-hidden="true" className="text-muted">×</span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted">
                      No settings locked. Click a lock icon on any slider to keep its value during optimization.
                    </p>
                  )}
                </div>

                <p className="text-xs text-muted leading-relaxed">{options.description}</p>

                {cancelledNotice && (
                  <p className="text-xs text-warn" role="status">
                    Optimization cancelled. Adjust options or run again.
                  </p>
                )}

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <Button type="button" variant="secondary" onClick={handleCloseDialog}>
                    Cancel
                  </Button>
                  <Button type="button" onClick={() => handleStartRun()}>
                    Run optimizer
                  </Button>
                </div>
              </>
            )}

            {/* RUNNING PHASE */}
            {phase === 'running' && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-sm font-medium text-ink truncate">
                      {progress?.stage ?? 'Starting optimizer'}…
                    </span>
                    <span className="text-xs font-semibold text-muted tabular-nums shrink-0">
                      {progressPct}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label="Optimization progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={progressPct}
                    className="w-full h-2.5 bg-well rounded-full overflow-hidden border border-line/60"
                  >
                    <div
                      className="h-full bg-marker rounded-full transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-muted tabular-nums">
                    <span>{options.targetLabel}</span>
                    {progress && progress.evaluations > 0 && (
                      <span>Try {progress.evaluations}</span>
                    )}
                  </div>
                </div>

                {progress?.detail && (
                  <div className="rounded-control border border-line bg-well/60 px-3 py-2 text-xs text-muted tabular-nums" role="status">
                    {progress.detail}
                  </div>
                )}

                <Button type="button" variant="secondary" onClick={handleCancelRun}>
                  Cancel
                </Button>
              </div>
            )}

            {/* DONE PHASE */}
            {phase === 'done' && result && verdict && (
              <div className="space-y-4">
                <div className={presets.length <= 1 && result.previewUrl ? 'flex flex-col sm:flex-row gap-3 items-start' : ''}>
                  {presets.length <= 1 && result.previewUrl && (
                    <div className="shrink-0 w-full sm:w-36 rounded-control border border-line bg-paper p-1.5 flex items-center justify-center">
                      <img
                        src={result.previewUrl}
                        alt="Optimized preview"
                        className="max-h-36 w-full object-contain rounded-[3px]"
                      />
                    </div>
                  )}
                  <div
                    className={`flex-1 min-w-0 rounded-control border px-3.5 py-3 space-y-1 ${
                      verdict.tone === 'good'
                        ? 'border-ok/40 bg-ok/10'
                        : 'border-warn/40 bg-warn/10'
                    }`}
                    role="status"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-sm font-semibold ${
                          verdict.tone === 'good' ? 'text-ok' : 'text-warn'
                        }`}
                      >
                        {verdict.label}
                      </span>
                      <span className="text-xs text-muted tabular-nums">
                        Error {pct(result.score.total)}
                      </span>
                    </div>
                    <p className="text-xs text-ink leading-relaxed">{verdict.summary}</p>
                  </div>
                </div>

                {presets.length > 1 && (
                  <div className="space-y-2">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-medium text-muted">Choose an option</span>
                      <span className="text-[11px] text-muted">Click to switch immediately</span>
                    </div>
                    <div
                      className={`grid grid-cols-1 gap-2.5 ${
                        presets.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
                      }`}
                    >
                      {presets.map((alt, i) => {
                        const active = result.activePresetLabel === alt.label
                        return (
                          <button
                            key={alt.label}
                            type="button"
                            onClick={() => onSelectPreset(i)}
                            aria-pressed={active}
                            className={`text-left rounded-control border p-2 space-y-2 transition-colors ${
                              active
                                ? 'border-marker bg-marker/10 ring-1 ring-marker'
                                : 'border-line bg-well/50 hover:border-marker'
                            }`}
                          >
                            {alt.previewUrl && (
                              <div className="rounded-[4px] border border-line/70 bg-paper p-1 flex items-center justify-center aspect-[4/3] overflow-hidden">
                                <img
                                  src={alt.previewUrl}
                                  alt={`${alt.label} option preview`}
                                  className="max-h-full max-w-full object-contain"
                                />
                              </div>
                            )}
                            <div className="space-y-0.5 px-0.5">
                              <div className="flex items-center justify-between gap-1.5">
                                <span className="text-xs font-semibold text-ink capitalize">{alt.label}</span>
                                {active && (
                                  <span className="rounded bg-marker px-1.5 py-0.5 text-[10px] font-semibold text-marker-ink">
                                    Selected
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-muted tabular-nums">
                                ~{formatDuration(alt.seconds)} · {pct(alt.totalError)} err
                              </div>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}

                <div
                  className={`grid grid-cols-2 ${
                    result.score.colorError !== undefined ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                  } gap-x-3 gap-y-1.5 text-xs bg-well rounded-control px-3 py-2.5 border border-line tabular-nums`}
                >
                  {result.score.colorError !== undefined && (
                    <div>
                      <span className="text-muted">Color:</span>{' '}
                      <span className="text-ink font-medium">{((1 - result.score.colorError) * 100).toFixed(0)}%</span>
                    </div>
                  )}
                  <div>
                    <span className="text-muted">Tone:</span>{' '}
                    <span className="text-ink font-medium">{((1 - result.score.toneFar) * 100).toFixed(0)}%</span>
                  </div>
                  <div>
                    <span className="text-muted">Structure:</span>{' '}
                    <span className="text-ink font-medium">{((1 - result.score.ssim) * 100).toFixed(0)}%</span>
                  </div>
                  <div>
                    <span className="text-muted">Highlights:</span>{' '}
                    <span className="text-ink font-medium">{((1 - result.score.highlight) * 100).toFixed(0)}%</span>
                  </div>
                  <div>
                    <span className="text-muted">Peak passes:</span>{' '}
                    <span className="text-ink font-medium">{result.score.maxDose.toFixed(1)}×</span>
                  </div>
                </div>

                <p className="text-xs text-muted leading-relaxed">{result.summaryText}</p>

                {!result.withinTimeLimit && !options.unlimitedTime && (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      options.onUnlimitedChange(true)
                      handleStartRun({ overrideTimeLimitMin: null, feedback: appliedFeedback })
                    }}
                  >
                    Switch to Unlimited and re-run
                  </Button>
                )}

                {appliedFeedback && (appliedFeedback.region || appliedFeedback.issues.length > 0) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-marker/40 bg-marker/10 px-3 py-2 text-xs">
                    <span className="text-ink">
                      <span className="font-medium">Refined</span>
                      {appliedFeedback.region ? ' for selected area' : ''}
                      {appliedFeedback.issues.length > 0
                        ? `: ${appliedFeedback.issues.map(issueLabel).join(', ')}`
                        : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setFeedbackRegion(null)
                        setFeedbackIssues([])
                        setAppliedFeedback(null)
                        handleStartRun({ feedback: null })
                      }}
                      className="text-marker font-medium hover:underline shrink-0"
                    >
                      Reset &amp; re-run
                    </button>
                  </div>
                )}

                <p className="text-[11px] text-muted">
                  Applied to preview. Use Undo anytime to revert all optimized changes in one step.
                </p>

                <div className="space-y-2 pt-1">
                  {result.previewUrl && (
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => setPhase('feedback')}
                    >
                      {appliedFeedback ? 'Refine area again…' : 'Not happy with an area? Refine…'}
                    </Button>
                  )}
                  <div className="grid grid-cols-2 gap-2.5">
                    <Button type="button" variant="quiet" onClick={() => setPhase('configure')}>
                      Options
                    </Button>
                    <Button type="button" onClick={handleCloseDialog}>
                      Close
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* FEEDBACK / REFINE AREA PHASE */}
            {phase === 'feedback' && result && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-muted">
                    Drag on the preview to outline a problem area, then choose what should change.
                  </p>
                  {feedbackRegion && (
                    <button
                      type="button"
                      onClick={() => setFeedbackRegion(null)}
                      className="text-xs font-medium text-marker hover:underline shrink-0"
                    >
                      Clear area
                    </button>
                  )}
                </div>

                {result.previewUrl && (
                  <div className="flex justify-center rounded-control border border-line bg-well/60 p-2">
                    <div
                      onPointerDown={handleRegionPointerDown}
                      onPointerMove={handleRegionPointerMove}
                      onPointerUp={finishRegionDrag}
                      onPointerCancel={finishRegionDrag}
                      className="relative inline-block touch-none select-none cursor-crosshair rounded-[4px] bg-paper border border-line/80 overflow-hidden"
                    >
                      <img
                        ref={feedbackImgRef}
                        src={result.previewUrl}
                        alt="Drag to select an area to refine"
                        draggable={false}
                        className="block max-h-[42vh] w-auto max-w-full object-contain pointer-events-none"
                      />
                      {activeDrawBox && (
                        <div
                          aria-hidden="true"
                          className="absolute border-2 border-marker bg-marker/15 pointer-events-none rounded-[2px] shadow-sm"
                          style={{
                            left: `${activeDrawBox.x0 * 100}%`,
                            top: `${activeDrawBox.y0 * 100}%`,
                            width: `${(activeDrawBox.x1 - activeDrawBox.x0) * 100}%`,
                            height: `${(activeDrawBox.y1 - activeDrawBox.y0) * 100}%`,
                          }}
                        />
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-medium text-ink">What should change?</span>
                    <span className="text-[11px] text-muted">
                      {feedbackRegion ? 'Applies inside selected box' : 'Applies to whole drawing'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {visibleIssueOptions.map((opt) => {
                      const active = feedbackIssues.includes(opt.id)
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => toggleFeedbackIssue(opt.id)}
                          className={`min-h-9 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                            active
                              ? 'border-marker bg-marker text-marker-ink font-semibold'
                              : 'border-line bg-well text-ink font-medium hover:border-marker'
                          }`}
                        >
                          {opt.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <Button type="button" variant="secondary" onClick={() => setPhase('done')}>
                    Back
                  </Button>
                  <Button
                    type="button"
                    disabled={!canRunFeedback}
                    onClick={() =>
                      handleStartRun({
                        feedback: {
                          region: feedbackRegion,
                          issues: feedbackIssues,
                        },
                      })
                    }
                  >
                    Re-optimize
                  </Button>
                </div>
              </div>
            )}
          </div>
        </Sheet>
      )}
    </>
  )
}
