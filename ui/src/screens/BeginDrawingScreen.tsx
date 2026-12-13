import { useState, useEffect, useMemo, useRef } from 'react'
import { UndoControls } from '../components/UndoControls'
import { run, doneWithPhase, traceFrame, drawRegistrationMarks, stopTrace, getState, isMockMode } from '../api'
import type { BackendState } from '../types'
import { DEFAULT_REGISTRATION_MARK_MM, formatDual, formatPaperSize, loadSavedPaperUnit, type PaperLayout } from '../paper'
import { createJobArchive } from '../jobArchive'
import { Card } from '../components/Card'
import { showErrorAlert } from '../components/AlertModal'
import { Button } from '../components/Button'
import { Slider } from '../components/Slider'
import { DrawingSimulation } from '../components/DrawingSimulation'
import { formatDuration, useDrawingWork } from '../hooks/useDrawingTime'
import { formatPenSpec, loadSavedPenWidth, type PenSpec } from '../penWidth'
import { drawingBounds, drawingSeconds } from '../simulation/timeline'

// The limits of the firmware: MAX_SPEED is moveSpeedSteps in src/movement.h, and HEAVY_SPEED is
// LoadRamp::heavySpeed in src/motionprofile.h, the top speed of long lines and of a heavy belt load.
const MAX_SPEED = 2000
const HEAVY_SPEED = 1500

interface Props {
  state: BackendState
  /** The commands that this page sent to Mural. null after a reload: the board keeps them only on its SD card. */
  commands: string[] | null
  /** True while the drawing is saved to the library. Mural refuses the save while it draws. */
  librarySaving: boolean
  /** Active paper layout when in Paper mode (null in Full wall mode). */
  paperLayout?: PaperLayout | null
  /** Drawing pen tip size [mm] this job was rendered for, when known. */
  penWidthMm?: number | null
  /** Full physical pen specification this job was rendered for, when known. */
  penSpec?: PenSpec | null
  /** True when the uploaded commands are standalone paper registration marks. */
  isRegistrationMarks?: boolean
  /** Suggested name for offline job archive export (e.g. source image filename). */
  jobName?: string | null
  /** Optional rendered preview PNG data URL to embed inside the offline job archive. */
  previewDataUrl?: string | null
  rendererId?: string | null
  inputType?: 'svg' | 'raster' | null
  onBegin: (drawingId: number | null, speed: number) => void
  onReset: (state: BackendState) => void
}

export function BeginDrawingScreen({
  state,
  commands,
  librarySaving,
  paperLayout = null,
  penWidthMm = null,
  penSpec = null,
  isRegistrationMarks = false,
  jobName = null,
  previewDataUrl = null,
  rendererId = null,
  inputType = null,
  onBegin,
  onReset,
}: Props) {
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [exportedFile, setExportedFile] = useState<string | null>(null)
  const [archiveName, setArchiveName] = useState(() =>
    (jobName ?? '').replace(/\.[^.]+$/, '').trim() || 'Mural drawing',
  )
  const [tracing, setTracing] = useState(state.tracing === true)
  const [traceMode, setTraceMode] = useState<'frame' | 'paper' | 'marks' | null>(state.tracing ? 'frame' : null)
  const [stoppingTrace, setStoppingTrace] = useState(false)
  const [simulating, setSimulating] = useState(false)
  const topDistance = state.topDistance !== undefined && state.topDistance > 0 ? state.topDistance : null
  const [speed, setSpeed] = useState<number>(() =>
    parseInt(localStorage.getItem('muralSpeed') ?? '650', 10)
  )
  const [speedUndoStack, setSpeedUndoStack] = useState<number[]>([])
  const [speedRedoStack, setSpeedRedoStack] = useState<number[]>([])

  function handleSpeedChange(next: number) {
    if (next === speed) return
    setSpeedUndoStack((prev) => [...prev.slice(-49), speed])
    setSpeedRedoStack([])
    setSpeed(next)
  }

  function handleUndoSpeed() {
    if (speedUndoStack.length === 0) return
    const previous = speedUndoStack[speedUndoStack.length - 1]
    setSpeedUndoStack((prev) => prev.slice(0, -1))
    setSpeedRedoStack((prev) => [...prev.slice(-49), speed])
    setSpeed(previous)
  }

  function handleRedoSpeed() {
    if (speedRedoStack.length === 0) return
    const next = speedRedoStack[speedRedoStack.length - 1]
    setSpeedRedoStack((prev) => prev.slice(0, -1))
    setSpeedUndoStack((prev) => [...prev.slice(-49), speed])
    setSpeed(next)
  }

  const undoSpeedRef = useRef(handleUndoSpeed)
  undoSpeedRef.current = handleUndoSpeed
  const redoSpeedRef = useRef(handleRedoSpeed)
  redoSpeedRef.current = handleRedoSpeed

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undoSpeedRef.current()
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault()
        redoSpeedRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    localStorage.setItem('muralSpeed', String(speed))
  }, [speed])

  useEffect(() => {
    if (state.tracing) setTracing(true)
  }, [state.tracing])

  useEffect(() => {
    if (!tracing) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    async function poll() {
      try {
        const s = await getState()
        if (cancelled) return
        if (!s.tracing && !s.moving) {
          setTracing(false)
          setTraceMode(null)
          setStoppingTrace(false)
          return
        }
      } catch {
        // Keep polling on transient network hiccups; the board stays safe.
      }
      if (!cancelled) {
        timer = setTimeout(poll, 500)
      }
    }

    timer = setTimeout(poll, 500)
    return () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
    }
  }, [tracing])

  // null after a reload: the page then has no commands to measure.
  const drawingWork = useDrawingWork(commands, state)
  // The plan of all lines at this speed. A large drawing has 100000 lines and more.
  const drawingSec = useMemo(() => (drawingWork ? drawingSeconds(drawingWork, speed) : null), [drawingWork, speed])
  const bounds = useMemo(() => (commands ? drawingBounds(commands) : null), [commands])

  const controlsDisabled = busy || tracing

  function handleDownloadCommands() {
    if (!commands || commands.length === 0) return
    const blob = new Blob([commands.join('\n')], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = isRegistrationMarks ? 'registration-marks.txt' : 'mural-commands.txt'
    a.click()
    URL.revokeObjectURL(url)
  }

  async function handleDownloadArchive() {
    if (!commands || commands.length === 0 || !topDistance) return
    setExporting(true)
    try {
      const { blob, filename } = await createJobArchive({
        name: archiveName.trim() || 'Mural drawing',
        topDistance,
        safeXFraction: state.safeXFraction,
        safeYFraction: state.safeYFraction,
        paper: paperLayout ? paperLayout.paper : null,
        penSpec,
        penWidthMm,
        speed,
        rendererId,
        inputType,
        commands: commands.join('\n'),
        previewDataUrl,
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
      setExportedFile(filename)
    } catch (e) {
      void showErrorAlert(`Failed to create job archive: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setExporting(false)
    }
  }

  async function handleBegin() {
    setBusy(true)
    let drawingId: number | null = null
    try {
      const answer = await run(speed)
      if (typeof answer?.id === 'number') drawingId = answer.id
    } catch (e) {
      setBusy(false)
      // showErrorAlert never resolves, so do not await it.
      void showErrorAlert(e instanceof Error ? e.message : 'Failed to start the drawing')
      return
    }
    onBegin(drawingId, speed)
  }

  async function handleTraceFrame() {
    setTracing(true)
    setTraceMode('frame')
    try {
      const next = await traceFrame(bounds ?? undefined)
      if (!next.tracing && !next.moving) {
        setTracing(false)
        setTraceMode(null)
      }
    } catch (e) {
      setTracing(false)
      setTraceMode(null)
      void showErrorAlert(e instanceof Error ? e.message : 'Failed to trace the drawing frame')
    }
  }

  async function handleTracePaper() {
    if (!paperLayout) return
    setTracing(true)
    setTraceMode('paper')
    try {
      const next = await traceFrame({
        minX: paperLayout.paperCorners.tl.x,
        minY: paperLayout.paperCorners.tl.y,
        maxX: paperLayout.paperCorners.br.x,
        maxY: paperLayout.paperCorners.br.y,
      })
      if (!next.tracing && !next.moving) {
        setTracing(false)
        setTraceMode(null)
      }
    } catch (e) {
      setTracing(false)
      setTraceMode(null)
      void showErrorAlert(e instanceof Error ? e.message : 'Failed to trace the paper outline')
    }
  }

  async function handlePrintRegistrationMarks() {
    if (!paperLayout) return
    setTracing(true)
    setTraceMode('marks')
    try {
      const next = await drawRegistrationMarks(
        {
          minX: paperLayout.paperCorners.tl.x,
          minY: paperLayout.paperCorners.tl.y,
          maxX: paperLayout.paperCorners.br.x,
          maxY: paperLayout.paperCorners.br.y,
        },
        DEFAULT_REGISTRATION_MARK_MM,
      )
      if (!next.tracing && !next.moving) {
        setTracing(false)
        setTraceMode(null)
      }
    } catch (e) {
      setTracing(false)
      setTraceMode(null)
      void showErrorAlert(e instanceof Error ? e.message : 'Failed to print registration marks')
    }
  }

  async function handleStopTrace() {
    setStoppingTrace(true)
    try {
      await stopTrace()
    } catch (e) {
      setStoppingTrace(false)
      void showErrorAlert(e instanceof Error ? e.message : 'Failed to stop the frame trace')
    }
  }

  async function handleReset() {
    setBusy(true)
    await doneWithPhase()
    location.reload()
  }

  const offlineExport = isMockMode() && !isRegistrationMarks
  const unit = useMemo(loadSavedPaperUnit, [])
  const commandBytes = useMemo(
    () => (commands ? new TextEncoder().encode(commands.join('\n')).byteLength : 0),
    [commands],
  )

  return (
    <Card
      title={
        offlineExport
          ? 'Export offline job'
          : isRegistrationMarks
            ? 'Ready to print registration marks'
            : 'Ready to draw'
      }
      subtitle={
        offlineExport
          ? 'Download a .zip archive with your wall setup, paper layout, and drawing instructions, then load it on Mural.'
          : isRegistrationMarks
            ? 'Draws 4 corner L-marks and 4 side center marks on the wall so you know where to place the paper.'
            : 'The drawing is on Mural and checked. Stay near the wall for the first lines.'
      }
    >
      <div className="space-y-2">
        <div className="flex justify-end">
          <UndoControls
            canUndo={speedUndoStack.length > 0}
            onUndo={handleUndoSpeed}
            canRedo={speedRedoStack.length > 0}
            onRedo={handleRedoSpeed}
            disabled={controlsDisabled}
          />
        </div>
        <Slider
          label="Speed (steps/s)"
          min={300}
          max={MAX_SPEED}
          step={50}
          value={speed}
          onChange={handleSpeedChange}
          commitOnRelease
        />
      </div>
      {commands && topDistance && (
        <p className="text-sm text-muted" role="status">
          Drawing time:{' '}
          {drawingSec !== null ? (
            <span className="text-ink font-medium">about {formatDuration(drawingSec)}</span>
          ) : (
            'calculating…'
          )}
        </p>
      )}
      {speed > HEAVY_SPEED && (
        <p className="text-sm text-muted">
          Mural draws faster than {HEAVY_SPEED} only on zig-zag lines in the lower middle of the wall, where the belts
          carry less. Long lines, and all lines near the top and the sides, draw at {HEAVY_SPEED}.
        </p>
      )}
      {tracing && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-muted" role="status">
          <div className="w-4 h-4 shrink-0 border-2 border-line border-t-marker rounded-full animate-spin" />
          <span>
            {stoppingTrace
              ? 'Stopping and going home…'
              : traceMode === 'marks'
                ? 'Printing paper registration marks (pen down)…'
                : traceMode === 'paper'
                  ? 'Tracing the paper outline with the pen up…'
                  : 'Tracing the drawing frame with the pen up…'}
          </span>
        </div>
      )}
      {tracing && (
        <Button variant="secondary" onClick={handleStopTrace} disabled={stoppingTrace}>
          {stoppingTrace ? 'Going home…' : 'Stop and go home'}
        </Button>
      )}
      {!isRegistrationMarks && (penSpec !== null || penWidthMm !== null) && (
        <div className="rounded-lg border border-line bg-surface px-3 py-2 text-sm text-muted">
          Prepared for a <span className="text-ink font-medium">{formatPenSpec(penSpec, penWidthMm ?? undefined)}</span> pen. Load a matching pen before starting so the print matches the preview.
        </div>
      )}
      {librarySaving && (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-muted" role="status">
          <div className="w-4 h-4 shrink-0 border-2 border-line border-t-marker rounded-full animate-spin" />
          <span>Saving the drawing to the library…</span>
        </div>
      )}
      {isMockMode() ? (
        <>
          {topDistance && (
            <div className="rounded-control border border-line bg-well/50 p-3.5 space-y-2 text-sm">
              <p className="font-medium text-ink">Included in archive</p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
                <dt className="text-muted">Pin distance</dt>
                <dd className="text-ink tabular-nums">{formatDual(topDistance, unit)}</dd>
                <dt className="text-muted">Surface</dt>
                <dd className="text-ink">
                  {paperLayout
                    ? `Paper · ${formatPaperSize(paperLayout.paper, unit)} (${formatDual(paperLayout.wallTopBelowNailsMm, unit)} drop)`
                    : 'Full wall'}
                </dd>
                {(penSpec || penWidthMm) && (
                  <>
                    <dt className="text-muted">Pen</dt>
                    <dd className="text-ink">{formatPenSpec(penSpec, penWidthMm ?? undefined)}</dd>
                  </>
                )}
                {commands && (
                  <>
                    <dt className="text-muted">Instructions</dt>
                    <dd className="text-ink tabular-nums">
                      {commands.length.toLocaleString('en-US')} lines ({Math.max(1, Math.round(commandBytes / 1024))} KB)
                    </dd>
                  </>
                )}
              </dl>
            </div>
          )}
          <label className="block space-y-1.5">
            <span className="text-sm text-muted">Job name</span>
            <input
              value={archiveName}
              onChange={(e) => setArchiveName(e.target.value)}
              placeholder="Mural drawing"
              className="w-full bg-well border border-line text-ink rounded-control px-4 py-3 placeholder:text-muted"
            />
          </label>
          {commands && commands.length > 0 && topDistance && (
            <Button onClick={handleDownloadArchive} disabled={controlsDisabled || exporting}>
              {exporting ? 'Building archive…' : 'Download job archive (.zip)'}
            </Button>
          )}
          {exportedFile && (
            <p className="text-sm text-ok text-center" role="status">
              Saved <span className="font-mono">{exportedFile}</span>. Load it on Mural&apos;s landing page to draw.
            </p>
          )}
          {commands && topDistance && (
            <Button variant="secondary" onClick={() => setSimulating(true)} disabled={controlsDisabled}>
              Preview drawing path
            </Button>
          )}
          {commands && commands.length > 0 && (
            <Button variant="quiet" onClick={handleDownloadCommands} disabled={controlsDisabled}>
              Download commands only (.txt)
            </Button>
          )}
        </>
      ) : (
        <>
          <Button onClick={handleBegin} disabled={controlsDisabled || librarySaving}>
            {busy
              ? 'Starting…'
              : librarySaving
                ? 'Saving to the library…'
                : isRegistrationMarks
                  ? 'Start printing registration marks'
                  : 'Start drawing'}
          </Button>
          {paperLayout && !isRegistrationMarks && (
            <div className="space-y-1.5">
              <Button variant="secondary" onClick={handlePrintRegistrationMarks} disabled={controlsDisabled}>
                {tracing && traceMode === 'marks' ? 'Printing registration marks…' : 'Print registration marks (pen down)'}
              </Button>
              <p className="text-xs text-muted">
                Paper mode ({formatPaperSize(paperLayout.paper)}): draws 4 corner L-marks and 4 side center marks on the wall before the print so you know where to place the paper.
              </p>
            </div>
          )}
          {paperLayout && !isRegistrationMarks ? (
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={handleTracePaper} disabled={controlsDisabled}>
                {tracing && traceMode === 'paper' ? 'Tracing paper…' : 'Trace paper (pen up)'}
              </Button>
              <Button variant="secondary" onClick={handleTraceFrame} disabled={controlsDisabled}>
                {tracing && traceMode === 'frame' ? 'Tracing drawing…' : 'Trace drawing (pen up)'}
              </Button>
            </div>
          ) : (
            <Button variant="secondary" onClick={handleTraceFrame} disabled={controlsDisabled}>
              {tracing && traceMode === 'frame' ? 'Tracing frame…' : 'Trace frame (pen up)'}
            </Button>
          )}
          {commands && topDistance && (
            <Button variant="secondary" onClick={() => setSimulating(true)} disabled={controlsDisabled}>
              Preview drawing path
            </Button>
          )}
        </>
      )}
      {simulating && commands && topDistance && (
        <DrawingSimulation
          commands={commands}
          topDistance={topDistance}
          pulleyDiameter={state.pulleyDiameter}
          pusherPen={state.pusherPen}
          penDownAngle={state.savedPenDistance}
          speed={speed}
          penWidthMm={penWidthMm ?? loadSavedPenWidth()}
          onClose={() => setSimulating(false)}
        />
      )}
      <Button variant="quiet" onClick={handleReset} disabled={controlsDisabled}>
        Start over
      </Button>
    </Card>
  )
}

