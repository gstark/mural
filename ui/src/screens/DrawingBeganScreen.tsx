import { useEffect, useMemo, useRef, useState } from 'react'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { ProgressBar } from '../components/ProgressBar'
import { showErrorAlert } from '../components/AlertModal'
import { ApiError, clearDisplayPrompt, isMockMode, pauseDrawing, resumeDrawing, setDisplayPrompt, stopDrawing } from '../api'
import { useConnectionResync } from '../connection'
import { checkEnded, useDrawingStatus, type DrawingView, type ViewEnd } from '../drawingStatus'
import { formatCompactDuration, formatDuration, useMultiPassWork } from '../hooks/useDrawingTime'
import {
  buildTimeline,
  doneSvgPath,
  drawingSeconds,
  plannedSvgPath,
  remainingSeconds,
  type Timeline,
} from '../simulation/timeline'
import type { BackendState } from '../types'
import { loadSavedPaperUnit, type PaperLayout } from '../paper'
import { PassPenBanner } from '../components/PassPenBanner'
import { drawBadgeLabel, paperBadgeLabel, SvgPillBadge } from '../components/PaperSizeBadges'
import { VirtualBotViewport } from '../components/VirtualBotPanel'
import { formatPenSpec } from '../penWidth'
import {
  LAYER_ROLE_LABELS,
  commandsToSvgPath,
  currentPassLayer,
  markPassCompleted,
  nextRemainingPassIndex,
  oledSwapPromptLines,
  passColorHex,
  passDisplayName,
  type MultiPassJob,
} from '../multiPass'

interface Props {
  /** Board-issued ID of the drawing to follow, or null until the first /getState or status. */
  drawingId: number | null
  /** Board state (geometry, pen mode) used to build the timeline on the uploading page. */
  state: BackendState | null
  /** Commands uploaded from this page. null on other devices or after a reload. */
  commands: string[] | null
  /** Speed [steps/s] selected when starting the drawing from this page. */
  speed: number
  /** Active paper layout when in Paper mode (shows paper & drawing area borders). */
  paperLayout?: PaperLayout | null
  /** Active wall color for the embedded Virtual Bot viewport in dev mode. */
  wallColor?: string | null
  /** Active multi-pass job when drawing one pass of a multi-pen drawing. */
  multiPassJob?: MultiPassJob | null
  /** Advance to another pass at home (uploads the chosen pass and opens the pen-swap step). */
  onAdvancePass?: (
    drawingId: number | null,
    nextPassIndex: number,
    currentOutcome: 'completed' | 'skipped' | 'none',
    skipIndices?: number[],
  ) => Promise<void>
  /** Mural is at home after the drawing: go on to the next drawing. Resolves when that is done or failed. */
  onContinue: (drawingId: number | null) => Promise<void>
}

// Shows what the board reports while it draws, with pause, resume and stop.
export function DrawingBeganScreen({
  drawingId,
  state,
  commands,
  speed,
  paperLayout = null,
  wallColor = null,
  multiPassJob = null,
  onAdvancePass,
  onContinue,
}: Props) {
  const view = useDrawingStatus(drawingId)
  const { status, end } = view
  const resync = useConnectionResync()
  const initialResync = useRef(resync)
  const [devViewMode, setDevViewMode] = useState<'bot' | 'map'>('bot')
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

  async function handleAdvancePass(
    nextPassIndex: number,
    currentOutcome: 'completed' | 'skipped' | 'none',
    skipIndices?: number[],
  ) {
    if (!onAdvancePass) return
    setContinuing(true)
    try {
      await onAdvancePass(view.drawingId, nextPassIndex, currentOutcome, skipIndices)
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

  const activePass = currentPassLayer(multiPassJob)
  const isMultiPass = Boolean(multiPassJob && multiPassJob.layers.length > 1 && activePass)
  const multiPassWorks = useMultiPassWork(isMultiPass && multiPassJob ? multiPassJob.layers : null, state)
  const passSeconds = useMemo(
    () => (multiPassWorks ? multiPassWorks.map((w) => (w ? drawingSeconds(w, speed) : null)) : null),
    [multiPassWorks, speed],
  )

  const completedUnderlays = useMemo(() => {
    if (!multiPassJob || multiPassJob.completedIndices.length === 0) return []
    const out: Array<{ id: string; color: string; d: string; maxY: number }> = []
    for (const idx of multiPassJob.completedIndices) {
      if (idx === multiPassJob.activePassIndex) continue
      const layer = multiPassJob.layers[idx]
      if (!layer) continue
      const path = commandsToSvgPath(layer.commands)
      if (!path.d) continue
      out.push({ id: layer.id, color: passColorHex(layer), d: path.d, maxY: path.maxY })
    }
    return out
  }, [multiPassJob])

  const swapPrompt = useMemo<[string, string] | null>(() => {
    if (!end || !isMultiPass || !multiPassJob || !activePass) return null
    if ('restarted' in end || 'ended' in end || !end.atHome) return null
    const passSucceeded = !end.stopped && !end.error
    const projectedJob = passSucceeded ? markPassCompleted(multiPassJob) : multiPassJob
    const nextIdx = nextRemainingPassIndex(projectedJob)
    if (nextIdx === null) return null
    return oledSwapPromptLines(projectedJob, nextIdx, { swap: true })
  }, [end, isMultiPass, multiPassJob, activePass])

  const swapLine1 = swapPrompt?.[0] ?? null
  const swapLine2 = swapPrompt?.[1] ?? ''
  useEffect(() => {
    if (!swapLine1) return
    void setDisplayPrompt(swapLine1, swapLine2, true)
    return () => {
      void clearDisplayPrompt()
    }
  }, [swapLine1, swapLine2])

  if (end) {
    const cleanHomeFinish = !('restarted' in end) && !('ended' in end) && end.atHome
    const passSucceeded = cleanHomeFinish && !end.stopped && !end.error
    if (isMultiPass && multiPassJob && activePass && onAdvancePass && !('restarted' in end) && !('ended' in end)) {
      const projectedJob = passSucceeded ? markPassCompleted(multiPassJob) : multiPassJob
      const nextIdx = nextRemainingPassIndex(projectedJob)
      const nextLayer = nextIdx !== null ? projectedJob.layers[nextIdx] : null
      const afterSkipIdx = nextIdx !== null ? nextRemainingPassIndex(projectedJob, nextIdx) : null
      const doneSet = new Set(projectedJob.completedIndices)
      const skipSet = new Set(projectedJob.skippedIndices)
      const currentOutcome: 'completed' | 'skipped' | 'none' = passSucceeded ? 'completed' : 'none'
      const total = projectedJob.layers.length
      const passNum = activePass.passIndex + 1

      const title =
        nextLayer !== null
          ? end.stopped
            ? `Pass ${passNum} of ${total} stopped at home`
            : `Pass ${passNum} of ${total} finished — swap pen`
          : passSucceeded
            ? `All ${total} passes complete!`
            : endTitle(end)

      return (
        <Card title={title}>
          {isMockMode() && (
            <VirtualBotViewport
              paperLayout={paperLayout}
              wallColor={wallColor}
              heightClass="h-[min(42dvh,360px)]"
              showHeader
            />
          )}
          <p className="text-muted leading-relaxed max-w-[60ch]">
            {end.error && <>Mural could not make a move ({end.error}). </>}
            {end.atHome
              ? nextLayer
                ? 'Mural is back at home and holding its position — no new homing is needed. Upload the next pass to park the pen holder at loading depth for the swap.'
                : 'Mural is back at home and keeps its position. Every planned pen pass is complete.'
              : 'Mural did not get back to its home position. Check the pen and belts before starting the next pass.'}
          </p>

          {nextLayer && (
            <div className="rounded-control border border-marker/60 bg-marker/10 p-3.5 flex items-center gap-3">
              <span
                className="w-9 h-9 rounded-full border-2 border-ink/25 shadow-sm shrink-0"
                style={{ backgroundColor: passColorHex(nextLayer) }}
              />
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-marker">
                  Next pen · Pass {nextLayer.passIndex + 1} of {total}
                </p>
                <p className="font-semibold text-ink truncate">
                  {passDisplayName(nextLayer)}
                  <span className="ml-1.5 text-xs font-normal text-muted">
                    ({LAYER_ROLE_LABELS[nextLayer.role]})
                  </span>
                </p>
                <p className="text-xs text-muted">
                  {formatPenSpec(nextLayer.pen)}
                  {nextLayer.pen.inkType === 'opaque' ? ' · Opaque paint' : ' · Translucent dye'}
                </p>
              </div>
            </div>
          )}

          <div className="rounded-control border border-line bg-well/50 p-3 space-y-1.5 text-xs">
            <p className="font-medium text-ink">Pass checklist</p>
            {projectedJob.layers.map((layer, idx) => {
              const isDone = doneSet.has(idx)
              const isSkipped = skipSet.has(idx)
              const isNext = idx === nextIdx
              return (
                <div
                  key={layer.id}
                  className={`flex items-center gap-2 rounded-[6px] border px-2.5 py-1.5 ${
                    isNext
                      ? 'border-marker bg-plaster'
                      : isDone
                        ? 'border-ok/40 bg-ok/5'
                        : 'border-line/70 bg-plaster/60'
                  }`}
                >
                  <span className="text-[11px] font-semibold tabular-nums text-muted w-5 shrink-0">
                    #{idx + 1}
                  </span>
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-ink/25 shrink-0"
                    style={{ backgroundColor: passColorHex(layer) }}
                  />
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-ink">{passDisplayName(layer)}</span>
                    <span className="ml-1.5 text-muted">{formatPenSpec(layer.pen)}</span>
                    {passSeconds?.[idx] != null && (
                      <span className="ml-1.5 text-muted tabular-nums">
                        · ~{formatCompactDuration(passSeconds[idx]!)}
                      </span>
                    )}
                  </div>
                  <span
                    className={`text-[11px] font-medium shrink-0 ${
                      isDone ? 'text-ok' : isNext ? 'text-marker' : 'text-muted'
                    }`}
                  >
                    {isDone ? 'Done' : isSkipped ? 'Skipped' : isNext ? 'Next' : 'Pending'}
                  </span>
                  {end.atHome && (
                    <button
                      type="button"
                      disabled={continuing}
                      onClick={() => void handleAdvancePass(idx, currentOutcome)}
                      className="px-2 py-0.5 rounded border border-line bg-well text-ink hover:border-marker disabled:opacity-40 shrink-0"
                    >
                      {isDone ? 'Re-run' : 'Run'}
                    </button>
                  )}
                </div>
              )
            })}
          </div>

          <div className="space-y-2.5">
            {nextLayer && end.atHome ? (
              <>
                <Button
                  onClick={() => void handleAdvancePass(nextIdx!, currentOutcome)}
                  disabled={continuing}
                >
                  {continuing
                    ? 'Preparing next pass…'
                    : `Upload & swap pen for Pass ${nextLayer.passIndex + 1} (${passDisplayName(nextLayer)})`}
                </Button>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => void handleAdvancePass(activePass.passIndex, 'none')}
                    disabled={continuing}
                  >
                    Re-run Pass {passNum}
                  </Button>
                  {afterSkipIdx !== null && afterSkipIdx !== nextIdx ? (
                    <Button
                      variant="secondary"
                      onClick={() => void handleAdvancePass(afterSkipIdx, currentOutcome, [nextIdx!])}
                      disabled={continuing}
                    >
                      Skip Pass {nextLayer.passIndex + 1}
                    </Button>
                  ) : (
                    <Button variant="secondary" onClick={() => void handleContinue()} disabled={continuing}>
                      Finish job
                    </Button>
                  )}
                </div>
                {afterSkipIdx !== null && afterSkipIdx !== nextIdx && (
                  <Button variant="quiet" onClick={() => void handleContinue()} disabled={continuing}>
                    Finish drawing early
                  </Button>
                )}
              </>
            ) : (
              <>
                <Button onClick={() => void handleContinue()} disabled={continuing}>
                  Choose the next drawing
                </Button>
                {end.atHome && (
                  <Button
                    variant="secondary"
                    onClick={() => void handleAdvancePass(activePass.passIndex, 'none')}
                    disabled={continuing}
                  >
                    Re-run Pass {passNum} ({passDisplayName(activePass)})
                  </Button>
                )}
              </>
            )}
          </div>
        </Card>
      )
    }

    return (
      <Card title={endTitle(end)}>
        {isMockMode() && (
          <VirtualBotViewport
            paperLayout={paperLayout}
            wallColor={wallColor}
            heightClass="h-[min(46dvh,400px)]"
            showHeader
          />
        )}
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
    <Card
      title={
        returningHome
          ? isMultiPass && activePass
            ? `Pass ${activePass.passIndex + 1} done — going home`
            : 'Mural goes home'
          : paused
            ? 'The drawing is paused'
            : isMultiPass && activePass
              ? `Drawing Pass ${activePass.passIndex + 1} of ${multiPassJob!.layers.length}`
              : 'Mural is drawing'
      }
    >
      {isMultiPass && multiPassJob && activePass && (
        <PassPenBanner
          job={multiPassJob}
          heading={`Pass ${activePass.passIndex + 1} of ${multiPassJob.layers.length}`}
          passSeconds={passSeconds}
          speedSteps={speed}
          compact
        />
      )}
      {status ? (
        <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1.3fr)_minmax(18rem,1fr)] lg:gap-8 lg:items-start">
          <div className="min-w-0 order-2 lg:order-1 space-y-2.5">
            {isMockMode() && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted">Live view</span>
                <div className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setDevViewMode('bot')}
                    className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
                      devViewMode === 'bot' ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Virtual Bot
                  </button>
                  <button
                    type="button"
                    onClick={() => setDevViewMode('map')}
                    className={`px-2.5 py-1 rounded-control font-medium transition-colors ${
                      devViewMode === 'map' ? 'bg-marker text-white' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Path map
                  </button>
                </div>
              </div>
            )}
            {isMockMode() && devViewMode === 'bot' ? (
              <VirtualBotViewport
                paperLayout={paperLayout}
                wallColor={wallColor}
                heightClass="h-[min(56dvh,460px)]"
                showHeader
              />
            ) : (
              <DrawingMap
                view={view}
                timeline={timeline}
                planned={planned}
                paperLayout={paperLayout}
                activeColor={activePass ? passColorHex(activePass) : undefined}
                completedUnderlays={completedUnderlays}
              />
            )}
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

// The drawing area from above the wall: completed passes underneath (colored), the full planned
// path when available (grey), the lines drawn so far (ink / active pen color), plus the pen.
function DrawingMap({
  view,
  timeline,
  planned,
  paperLayout = null,
  activeColor,
  completedUnderlays = [],
}: {
  view: DrawingView
  timeline: Timeline | null
  planned: { d: string; maxY: number } | null
  paperLayout?: PaperLayout | null
  activeColor?: string
  completedUnderlays?: Array<{ id: string; color: string; d: string; maxY: number }>
}) {
  const status = view.status!
  if (!(status.width > 0)) return null
  const done =
    timeline && status.commandIndex !== undefined ? doneSvgPath(timeline, status.commandIndex, status) : null
  const usePaperCanvas = Boolean(activeColor || completedUnderlays.length > 0)
  const unit = loadSavedPaperUnit()
  // The home position can be below a short drawing, so the pen must stay inside the picture.
  const height = Math.max(
    status.height,
    status.y,
    paperLayout ? paperLayout.paperTop + paperLayout.paperHeight : 0,
    planned?.maxY ?? 0,
    ...completedUnderlays.map((u) => u.maxY),
    ...view.strokes.map(lowest),
  )
  const pad = status.width * 0.03
  const padBottom = paperLayout ? Math.max(pad, status.width * 0.075) : pad
  const badgeFs = Math.max(12, status.width * 0.025)
  return (
    <svg
      viewBox={`${-pad} ${-pad} ${status.width + 2 * pad} ${height + pad + padBottom}`}
      className="w-full rounded-control border border-line bg-wall"
      role="img"
      aria-label={`Pen at ${Math.round(status.x)} mm from the left and ${Math.round(status.y)} mm from the top`}
    >
      <rect
        width={status.width}
        height={status.height}
        className={`${usePaperCanvas ? 'fill-paper' : 'fill-plaster'} stroke-line`}
        strokeDasharray="6 4"
        vectorEffect="non-scaling-stroke"
      />
      {paperLayout && (
        <>
          <rect
            x={paperLayout.paperLeft}
            y={paperLayout.paperTop}
            width={paperLayout.paperWidth}
            height={paperLayout.paperHeight}
            className="fill-paper stroke-ink/75"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
          <rect
            x={paperLayout.canvasLeft}
            y={paperLayout.canvasTop}
            width={paperLayout.canvasWidth}
            height={paperLayout.canvasHeight}
            className="fill-none stroke-marker"
            strokeWidth="1.4"
            strokeDasharray="6 4"
            vectorEffect="non-scaling-stroke"
          />
          <SvgPillBadge
            cx={paperLayout.canvasLeft + paperLayout.canvasWidth / 2}
            cy={
              paperLayout.canvasTop - paperLayout.paperTop >= badgeFs * 2.1
                ? paperLayout.canvasTop - badgeFs * 1.15
                : paperLayout.canvasTop + badgeFs * 1.15
            }
            text={drawBadgeLabel(paperLayout, unit)}
            fontSize={badgeFs}
            variant="draw"
          />
          <SvgPillBadge
            cx={paperLayout.paperLeft + paperLayout.paperWidth / 2}
            cy={paperLayout.paperTop + paperLayout.paperHeight + badgeFs * 1.35}
            text={paperBadgeLabel(paperLayout, unit)}
            fontSize={badgeFs}
            variant="paper"
          />
        </>
      )}
      {completedUnderlays.map((layer) => (
        <path
          key={layer.id}
          d={layer.d}
          fill="none"
          stroke={layer.color}
          strokeOpacity={0.72}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {planned && planned.d && (
        <path
          d={planned.d}
          className="fill-none stroke-line"
          strokeOpacity={usePaperCanvas ? 0.5 : 1}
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
            className={activeColor ? 'fill-none' : 'fill-none stroke-ink'}
            style={activeColor ? { stroke: activeColor } : undefined}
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
            className={activeColor ? 'fill-none' : 'fill-none stroke-ink'}
            style={activeColor ? { stroke: activeColor } : undefined}
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        ))
      )}
      {activeColor ? (
        <>
          <circle
            cx={status.x}
            cy={status.y}
            r={pad * 0.68}
            fill="none"
            stroke="#111827"
            strokeOpacity={0.55}
            strokeWidth="2.5"
            vectorEffect="non-scaling-stroke"
          />
          <circle
            cx={status.x}
            cy={status.y}
            r={pad * 0.6}
            fill={status.penDown ? activeColor : '#ffffff'}
            stroke={activeColor}
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        </>
      ) : (
        <circle
          cx={status.x}
          cy={status.y}
          r={pad * 0.6}
          className={`stroke-marker ${status.penDown ? 'fill-marker' : 'fill-plaster'}`}
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  )
}

function lowest(points: number[]): number {
  let y = 0
  for (let i = 1; i < points.length; i += 2) y = Math.max(y, points[i])
  return y
}
