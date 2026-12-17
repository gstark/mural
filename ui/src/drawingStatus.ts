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
import { virtualBot, type VirtualDrawingEvent } from './simulation/virtualBot'

export interface DrawingStatus {
  /** Board-issued ID of the drawing. */
  id: number
  /** Percent of the travel that is done. */
  progress: number
  /** Number of drawing body commands finished so far. Absent on older firmware. */
  commandIndex?: number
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

/** restarted: the board no longer draws and has no result, so it restarted and lost its position.
 *  ended: another drawing started after this one, so its result is gone. */
export type ViewEnd = DrawingEnd | { restarted: true } | { ended: true }

export interface DrawingView {
  /** Board-issued ID of the drawing this screen follows. null until the board sends one. */
  drawingId: number | null
  /** null until the first status arrives. */
  status: DrawingStatus | null
  /** The lines drawn since this page started to listen: one list of x, y pairs for each pen stroke. */
  strokes: number[][]
  /** How the drawing ended. null while it draws. */
  end: ViewEnd | null
}

const EMPTY: DrawingView = { drawingId: null, status: null, strokes: [], end: null }
// The board sends a status about twice each second. After this long with none, ask /getState:
// the drawing can have ended while this page did not listen, and the 'done' event is gone.
const QUIET_CHECK_MS = 5000

let view: DrawingView = EMPTY
let source: EventSource | null = null
let virtualUnsub: (() => void) | null = null
// Goes up at each open() and close(), so an answer for an older screen is dropped.
let session = 0
let lastEventAt = 0
let checkingEnded = false
let checkAgain = false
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

function handleStatusData(data: VirtualDrawingEvent) {
  // A status that was on its way when /getState showed the end must not take the end away.
  if (view.end) return
  const drawingId = view.drawingId ?? data.id
  if (data.id !== drawingId) {
    // Another drawing sends events: ignore them and confirm via /getState that ours ended.
    if (!checkingEnded) void checkEnded()
    return
  }
  lastEventAt = Date.now()
  if ('done' in data) {
    set({ ...view, drawingId, end: { id: data.id, stopped: data.stopped, atHome: data.atHome, error: data.error } })
    return
  }
  // The stroke lists grow in place: a long drawing has many thousand points, and a new view
  // object is enough to make the screen draw again.
  const strokes = view.strokes
  if (data.penDown) {
    if (view.status?.penDown && strokes.length > 0) strokes[strokes.length - 1].push(data.x, data.y)
    else strokes.push([data.x, data.y])
  }
  set({ drawingId, status: data, strokes, end: null })
}

function onStatus(event: MessageEvent<string>) {
  noteAlive()
  const data = JSON.parse(event.data) as VirtualDrawingEvent
  handleStatusData(data)
}

function open(initialId: number | null) {
  if (source || virtualUnsub) return
  session++
  checkingEnded = false
  checkAgain = false
  // A new strokes list: onStatus adds to it in place.
  set({ drawingId: initialId, status: null, strokes: [], end: null })
  if (isMockMode()) {
    lastEventAt = Date.now()
    virtualUnsub = virtualBot.subscribeDrawingEvents(handleStatusData)
    // Emit an immediate snapshot if the virtual bot is already running or just finished.
    const snap = virtualBot.getSnapshot()
    if (snap.drawing && snap.drawingId !== null && (initialId === null || snap.drawingId === initialId)) {
      handleStatusData({
        id: snap.drawingId,
        progress: snap.progress,
        commandIndex: snap.commandIndex,
        x: snap.x,
        y: snap.y,
        penDown: snap.penDown,
        width: snap.geometry.width,
        height: Math.max(snap.loadedHeight, 100),
        paused: snap.paused,
        returningHome: snap.returningHome,
      })
    } else if (!snap.drawing && snap.lastDrawing && (initialId === null || snap.lastDrawing.id === initialId)) {
      handleStatusData({ done: true, ...snap.lastDrawing })
    }
    return
  }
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

/** Shows the end of the drawing when the board no longer draws it. */
export async function checkEnded() {
  if (view.end || (!source && !virtualUnsub)) return
  if (checkingEnded) {
    // A check is already in flight (for example before a 409): ask once more when it returns.
    checkAgain = true
    return
  }
  const mine = session
  checkingEnded = true
  let s
  try {
    s = await getState()
  } catch {
    if (mine === session) checkAgain = false
    return // the connection monitor reports this
  } finally {
    if (mine === session) checkingEnded = false
  }
  if (mine !== session || view.end) return
  lastEventAt = Date.now()
  if (s.drawing) {
    if (s.drawingId !== undefined) {
      if (view.drawingId === null) {
        set({ ...view, drawingId: s.drawingId })
      } else if (s.drawingId !== view.drawingId) {
        // Another drawing runs now, so the drawing this screen followed has ended.
        set({ ...view, end: { ended: true } })
        return
      }
    }
    if (checkAgain) {
      checkAgain = false
      void checkEnded()
    }
    return
  }
  checkAgain = false
  if (!s.lastDrawing) {
    set({ ...view, end: { restarted: true } })
    return
  }
  if (view.drawingId !== null && s.lastDrawing.id !== view.drawingId) {
    set({ ...view, end: { ended: true } })
    return
  }
  set({ ...view, drawingId: view.drawingId ?? s.lastDrawing.id, end: s.lastDrawing })
}

function close() {
  session++
  checkingEnded = false
  checkAgain = false
  source?.close()
  source = null
  virtualUnsub?.()
  virtualUnsub = null
  clearInterval(quietTimer)
  document.removeEventListener('visibilitychange', onVisibility)
  set(EMPTY)
}

/** Listens to the board while the calling screen is shown. */
export function useDrawingStatus(initialId: number | null): DrawingView {
  useEffect(() => {
    open(initialId)
    return close
  }, [initialId])
  return useSyncExternalStore(subscribe, () => view)
}
