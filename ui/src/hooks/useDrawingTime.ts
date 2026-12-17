import { useEffect, useState } from 'react'
import type { BackendState } from '../types'
import type { MultiPassLayer } from '../multiPass'
import { measureDrawing, type DrawingWork } from '../simulation/timeline'

/** The speed that the Draw step starts with, in steps/s: the last choice of the user, or 650. */
export function savedDrawSpeed(): number {
  return parseInt(localStorage.getItem('muralSpeed') ?? '650', 10) || 650
}

export function formatDuration(seconds: number) {
  const m = Math.round(seconds / 60)
  if (m < 1) return 'less than a minute'
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

/** Compact duration for pills and headers, e.g. `42s`, `12m`, or `1h 15m`. */
export function formatCompactDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))}s`
  const m = Math.round(seconds / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  const rem = m % 60
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`
}

/** Measures the commands with the timing model of the firmware (simulation/timeline.ts), for the
 *  drawing time: drawingSeconds(work, speed). null without commands or without a top distance, and
 *  while the calculation runs. */
export function useDrawingWork(commands: string[] | null, state: BackendState): DrawingWork | null {
  const [measured, setMeasured] = useState<{ commands: string[]; work: DrawingWork } | null>(null)
  const { topDistance, pulleyDiameter, pusherPen, savedPenDistance } = state

  useEffect(() => {
    if (!commands || !(topDistance !== undefined && topDistance > 0)) return
    const abort = new AbortController()
    measureDrawing({ commands, topDistance, pulleyDiameter, pusherPen, penDownAngle: savedPenDistance }, abort.signal)
      .then((work) => setMeasured({ commands, work }))
      .catch((err: unknown) => {
        if (!(err instanceof DOMException && err.name === 'AbortError')) throw err
      })
    return () => abort.abort()
  }, [commands, topDistance, pulleyDiameter, pusherPen, savedPenDistance])

  // The work of an earlier drawing is not the work of this one.
  return measured !== null && measured.commands === commands ? measured.work : null
}

/** Measures DrawingWork for each pass of a multi-pass job so per-pass estimated times update
 *  instantly whenever the drawing speed changes. */
export function useMultiPassWork(
  layers: MultiPassLayer[] | null,
  state: BackendState | null,
): (DrawingWork | null)[] | null {
  const [measured, setMeasured] = useState<{ layers: MultiPassLayer[]; works: (DrawingWork | null)[] } | null>(null)
  const topDistance = state?.topDistance
  const pulleyDiameter = state?.pulleyDiameter
  const pusherPen = state?.pusherPen
  const savedPenDistance = state?.savedPenDistance

  useEffect(() => {
    if (!layers || layers.length === 0 || !(topDistance !== undefined && topDistance > 0)) return
    const abort = new AbortController()
    const works: (DrawingWork | null)[] = new Array(layers.length).fill(null)

    ;(async () => {
      for (let i = 0; i < layers.length; i++) {
        if (abort.signal.aborted) return
        const work = await measureDrawing(
          {
            commands: layers[i].commands.split('\n'),
            topDistance,
            pulleyDiameter,
            pusherPen,
            penDownAngle: savedPenDistance,
          },
          abort.signal,
        )
        if (abort.signal.aborted) return
        works[i] = work
        setMeasured({ layers, works: [...works] })
      }
    })().catch((err: unknown) => {
      if (!(err instanceof DOMException && err.name === 'AbortError')) throw err
    })

    return () => abort.abort()
  }, [layers, topDistance, pulleyDiameter, pusherPen, savedPenDistance])

  return measured !== null && measured.layers === layers ? measured.works : null
}
