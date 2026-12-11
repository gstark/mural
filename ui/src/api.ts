import type { BackendState, DrawingCorner, PenPosition } from './types'
import { addDebugEntry } from './debugLog'
import type { FirmwareDebug } from './debugLog'
import { noteAlive, reportTrouble } from './connection'

// ---------------------------------------------------------------------------
// Mock mode — activated automatically in dev when no backend is reachable
// ---------------------------------------------------------------------------
let _mockMode = false
let _mockState: BackendState = { phase: 'SvgSelect', topDistance: 1667, safeWidth: 1000, homeX: 500, homeY: 0, safeXFraction: 0.2, safeYFraction: 0.25, pulleyDiameter: 10.14926 }
let _mockUploadedBlob: Blob | null = null

export function enableMockMode(state: BackendState) {
  _mockMode = true
  _mockState = state
}

export function isMockMode() { return _mockMode }

export function getMockState(): BackendState { return _mockState }

// ---------------------------------------------------------------------------

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface MotorCommandOptions {
  /** Skip the success entry in the debug log, for periodic keep-alives. */
  silent?: boolean
  /** Abort the request if the board does not answer within this time [ms]. */
  timeoutMs?: number
}

async function post<T = BackendState>(
  url: string,
  body: Record<string, unknown> = {},
  options?: MotorCommandOptions,
): Promise<T> {
  const params = new URLSearchParams(body as Record<string, string>).toString()
  const abort = options?.timeoutMs !== undefined ? new AbortController() : undefined
  const timer = abort ? setTimeout(() => abort.abort(), options!.timeoutMs) : undefined
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: abort?.signal,
    })
  } catch (e) {
    addDebugEntry('ui', `POST ${url} ${params} -> network error: ${e instanceof Error ? e.message : String(e)}`)
    reportTrouble()
    throw e
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  noteAlive()
  const text = await res.text()
  if (!options?.silent || !res.ok) {
    addDebugEntry('ui', `POST ${url}${params ? ' ' + params : ''} -> ${res.status} ${text.slice(0, 120)}`)
  }
  if (!res.ok) throw new ApiError(res.status, text || `${url} failed: ${res.status}`)
  try {
    return JSON.parse(text) as T
  } catch {
    return text as unknown as T
  }
}

async function get<T = BackendState>(url: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(url)
  } catch (e) {
    reportTrouble()
    throw e
  }
  noteAlive()
  const text = await res.text()
  if (!res.ok) {
    addDebugEntry('ui', `GET ${url} -> ${res.status} ${text.slice(0, 120)}`)
    throw new ApiError(res.status, text || `${url} failed: ${res.status}`)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    return text as unknown as T
  }
}

export const getState = (): Promise<BackendState> => get('/getState')

export const getDebug = (since: number): Promise<FirmwareDebug> => get(`/debug?since=${since}`)

export const doneWithPhase = (): Promise<BackendState> => post('/doneWithPhase')

export const setTopDistance = (distance: number): Promise<BackendState> =>
  post('/setTopDistance', { distance: String(distance) })

// Skips homing: the board assumes the Mural hangs at its home position, with the saved top distance.
export const resumeAtHome = (): Promise<BackendState> => post('/resume')

/** Moves the board back to an earlier step: 'distance', 'belts', 'drawing' or 'pen'. */
export const goBack = (step: string): Promise<BackendState> => post('/goBack', { step })

export const setPulleyDiameter = (diameter: number): Promise<void> =>
  post<void>('/setPulleyDiameter', { diameter: String(diameter) })

export const extendToHome = (): Promise<number> => post<number>('/extendToHome')

export const setServo = (angle: number): Promise<void> =>
  post<void>('/setServo', { angle: String(angle) })

export const setPenDistance = (angle: number): Promise<BackendState> =>
  post('/setPenDistance', { angle: String(angle) })

// Pusher pen mechanism (pusherPen).
/** Moves the pusher to a named position ('up', 'insert', 'down'). Returns the servo angle. */
export const penTo = (position: PenPosition): Promise<number> => post<number>('/penTo', { position })

export const estepsCalibration = (distanceMm: number): Promise<void> =>
  post<void>('/estepsCalibration', { distance: String(distanceMm) })

// speed: optional jog speed in steps/s (the firmware defaults to the drawing speed, 650).
export const postMotorCommand = (
  command: string,
  speed?: number,
  options?: MotorCommandOptions,
): Promise<void> =>
  post<void>('/command', speed === undefined ? { command } : { command, speed: String(speed) }, options)

export const run = (speed: number): Promise<{ id: number }> => post<{ id: number }>('/run', { speed: String(speed) })

/** Traces the drawing frame (pen up) and returns home. Bounds are optional: without them the
 *  firmware uses the safe width and the height from /commands. */
export function traceFrame(bounds?: { minX: number; minY: number; maxX: number; maxY: number }): Promise<BackendState> {
  if (_mockMode) {
    return Promise.resolve(_mockState)
  }
  const body = bounds
    ? {
        minX: bounds.minX.toFixed(2),
        minY: bounds.minY.toFixed(2),
        maxX: bounds.maxX.toFixed(2),
        maxY: bounds.maxY.toFixed(2),
      }
    : {}
  return post<BackendState>('/traceFrame', body)
}

/** Draws 4 inward corner L-marks on the wall at the paper's outer bounds (pen down) and returns home. */
export function drawRegistrationMarks(
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  markLength?: number,
): Promise<BackendState> {
  if (_mockMode) {
    return Promise.resolve(_mockState)
  }
  const body: Record<string, string> = {
    minX: bounds.minX.toFixed(2),
    minY: bounds.minY.toFixed(2),
    maxX: bounds.maxX.toFixed(2),
    maxY: bounds.maxY.toFixed(2),
  }
  if (markLength !== undefined) {
    body.markLength = markLength.toFixed(1)
  }
  return post<BackendState>('/drawRegistrationMarks', body)
}

/** Ends a frame trace: Mural slows down, skips the rest of the frame and goes home. */
export function stopTrace(): Promise<BackendState> {
  if (_mockMode) {
    return Promise.resolve(_mockState)
  }
  return post<BackendState>('/stopTrace', {})
}

// While Mural draws. The board acts on them between two moves of at most 1 mm.
// Each call sends the drawing ID, so an old page cannot control another drawing.
export const pauseDrawing = (id: number): Promise<void> => post<void>('/pauseDrawing', { id: String(id) })
export const resumeDrawing = (id: number): Promise<void> => post<void>('/resumeDrawing', { id: String(id) })
/** Lifts the pen and goes home. Mural keeps its position for the next drawing. */
export const stopDrawing = (id: number): Promise<void> => post<void>('/stopDrawing', { id: String(id) })

const UPLOAD_CHUNK_SIZE = 32 * 1024
const UPLOAD_MAX_RETRIES = 3
const UPLOAD_RETRY_DELAY_MS = 500

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// Uploads one chunk as its own request, identified by its byte offset in
// the overall file so the server can apply a retry idempotently (see
// SvgSelectPhase::handleUpload).
function sendChunk(chunk: Blob, offset: number, totalBytes: number, final: boolean): Promise<BackendState> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const formData = new FormData()
    formData.append('commands', chunk)

    xhr.onload = () => {
      noteAlive()
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as BackendState)
        } catch {
          reject(new Error('Invalid upload response'))
        }
      } else {
        reject(new Error(xhr.responseText || `Upload failed: ${xhr.status}`))
      }
    }

    xhr.onerror = () => {
      reportTrouble()
      reject(new Error('Upload network error'))
    }
    const params = new URLSearchParams({
      offset: String(offset),
      totalBytes: String(totalBytes),
      final: String(final),
    })
    xhr.open('POST', `/uploadCommands?${params.toString()}`)
    xhr.send(formData)
  })
}

async function sendChunkWithRetry(
  chunk: Blob,
  offset: number,
  totalBytes: number,
  final: boolean,
): Promise<BackendState> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sendChunk(chunk, offset, totalBytes, final)
    } catch (err) {
      if (attempt >= UPLOAD_MAX_RETRIES) throw err
      await delay(UPLOAD_RETRY_DELAY_MS * (attempt + 1))
    }
  }
}

export async function uploadCommands(
  blob: Blob,
  onUploadProgress: (pct: number) => void,
): Promise<BackendState> {
  if (_mockMode) {
    _mockUploadedBlob = blob
    return new Promise((resolve) => {
      let pct = 0
      const iv = setInterval(() => {
        pct = Math.min(100, pct + 20)
        onUploadProgress(pct)
        if (pct === 100) { clearInterval(iv); resolve(_mockState) }
      }, 80)
    })
  }

  const totalBytes = blob.size
  let offset = 0
  let state: BackendState

  do {
    const end = Math.min(offset + UPLOAD_CHUNK_SIZE, totalBytes)
    const chunk = blob.slice(offset, end)
    const final = end === totalBytes
    state = await sendChunkWithRetry(chunk, offset, totalBytes, final)
    offset = end
    onUploadProgress(totalBytes === 0 ? 100 : Math.round((offset / totalBytes) * 100))
  } while (offset < totalBytes)

  return state
}

export function downloadCommands(
  onProgress: (pct: number) => void,
): Promise<string> {
  if (_mockMode) {
    return new Promise((resolve) => {
      let pct = 0
      const iv = setInterval(async () => {
        pct = Math.min(100, pct + 20)
        onProgress(pct)
        if (pct === 100) {
          clearInterval(iv)
          resolve(_mockUploadedBlob ? await _mockUploadedBlob.text() : '')
        }
      }, 80)
    })
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()

    xhr.addEventListener('progress', (evt) => {
      if (evt.lengthComputable) {
        onProgress(Math.round((evt.loaded / evt.total) * 100))
      }
    })

    xhr.onload = () => {
      noteAlive()
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText)
      } else {
        reject(new Error(`Download failed: ${xhr.status}`))
      }
    }

    xhr.onerror = () => {
      reportTrouble()
      reject(new Error('Download network error'))
    }
    xhr.open('GET', '/downloadCommands')
    xhr.send()
  })
}

// Pen test moves, at any step with a homed Mural and the pen up. Each answers with the seconds the move takes.
export const raiseBot = (): Promise<number> => post<number>('/penMove', { command: 'raise' })
export const lowerBot = (): Promise<number> => post<number>('/penMove', { command: 'lower' })
/** Moves Mural to a corner of the drawing. */
export const botToCorner = (corner: DrawingCorner): Promise<number> =>
  post<number>('/penMove', { command: 'corner', corner })
/** Moves Mural (pen up) to an exact safe-zone coordinate [mm], for validating paper corners. */
export const botToPoint = (x: number, y: number): Promise<number> => {
  if (_mockMode) return Promise.resolve(1)
  return post<number>('/penMove', { command: 'goto', x: x.toFixed(1), y: y.toFixed(1) })
}
export const botToHome = (): Promise<number> => {
  if (_mockMode) return Promise.resolve(1)
  return post<number>('/penMove', { command: 'home' })
}

/** Home button: the board saves the step and goes to the homing step. The state has homingReturn. */
export const startHoming = (): Promise<BackendState> => post('/startHoming')
/** Back to the saved step. Mural stays homed only when no motor moved. */
export const cancelHoming = (): Promise<BackendState> => post('/cancelHoming')
/** Pen button: marks the pen as set and lifts it, with no change of step (horn lift). */
export const savePen = (): Promise<BackendState> => post('/savePen')

export const leftRetractDown = (speed?: number, options?: MotorCommandOptions) =>
  postMotorCommand('l-ret', speed, options)
export const leftExtendDown = (speed?: number, options?: MotorCommandOptions) =>
  postMotorCommand('l-ext', speed, options)
export const leftStop = () => postMotorCommand('l-0')
export const rightRetractDown = (speed?: number, options?: MotorCommandOptions) =>
  postMotorCommand('r-ret', speed, options)
export const leftRetractPulse = () => postMotorCommand('l-pulse-ret')
export const leftExtendPulse = () => postMotorCommand('l-pulse-ext')
export const rightRetractPulse = () => postMotorCommand('r-pulse-ret')
export const rightExtendPulse = () => postMotorCommand('r-pulse-ext')
export const rightExtendDown = (speed?: number, options?: MotorCommandOptions) =>
  postMotorCommand('r-ext', speed, options)
export const rightStop = () => postMotorCommand('r-0')

// Best-effort stop as the tab closes. The firmware jog timeout is the fallback.
export function stopBeltsOnUnload() {
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon('/command', new URLSearchParams({ command: 'b-0' }))
  } else {
    void postMotorCommand('b-0').catch(() => {})
  }
}
