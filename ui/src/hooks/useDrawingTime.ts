import { useEffect, useState } from 'react'
import type { BackendState } from '../types'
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
