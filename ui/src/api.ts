import type { BackendState, DrawingCorner, PenPosition } from './types'
import { addDebugEntry } from './debugLog'
import type { FirmwareDebug } from './debugLog'
import { noteAlive, reportTrouble } from './connection'
import { HOME_Y } from './simulation/kinematics'
import { virtualBot } from './simulation/virtualBot'

// ---------------------------------------------------------------------------
// Local / mock mode — runs the full UI without any physical bot connected
// ---------------------------------------------------------------------------
const LOCAL_BOT_CONFIG_KEY = 'muralLocalBotConfig'
const DEFAULT_SAFE_X_FRACTION = 0.2
const DEFAULT_SAFE_Y_FRACTION = 0.25

interface LocalBotConfig {
  topDistance: number
  pulleyDiameter: number
  pusherPen: boolean
  savedPenDistance: number
}

function loadLocalBotConfig(): LocalBotConfig {
  const defaults: LocalBotConfig = {
    topDistance: 1667,
    pulleyDiameter: 10.14926,
    pusherPen: true,
    savedPenDistance: 150,
  }
  if (typeof localStorage === 'undefined') return defaults
  try {
    const raw = localStorage.getItem(LOCAL_BOT_CONFIG_KEY)
    if (!raw) return defaults
    const parsed = JSON.parse(raw) as Partial<LocalBotConfig>
    return {
      topDistance: typeof parsed.topDistance === 'number' && parsed.topDistance > 100 ? parsed.topDistance : defaults.topDistance,
      pulleyDiameter: typeof parsed.pulleyDiameter === 'number' && parsed.pulleyDiameter > 0 ? parsed.pulleyDiameter : defaults.pulleyDiameter,
      pusherPen: typeof parsed.pusherPen === 'boolean' ? parsed.pusherPen : defaults.pusherPen,
      savedPenDistance: typeof parsed.savedPenDistance === 'number' ? parsed.savedPenDistance : defaults.savedPenDistance,
    }
  } catch {
    return defaults
  }
}

function saveLocalBotConfig(state: BackendState) {
  if (typeof localStorage === 'undefined') return
  try {
    const cfg: LocalBotConfig = {
      topDistance: state.topDistance && state.topDistance > 100 ? state.topDistance : 1667,
      pulleyDiameter: state.pulleyDiameter ?? 10.14926,
      pusherPen: state.pusherPen ?? true,
      savedPenDistance: state.savedPenDistance ?? 150,
    }
    localStorage.setItem(LOCAL_BOT_CONFIG_KEY, JSON.stringify(cfg))
  } catch {
    // Ignore storage errors (private browsing, quota).
  }
}

export function createLocalMockState(overrides: Partial<BackendState> = {}): BackendState {
  const cfg = loadLocalBotConfig()
  const topDistance = overrides.topDistance ?? cfg.topDistance
  const safeXFraction = overrides.safeXFraction ?? DEFAULT_SAFE_X_FRACTION
  const safeYFraction = overrides.safeYFraction ?? DEFAULT_SAFE_Y_FRACTION
  const safeWidth = Math.round(topDistance * (1 - 2 * safeXFraction) * 10) / 10
  const homeX = Math.round((safeWidth / 2) * 10) / 10
  return {
    phase: 'SvgSelect',
    topDistance,
    savedTopDistance: topDistance,
    safeWidth,
    homeX,
    homeY: HOME_Y,
    safeXFraction,
    safeYFraction,
    pulleyDiameter: cfg.pulleyDiameter,
    pusherPen: cfg.pusherPen,
    savedPenDistance: cfg.savedPenDistance,
    homed: true,
    commandsReady: false,
    freeKb: 2600,
    ...overrides,
  }
}

export function isLocalModeRequested(): boolean {
  if (typeof window === 'undefined') return false
  const params = new URLSearchParams(window.location.search)
  return params.has('local') || params.has('demo')
}

let _mockMode = false
let _mockState: BackendState = createLocalMockState()
let _mockUploadedBlob: Blob | null = null

virtualBot.subscribeDrawingEvents((evt) => {
  if (!_mockMode || !('done' in evt)) return
  _mockState = {
    ..._mockState,
    phase: 'SvgSelect',
    drawing: false,
    drawingId: undefined,
    homed: evt.atHome,
    lastDrawing: { id: evt.id, stopped: evt.stopped, atHome: evt.atHome, error: evt.error },
  }
})

function syncMockState(): BackendState {
  const snap = virtualBot.getSnapshot()
  return {
    ..._mockState,
    moving: snap.moving,
    tracing: snap.tracing,
    drawing: snap.drawing,
    drawingId: snap.drawingId ?? undefined,
    homed: _mockState.homed ?? snap.homed,
    lastDrawing: snap.lastDrawing ?? _mockState.lastDrawing,
  }
}

export function enableMockMode(state: BackendState = createLocalMockState()) {
  _mockMode = true
  _mockState = { ...state }
  if (state.topDistance && state.topDistance > 100) {
    virtualBot.setGeometry(state.topDistance, state.pulleyDiameter, true)
  }
}

export function disableMockMode() {
  _mockMode = false
}

export function isMockMode() { return _mockMode }

export function getMockState(): BackendState { return syncMockState() }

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

export const getState = (): Promise<BackendState> =>
  _mockMode ? Promise.resolve(syncMockState()) : get('/getState')

export const getDebug = (since: number): Promise<FirmwareDebug> =>
  _mockMode
    ? Promise.resolve(virtualBot.getDebugInfo(since, _mockState.phase))
    : get(`/debug?since=${since}`)

export const doneWithPhase = (): Promise<BackendState> => {
  if (_mockMode) {
    if (_mockState.phase === 'RetractBelts' && _mockState.commandsReady) {
      _mockState = { ..._mockState, phase: 'ExtendToHome' }
    } else if (_mockState.phase === 'ExtendToHome' && _mockState.commandsReady) {
      _mockState = { ..._mockState, phase: 'PenCalibration', homed: true }
    } else if (_mockState.phase === 'PenCalibration') {
      _mockState = { ..._mockState, phase: 'BeginDrawing', homed: true }
    } else {
      _mockState = { ..._mockState, phase: 'SvgSelect', homed: true }
    }
    return Promise.resolve({ ..._mockState })
  }
  return post('/doneWithPhase')
}

export function enterLocalExportPhase(): BackendState {
  _mockState = { ..._mockState, commandsReady: true, phase: 'BeginDrawing', homed: true }
  return syncMockState()
}

export function selectMockLibraryCommands(commandsText: string): BackendState {
  virtualBot.loadCommands(commandsText)
  _mockState = {
    ..._mockState,
    commandsReady: true,
    phase: _mockState.homed ? 'PenCalibration' : 'RetractBelts',
  }
  return syncMockState()
}

export const setTopDistance = (distance: number): Promise<BackendState> => {
  if (_mockMode) {
    virtualBot.setGeometry(distance, _mockState.pulleyDiameter, true)
    const safeXFraction = _mockState.safeXFraction ?? DEFAULT_SAFE_X_FRACTION
    const safeWidth = Math.round(distance * (1 - 2 * safeXFraction) * 10) / 10
    const homeX = Math.round((safeWidth / 2) * 10) / 10
    _mockState = {
      ..._mockState,
      phase: 'RetractBelts',
      topDistance: distance,
      savedTopDistance: distance,
      safeWidth,
      homeX,
      homeY: HOME_Y,
      homed: true,
      commandsReady: false,
    }
    saveLocalBotConfig(_mockState)
    return Promise.resolve(syncMockState())
  }
  return post('/setTopDistance', { distance: String(distance) })
}

// Skips homing: the board assumes the Mural hangs at its home position, with the saved top distance.
export const resumeAtHome = (): Promise<BackendState> => {
  if (_mockMode) {
    _mockState = {
      ..._mockState,
      phase: _mockState.commandsReady ? 'PenCalibration' : 'SvgSelect',
      homed: true,
    }
    return Promise.resolve({ ..._mockState })
  }
  return post('/resume')
}

/** Moves the board back to an earlier step: 'distance', 'belts', 'drawing' or 'pen'. */
export const goBack = (step: string): Promise<BackendState> => {
  if (_mockMode) {
    const phaseMap: Record<string, BackendState['phase']> = {
      distance: 'SetTopDistance',
      belts: 'RetractBelts',
      pen: 'PenCalibration',
      drawing: 'SvgSelect',
    }
    _mockState = {
      ..._mockState,
      phase: phaseMap[step] ?? 'SvgSelect',
      homingReturn: undefined,
      commandsReady: step === 'distance' ? false : _mockState.commandsReady,
    }
    return Promise.resolve({ ..._mockState })
  }
  return post('/goBack', { step })
}

export const setPulleyDiameter = (diameter: number): Promise<void> => {
  if (_mockMode) {
    _mockState = { ..._mockState, pulleyDiameter: diameter }
    if (_mockState.topDistance && _mockState.topDistance > 100) {
      virtualBot.setGeometry(_mockState.topDistance, diameter, false)
    }
    saveLocalBotConfig(_mockState)
    return Promise.resolve()
  }
  return post<void>('/setPulleyDiameter', { diameter: String(diameter) })
}

export const extendToHome = (): Promise<number> => {
  if (_mockMode) {
    _mockState = { ..._mockState, homed: true }
    return Promise.resolve(virtualBot.moveToHome())
  }
  return post<number>('/extendToHome')
}

export const setServo = (angle: number): Promise<void> => {
  if (_mockMode) {
    virtualBot.setServo(angle)
    _mockState = { ..._mockState, savedPenDistance: angle }
    saveLocalBotConfig(_mockState)
    return Promise.resolve()
  }
  return post<void>('/setServo', { angle: String(angle) })
}

export const setPenDistance = (angle: number): Promise<BackendState> => {
  if (_mockMode) {
    virtualBot.setPenPosition('up')
    _mockState = { ..._mockState, savedPenDistance: angle, phase: 'SvgSelect' }
    saveLocalBotConfig(_mockState)
    return Promise.resolve(syncMockState())
  }
  return post('/setPenDistance', { angle: String(angle) })
}

/** Shows a 1- or 2-line prompt on the board's OLED (optionally toggling normal/inverse at 1 Hz).
 *  Best-effort: silently ignored in local mode or on firmware without /displayPrompt. */
export async function setDisplayPrompt(line1: string, line2 = '', blink = true): Promise<void> {
  if (_mockMode) return
  try {
    await fetch('/displayPrompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ line1, line2, blink: blink ? '1' : '0' }).toString(),
    })
  } catch {
    // Older firmware or transient disconnect; OLED prompt is purely advisory.
  }
}

/** Restores the board's normal ready screen on the OLED. Best-effort. */
export async function clearDisplayPrompt(): Promise<void> {
  if (_mockMode) return
  try {
    await fetch('/displayPrompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ clear: '1' }).toString(),
    })
  } catch {
    // Best-effort cleanup.
  }
}

// Pusher pen mechanism (pusherPen).
/** Moves the pusher to a named position ('up', 'insert', 'down'). Returns the servo angle. */
export const penTo = (position: PenPosition): Promise<number> =>
  _mockMode ? Promise.resolve(virtualBot.setPenPosition(position)) : post<number>('/penTo', { position })

export const estepsCalibration = (distanceMm: number): Promise<void> =>
  _mockMode ? Promise.resolve() : post<void>('/estepsCalibration', { distance: String(distanceMm) })

// speed: optional jog speed in steps/s (the firmware defaults to the drawing speed, 650).
export const postMotorCommand = (
  command: string,
  speed?: number,
  options?: MotorCommandOptions,
): Promise<void> => {
  if (_mockMode) {
    virtualBot.handleMotorCommand(command, speed)
    return Promise.resolve()
  }
  return post<void>('/command', speed === undefined ? { command } : { command, speed: String(speed) }, options)
}

export const run = (speed: number): Promise<{ id: number }> => {
  if (_mockMode) {
    try {
      const res = virtualBot.startDrawing(speed)
      _mockState = { ..._mockState, phase: 'BeginDrawing', drawing: true, drawingId: res.id }
      return Promise.resolve(res)
    } catch (e) {
      return Promise.reject(new ApiError(409, e instanceof Error ? e.message : String(e)))
    }
  }
  return post<{ id: number }>('/run', { speed: String(speed) })
}

/** Traces the drawing frame (pen up) and returns home. Bounds are optional: without them the
 *  firmware uses the safe width and the height from /commands. */
export function traceFrame(bounds?: { minX: number; minY: number; maxX: number; maxY: number }): Promise<BackendState> {
  if (_mockMode) {
    try {
      virtualBot.startTraceFrame(bounds)
      return Promise.resolve(syncMockState())
    } catch (e) {
      return Promise.reject(new ApiError(409, e instanceof Error ? e.message : String(e)))
    }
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
    try {
      virtualBot.startRegistrationMarks(bounds, markLength)
      return Promise.resolve(syncMockState())
    } catch (e) {
      return Promise.reject(new ApiError(409, e instanceof Error ? e.message : String(e)))
    }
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
    virtualBot.stopTrace()
    return Promise.resolve(syncMockState())
  }
  return post<BackendState>('/stopTrace', {})
}

// While Mural draws. The board acts on them between two moves of at most 1 mm.
// Each call sends the drawing ID, so an old page cannot control another drawing.
export const pauseDrawing = (id: number): Promise<void> => {
  if (_mockMode) {
    try {
      virtualBot.pauseDrawing(id)
      return Promise.resolve()
    } catch (e) {
      return Promise.reject(new ApiError(409, e instanceof Error ? e.message : String(e)))
    }
  }
  return post<void>('/pauseDrawing', { id: String(id) })
}
export const resumeDrawing = (id: number): Promise<void> => {
  if (_mockMode) {
    try {
      virtualBot.resumeDrawing(id)
      return Promise.resolve()
    } catch (e) {
      return Promise.reject(new ApiError(409, e instanceof Error ? e.message : String(e)))
    }
  }
  return post<void>('/resumeDrawing', { id: String(id) })
}
/** Lifts the pen and goes home. Mural keeps its position for the next drawing. */
export const stopDrawing = (id: number): Promise<void> => {
  if (_mockMode) {
    try {
      virtualBot.stopDrawing(id)
      return Promise.resolve()
    } catch (e) {
      return Promise.reject(new ApiError(409, e instanceof Error ? e.message : String(e)))
    }
  }
  return post<void>('/stopDrawing', { id: String(id) })
}

const UPLOAD_CHUNK_SIZE = 32 * 1024
const UPLOAD_MAX_RETRIES = 3
const UPLOAD_RETRY_DELAY_MS = 500

function makeAbortError(): Error {
  const err = new Error('Upload aborted')
  err.name = 'AbortError'
  return err
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(makeAbortError())
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(makeAbortError())
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// Uploads one chunk as its own request, identified by its byte offset in
// the overall file so the server can apply a retry idempotently (see
// SvgSelectPhase::handleUpload).
function sendChunk(
  chunk: Blob,
  offset: number,
  totalBytes: number,
  final: boolean,
  signal?: AbortSignal,
): Promise<BackendState> {
  if (signal?.aborted) return Promise.reject(makeAbortError())
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const formData = new FormData()
    formData.append('commands', chunk)

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      xhr.abort()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    xhr.onload = () => {
      cleanup()
      noteAlive()
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as BackendState)
        } catch {
          reject(new Error('Invalid upload response'))
        }
      } else {
        reject(new ApiError(xhr.status, xhr.responseText || `Upload failed: ${xhr.status}`))
      }
    }

    xhr.onerror = () => {
      cleanup()
      reportTrouble()
      reject(new Error('Upload network error'))
    }

    xhr.onabort = () => {
      cleanup()
      reject(makeAbortError())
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
  signal?: AbortSignal,
): Promise<BackendState> {
  for (let attempt = 0; ; attempt++) {
    if (signal?.aborted) throw makeAbortError()
    try {
      return await sendChunk(chunk, offset, totalBytes, final, signal)
    } catch (err) {
      if (signal?.aborted) throw makeAbortError()
      // Don't blindly retry non-transient client/phase errors
      if (err instanceof ApiError && (err.status === 400 || err.status === 409)) throw err
      if (attempt >= UPLOAD_MAX_RETRIES) throw err
      await delay(UPLOAD_RETRY_DELAY_MS * (attempt + 1), signal)
    }
  }
}

export async function uploadCommands(
  blob: Blob,
  onUploadProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<BackendState> {
  if (signal?.aborted) throw makeAbortError()
  if (_mockMode) {
    _mockUploadedBlob = blob
    const text = await blob.text()
    virtualBot.loadCommands(text)
    return new Promise((resolve, reject) => {
      let pct = 0
      const onAbort = () => {
        clearInterval(iv)
        reject(makeAbortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const iv = setInterval(() => {
        pct = Math.min(100, pct + 25)
        onUploadProgress(pct)
        if (pct === 100) {
          clearInterval(iv)
          signal?.removeEventListener('abort', onAbort)
          _mockState = {
            ..._mockState,
            commandsReady: true,
            homed: true,
            phase: 'BeginDrawing',
          }
          resolve(syncMockState())
        }
      }, 40)
    })
  }

  const totalBytes = blob.size
  let offset = 0
  let state: BackendState

  do {
    if (signal?.aborted) throw makeAbortError()
    const end = Math.min(offset + UPLOAD_CHUNK_SIZE, totalBytes)
    const chunk = blob.slice(offset, end)
    const final = end === totalBytes
    state = await sendChunkWithRetry(chunk, offset, totalBytes, final, signal)
    offset = end
    onUploadProgress(totalBytes === 0 ? 100 : Math.round((offset / totalBytes) * 100))
  } while (offset < totalBytes)

  return state
}

export function downloadCommands(
  onProgress: (pct: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) return Promise.reject(makeAbortError())
  if (_mockMode) {
    return new Promise((resolve, reject) => {
      let pct = 0
      const onAbort = () => {
        clearInterval(iv)
        reject(makeAbortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      const iv = setInterval(async () => {
        pct = Math.min(100, pct + 20)
        onProgress(pct)
        if (pct === 100) {
          clearInterval(iv)
          signal?.removeEventListener('abort', onAbort)
          resolve(_mockUploadedBlob ? await _mockUploadedBlob.text() : '')
        }
      }, 80)
    })
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      xhr.abort()
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    xhr.addEventListener('progress', (evt) => {
      if (evt.lengthComputable) {
        onProgress(Math.round((evt.loaded / evt.total) * 100))
      }
    })

    xhr.onload = () => {
      cleanup()
      noteAlive()
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText)
      } else {
        reject(new ApiError(xhr.status, `Download failed: ${xhr.status}`))
      }
    }

    xhr.onerror = () => {
      cleanup()
      reportTrouble()
      reject(new Error('Download network error'))
    }

    xhr.onabort = () => {
      cleanup()
      reject(makeAbortError())
    }

    xhr.open('GET', '/downloadCommands')
    xhr.send()
  })
}

// Pen test moves, at any step with a homed Mural and the pen up. Each answers with the seconds the move takes.
export const raiseBot = (): Promise<number> => {
  if (_mockMode) return Promise.resolve(virtualBot.moveRelative(0, -100))
  return post<number>('/penMove', { command: 'raise' })
}
export const lowerBot = (): Promise<number> => {
  if (_mockMode) return Promise.resolve(virtualBot.moveRelative(0, 100))
  return post<number>('/penMove', { command: 'lower' })
}
/** Moves Mural to a corner of the drawing. */
export const botToCorner = (corner: DrawingCorner): Promise<number> => {
  if (_mockMode) return Promise.resolve(virtualBot.moveToCorner(corner))
  return post<number>('/penMove', { command: 'corner', corner })
}
/** Moves Mural (pen up) to an exact safe-zone coordinate [mm], for validating paper corners. */
export const botToPoint = (x: number, y: number): Promise<number> => {
  if (_mockMode) {
    try {
      return Promise.resolve(virtualBot.moveToPoint(x, y))
    } catch (e) {
      return Promise.reject(new ApiError(400, e instanceof Error ? e.message : String(e)))
    }
  }
  return post<number>('/penMove', { command: 'goto', x: x.toFixed(1), y: y.toFixed(1) })
}
export const botToHome = (): Promise<number> => {
  if (_mockMode) return Promise.resolve(virtualBot.moveToHome())
  return post<number>('/penMove', { command: 'home' })
}

/** Home button: the board saves the step and goes to the homing step. The state has homingReturn. */
export const startHoming = (): Promise<BackendState> =>
  _mockMode ? Promise.resolve(syncMockState()) : post('/startHoming')
/** Back to the saved step. Mural stays homed only when no motor moved. */
export const cancelHoming = (): Promise<BackendState> =>
  _mockMode ? Promise.resolve({ ...syncMockState(), homingReturn: undefined }) : post('/cancelHoming')
/** Pen button: marks the pen as set and lifts it, with no change of step (horn lift). */
export const savePen = (): Promise<BackendState> => {
  if (_mockMode) {
    virtualBot.setPenPosition('up')
    return Promise.resolve(syncMockState())
  }
  return post('/savePen')
}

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
  if (_mockMode) return
  if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    navigator.sendBeacon('/command', new URLSearchParams({ command: 'b-0' }))
  } else {
    void postMotorCommand('b-0').catch(() => {})
  }
}
