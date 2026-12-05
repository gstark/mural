import { useEffect, useRef, useState } from 'react'
import type { BackendState } from '../types'
import { rasterizeImage, type RasterImageState } from '../rasterControl'
import type { RendererDefinition, RendererParamValue } from '../renderers/index'
import { autoLevels, searchZigZag, type Candidate, type Evaluation } from '../renderers/zigZagOptimizer'
import { renderOnce } from '../hooks/useWorkerRenderer'
import { formatDuration } from '../hooks/useDrawingTime'
import { drawingSeconds, measureDrawing } from '../simulation/timeline'
import { showAlert } from './AlertModal'
import { Button } from './Button'
import { Slider } from './Slider'

interface Props {
  renderer: RendererDefinition
  imageState: RasterImageState
  params: Record<string, RendererParamValue>
  penWidthMm: number
  state: BackendState
  topDistance: number
  /** Steps/s of the Draw step. */
  drawSpeed: number
  disabled: boolean
  /** The search runs, or it ended. */
  onRunning: (running: boolean) => void
  /** The settings that the search found. */
  onFound: (params: Record<string, RendererParamValue>) => void
}

const percent = (toneError: number) => `${(toneError * 100).toFixed(1)} %`

/** The Optimize button of the zig-zag renderer, with its time limit. */
export function ZigZagOptimize({ renderer, imageState, params, penWidthMm, state, topDistance, drawSpeed, disabled, onRunning, onFound }: Props) {
  const [limitMin, setLimitMin] = useState(() => parseInt(localStorage.getItem('muralTimeLimitMin') ?? '60', 10) || 60)
  const [progress, setProgress] = useState<{ count: number; best: Evaluation | null } | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    localStorage.setItem('muralTimeLimitMin', String(limitMin))
  }, [limitMin])

  // A search that runs when the screen closes must stop.
  useEffect(() => () => abortRef.current?.abort(), [])

  async function optimize() {
    const abort = new AbortController()
    abortRef.current = abort
    setProgress({ count: 0, best: null })
    setNote(null)
    onRunning(true)
    try {
      // The tone curve of the renderer gives the print the tones of the image, so the search starts
      // from neutral tone settings and the full range of the image.
      const base = { ...params, ...autoLevels(await rasterizeImage(imageState)), brightness: 0, contrast: 0, gamma: 1, matchTones: true }
      const evaluate = async (candidate: Candidate) => {
        const result = await renderOnce(renderer, { imageState }, { ...base, ...candidate }, penWidthMm, state, abort.signal)
        const work = await measureDrawing(
          { commands: result.commands, topDistance, pulleyDiameter: state.pulleyDiameter, pusherPen: state.pusherPen, penDownAngle: state.savedPenDistance },
          abort.signal,
        )
        return { seconds: drawingSeconds(work, drawSpeed), toneError: result.toneError ?? 1 }
      }
      const found = await searchZigZag(evaluate, limitMin * 60, Number(params['lineSpacing'] ?? 5), (count, best) => setProgress({ count, best }))
      const { lineSpacing, amplitude, seconds, toneError } = found.best
      setNote(
        found.withinLimit
          ? `Optimized: spacing ${lineSpacing} mm, amplitude ${amplitude} mm, about ${formatDuration(seconds)}, tone error ${percent(toneError)}.` +
              (found.limited ? ' The time limit keeps the zig-zags low. A longer time limit gives a darker black.' : '')
          : `No render is within ${formatDuration(limitMin * 60)}. The fastest one needs about ${formatDuration(seconds)}.`,
      )
      onFound({ ...base, lineSpacing, amplitude })
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) await showAlert(`Optimize failed: ${err}`)
    } finally {
      setProgress(null)
      onRunning(false)
    }
  }

  return (
    <div className="space-y-3 border-t border-line pt-3">
      <Slider label="Time limit (min)" min={10} max={240} step={10} value={limitMin} onChange={setLimitMin} disabled={progress !== null} />
      {progress === null ? (
        <Button variant="secondary" onClick={() => void optimize()} disabled={disabled}>
          Optimize
        </Button>
      ) : (
        <Button variant="secondary" onClick={() => abortRef.current?.abort()}>
          Cancel
        </Button>
      )}
      <p className="text-xs text-muted" role="status">
        {progress !== null
          ? `Optimizing: render ${progress.count + 1}.` +
            (progress.best ? ` Best so far: about ${formatDuration(progress.best.seconds)}, tone error ${percent(progress.best.toneError)}.` : '')
          : note ??
            `Optimize sets the spacing, the amplitude and the tone settings. It looks for the print that is nearest to the image and takes at most this time at ${drawSpeed} steps/s.`}
      </p>
    </div>
  )
}
