// The status of a drawing, as the board sends it.
//
// The board pushes one 'drawing' event about twice each second on GET /events (server-sent
// events): the progress, the pen position in image coordinates, whether the pen is down, and
// whether the drawing is paused. The page can pause, resume and stop the drawing (api.ts). When
// Mural is back at its home position, the board sends {done: true}. It keeps its position, and it
// is at the drawing step again.

import { useEffect, useSyncExternalStore } from 'react'
import { noteAlive } from './connection'
import { getState, isMockMode } from './api'
import type { DrawingEnd } from './types'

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
  /** The pen is up and Mural waits for resume or stop. */
  paused: boolean
  /** The drawing is finished or stopped, and Mural moves to its home position. */
  returningHome: boolean
}

export type { DrawingEnd }

/** restarted: the board no longer draws and has no result, so it restarted and lost its position. */
export type ViewEnd = DrawingEnd | { restarted: true }

export interface DrawingView {
  /** null until the first status arrives. */
  status: DrawingStatus | null
  /** The lines drawn since this page started to listen: one list of x, y pairs for each pen stroke. */
  strokes: number[][]
  /** How the drawing ended. null while it draws. */
  end: ViewEnd | null
}

const EMPTY: DrawingView = { status: null, strokes: [], end: null }
// The board sends a status about twice each second. After this long with none, ask /getState:
// the drawing can have ended while this page did not listen, and the 'done' event is gone.
const QUIET_CHECK_MS = 5000

let view: DrawingView = EMPTY
let source: EventSource | null = null
// Goes up at each open() and close(), so an answer for an older screen is dropped.
let session = 0
let lastEventAt = 0
let quietTimer: ReturnType<typeof setInterval> | undefined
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
  lastEventAt = Date.now()
  const data = JSON.parse(event.data) as DrawingStatus | ({ done: true } & DrawingEnd)
  // A status that was on its way when /getState showed the end must not take the end away.
  if (view.end) return
  if ('done' in data) {
    set({ ...view, end: { stopped: data.stopped, atHome: data.atHome, error: data.error } })
    return
  }
  // The stroke lists grow in place: a long drawing has many thousand points, and a new view
  // object is enough to make the screen draw again.
  const strokes = view.strokes
  if (data.penDown) {
    if (view.status?.penDown && strokes.length > 0) strokes[strokes.length - 1].push(data.x, data.y)
    else strokes.push([data.x, data.y])
  }
  set({ status: data, strokes, end: null })
}

function open() {
  if (source || isMockMode()) return
  session++
  // A new strokes list: onStatus adds to it in place.
  set({ status: null, strokes: [], end: null })
  // An EventSource connects again by itself after an error.
  source = new EventSource('/events')
  source.addEventListener('drawing', onStatus)
  // Each connection, also the first: the drawing can end before this page listens.
  source.addEventListener('open', () => void checkEnded())
  document.addEventListener('visibilitychange', onVisibility)
  lastEventAt = Date.now()
  quietTimer = setInterval(() => {
    if (Date.now() - lastEventAt > QUIET_CHECK_MS) void checkEnded()
  }, QUIET_CHECK_MS)
}

function onVisibility() {
  if (!document.hidden) void checkEnded()
}

/** Shows the end of the drawing when the board no longer draws. */
export async function checkEnded() {
  if (view.end || !source) return
  const mine = session
  let s
  try {
    s = await getState()
  } catch {
    return // the connection monitor reports this
  }
  if (mine !== session || view.end) return
  lastEventAt = Date.now()
  if (s.drawing) return
  set({ ...view, end: s.lastDrawing ?? { restarted: true } })
}

function close() {
  session++
  source?.close()
  source = null
  clearInterval(quietTimer)
  document.removeEventListener('visibilitychange', onVisibility)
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
