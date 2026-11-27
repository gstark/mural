// The status of a drawing, as the board sends it.
//
// While Mural draws, its web server only reports. The board pushes one 'drawing' event about
// twice each second on GET /events (server-sent events): the progress, the pen position in image
// coordinates, and whether the pen is down. The page sends nothing back. Just before the board
// restarts at the end of the drawing, it sends {done: true}.

import { useEffect, useSyncExternalStore } from 'react'
import { expectRestart, noteAlive } from './connection'
import { isMockMode } from './api'

export interface DrawingStatus {
  /** Percent of the travel that is done. */
  progress: number
  /** Pen position in mm, from the top left corner of the drawing area. */
  x: number
  y: number
  penDown: boolean
  /** Size of the drawing area and of the drawing, in mm. */
  width: number
  height: number
}

export interface DrawingView {
  /** null until the first status arrives. */
  status: DrawingStatus | null
  /** The lines drawn since this page started to listen: one list of x, y pairs for each pen stroke. */
  strokes: number[][]
  /** The board sent its last status and restarts now. */
  finished: boolean
  /** True for RESTART_MS after that: no connection is normal while the board restarts. */
  restarting: boolean
}

const RESTART_MS = 60000
const EMPTY: DrawingView = { status: null, strokes: [], finished: false, restarting: false }

let view: DrawingView = EMPTY
let source: EventSource | null = null
let restartTimer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function set(next: DrawingView) {
  view = next
  for (const l of listeners) l()
}

function onStatus(event: MessageEvent<string>) {
  noteAlive()
  const data = JSON.parse(event.data) as DrawingStatus | { done: true }
  if ('done' in data) {
    set({ ...view, finished: true, restarting: true })
    expectRestart()
    restartTimer = setTimeout(() => set({ ...view, restarting: false }), RESTART_MS)
    return
  }
  // The stroke lists grow in place: a long drawing has many thousand points, and a new view
  // object is enough to make the screen draw again.
  const strokes = view.strokes
  if (data.penDown) {
    if (view.status?.penDown && strokes.length > 0) strokes[strokes.length - 1].push(data.x, data.y)
    else strokes.push([data.x, data.y])
  }
  set({ status: data, strokes, finished: false, restarting: false })
}

function open() {
  if (source || isMockMode()) return
  set({ status: null, strokes: [], finished: false, restarting: false })
  // An EventSource connects again by itself after an error.
  source = new EventSource('/events')
  source.addEventListener('drawing', onStatus)
}

function close() {
  source?.close()
  source = null
  clearTimeout(restartTimer)
  set(EMPTY)
}

/** Listens to the board while the calling screen is shown. */
export function useDrawingStatus(): DrawingView {
  useEffect(() => {
    open()
    return close
  }, [])
  return useSyncExternalStore(subscribe, () => view)
}

/** True after the last status of a drawing, while the board restarts. */
export function useRestartAfterDrawing(): boolean {
  return useSyncExternalStore(subscribe, () => view.restarting)
}
