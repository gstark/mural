import { useState, useEffect, useMemo, useRef } from 'react'
import { navigate, useHashPath } from './router'
import { ROUTES, entryPhase, phaseForPath, stepOf, type StepKey } from './routes'
import { StepFrame } from './components/StepFrame'
import {
  getState,
  createLocalMockState,
  enableMockMode,
  isLocalModeRequested,
  isMockMode,
  doneWithPhase,
  goBack,
  startHoming,
  setTopDistance,
} from './api'
import { showAlert, showConfirm, showErrorAlert } from './components/AlertModal'
import type { BackendState, UiPhase } from './types'
import type { SvgState } from './svgControl'
import type { RasterImageState } from './rasterControl'
import type { RendererDefinition } from './renderers/index'
import { getRenderersByInputType, RENDERERS } from './renderers/index'
import { parseSvg } from './svgControl'
import { parseRasterImage } from './rasterControl'
import {
  fetchLibrarySource,
  hasMatchingCachedCommands,
  saveToLibrary,
  selectLibraryCommands,
  type LibraryMeta,
  type LibrarySaveRequest,
} from './library'
import { addDebugEntry } from './debugLog'
import { LibraryEntryScreen } from './screens/LibraryEntryScreen'
import { DrawingSelectScreen } from './screens/DrawingSelectScreen'
import { PaperValidateScreen } from './screens/PaperValidateScreen'
import { currentPlace, DEFAULT_WALL_COLOR, loadPlaces, markUsed, newPlace, savePlaces, type Place } from './places'
import type { LoadedMuralJob } from './jobArchive'
import {
  applyPaperCanvasToCommands,
  computePaperLayout,
  fitTransformToCanvas,
  formatPaperSummary,
  generateRegistrationMarksCommands,
  type PaperConfig,
  type PaperLayout,
} from './paper'

import { LoadingScreen } from './screens/LoadingScreen'
import { RetractBeltsScreen } from './screens/RetractBeltsScreen'
import { SetTopDistanceScreen } from './screens/SetTopDistanceScreen'
import { DrawingSurfaceScreen } from './screens/DrawingSurfaceScreen'
import { ExtendToHomeScreen } from './screens/ExtendToHomeScreen'
import { PenCalibrationScreen } from './screens/PenCalibrationScreen'
import { PenInsertScreen } from './screens/PenInsertScreen'
import { SvgUploadScreen } from './screens/SvgUploadScreen'
import { RasterUploadScreen } from './screens/RasterUploadScreen'
import { ChooseRendererScreen } from './screens/ChooseRendererScreen'
import { DrawingPreviewScreen } from './screens/DrawingPreviewScreen'
import { UploadProgressScreen } from './screens/UploadProgressScreen'
import { BeginDrawingScreen } from './screens/BeginDrawingScreen'
import { DrawingBeganScreen } from './screens/DrawingBeganScreen'
import { DebugPanel } from './components/DebugPanel'
import { VirtualBotPanel } from './components/VirtualBotPanel'
import { HomingModal } from './components/HomingModal'
import { Sheet } from './components/Sheet'
import { ConnectionBadge, ConnectionLostOverlay } from './components/ConnectionStatus'
import { useWallColor } from './hooks/useWallColor'
import { virtualBot } from './simulation/virtualBot'
import {
  getConnectionStatus,
  setDemoMode,
  startConnectionMonitor,
  useConnectionResync,
  useConnectionStatus,
} from './connection'
import {
  clearMultiPassJob,
  loadDrawing,
  loadMultiPassJob,
  saveDrawing,
  saveMultiPassJob,
} from './drawingCache'
import { loadSavedPenSpec, loadSavedPenWidth, normalizePenSpec, savePenSpec, type PenSpec } from './penWidth'
import {
  createMultiPassJob,
  currentPassLayer,
  markPassCompleted,
  markPassSkipped,
  multiPassLayersFromRenderLayers,
  nextRemainingPassIndex,
  passDisplayName,
  selectPassIndex,
  type MultiPassJob,
} from './multiPass'

// The step the page shows. While the Home button runs, the board is at a homing step, and the page
// keeps the step it goes back to; the homing shows in a modal over it.
function flowPhase(s: BackendState): BackendState['phase'] {
  return s.homingReturn ?? s.phase
}

const TOOL_BUTTON =
  'min-h-9 rounded-control px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium border bg-plaster border-line text-ink hover:border-marker transition-colors disabled:opacity-40 disabled:cursor-not-allowed'

export default function App() {
  const [backendState, setBackendState] = useState<BackendState | null>(null)

  // SVG pipeline state
  const [svgState, setSvgState] = useState<SvgState | null>(null)
  const [rasterState, setRasterState] = useState<RasterImageState | null>(null)
  const [inputType, setInputType] = useState<'svg' | 'raster' | null>(null)
  const [selectedRenderer, setSelectedRenderer] = useState<RendererDefinition | null>(null)
  const [renderedCommands, setRenderedCommands] = useState<string | null>(null)
  const renderedLines = useMemo(() => renderedCommands?.split('\n') ?? null, [renderedCommands])
  // Drawing library: the save request from the preview, and whether the image came from the library
  const [libraryRequest, setLibraryRequest] = useState<LibrarySaveRequest | null>(null)
  // True while the library save runs. Mural writes nothing to the library while it draws, so the
  // drawing must not start before the save ends.
  const [librarySaving, setLibrarySaving] = useState(false)
  // The saved drawing that is open, the one whose settings are being edited, and whether
  // "Draw it" sends the drawing without the editor
  const [openEntry, setOpenEntry] = useState<LibraryMeta | null>(null)
  const [editingEntry, setEditingEntry] = useState<LibraryMeta | null>(null)
  const [quickDraw, setQuickDraw] = useState(false)
  const [quickDrawEntry, setQuickDrawEntry] = useState<LibraryMeta | null>(null)
  // What the person is typing on the distance step, so the wall diagram follows it
  const [draftDistance, setDraftDistance] = useState<number | null>(null)
  // Surface choice from Step 1 (DrawingSurface) passed into Step 2 (SetTopDistance).
  const [surfaceMode, setSurfaceMode] = useState<'wall' | 'paper' | null>(null)
  const [surfaceInitialPhase, setSurfaceInitialPhase] = useState<'choose' | 'paper'>('choose')
  // Active paper can be null for Full wall even when the wall has a saved sheet.
  const [paper, setPaper] = useState<PaperConfig | null>(null)
  const selectedSurface = surfaceMode ?? (paper ? 'paper' : 'wall')
  // Live draft paper on Step 1 (DrawingSurface) so the virtual bot displays paper & draw borders while editing.
  const [draftPaper, setDraftPaper] = useState<PaperConfig | null>(null)
  // True when the uploaded commands are standalone paper registration marks (not a saved drawing).
  const [isRegistrationMarks, setIsRegistrationMarks] = useState(false)
  // Drawing pen tip size / spec the current uploaded/selected job was rendered for.
  const [activePenWidthMm, setActivePenWidthMm] = useState<number | null>(null)
  const [activePenSpec, setActivePenSpec] = useState<PenSpec | null>(null)
  // Preview PNG data URL and job name for offline archive export / imported job display.
  const [activePreviewDataUrl, setActivePreviewDataUrl] = useState<string | null>(null)
  const [loadedJobName, setLoadedJobName] = useState<string | null>(null)
  // Ordered multi-pen job state (when drawing or exporting 2+ pen passes with home swaps).
  const [multiPassJob, setMultiPassJob] = useState<MultiPassJob | null>(null)
  // Recovered multi-pass job from IndexedDB when the browser reloads between passes while homed.
  const [resumableMultiPassJob, setResumableMultiPassJob] = useState<MultiPassJob | null>(null)
  const multiPassHydratedRef = useRef(false)
  // This page shows one drawing until the user continues from its end card. A resync after the
  // drawing ended must not leave the drawing screen or switch it to another drawing.
  const [followedDrawing, setFollowedDrawing] = useState<{
    id: number | null
    commands?: string[] | null
    speed?: number
  } | null>(null)
  const followedDrawingRef = useRef<{
    id: number | null
    commands?: string[] | null
    speed?: number
  } | null>(null)
  // A new key gives the drawing screen a new status listener for the next drawing, also on a page
  // that never left that screen.
  const [drawingScreenKey, setDrawingScreenKey] = useState(0)

  // The URL picks the screen, within the step the board is at. A route for another step, or a
  // screen whose in-memory input is gone (after a reload), falls back to the step's first screen.
  const path = useHashPath()
  const uiPhase = resolvePhase(phaseForPath(path))

  function resolvePhase(requested: UiPhase | null): UiPhase {
    if (!backendState) return 'loading'
    if (followedDrawing) return 'DrawingBegan'
    const entry = entryPhase(flowPhase(backendState), backendState.drawing)
    // While Mural draws, no other screen of the step can do anything.
    if (backendState.drawing) return entry
    // Surface and Distance both run while the board is at SetTopDistance.
    if (requested === 'SetTopDistance' && entry === 'DrawingSurface') {
      return hasInputFor(requested) ? requested : entry
    }
    // Uploading a prepared offline job archive runs while the board is at RetractBelts.
    if (requested === 'UploadProgress' && entry === 'RetractBelts' && hasInputFor('UploadProgress')) {
      return requested
    }
    if (!requested || stepOf(requested) !== stepOf(entry) || !hasInputFor(requested)) return entry
    return requested
  }

  function hasInputFor(phase: UiPhase): boolean {
    switch (phase) {
      case 'SetTopDistance':
        return surfaceMode !== null
      case 'ChooseRenderer':
        return inputType !== null
      case 'DrawingPreview':
        return selectedRenderer !== null && (svgState !== null || rasterState !== null)
      case 'UploadProgress':
        return renderedCommands !== null
      case 'LibraryEntry':
        return openEntry !== null
      default:
        return true
    }
  }

  // The route changes only after the state for the new screen has committed. A hash change makes
  // React render at once, ahead of state set after an await. In WebKit that render came first, found
  // no input for the new screen, and the effect below then replaced the route with the step's first screen.
  const [pendingRoute, setPendingRoute] = useState<string | null>(null)

  function setUiPhase(phase: UiPhase) {
    if (phase !== 'loading') setPendingRoute(ROUTES[phase])
  }

  // Keep the address bar on the screen that is shown.
  useEffect(() => {
    if (uiPhase !== 'loading' && ROUTES[uiPhase] !== path) navigate(ROUTES[uiPhase], { replace: true })
  }, [uiPhase, path])

  useEffect(() => {
    if (pendingRoute === null) return
    setPendingRoute(null)
    navigate(pendingRoute)
  }, [pendingRoute])

  const connection = useConnectionStatus()
  const resync = useConnectionResync()
  // The board step that this page last saw, for the comparison after a reconnect.
  const boardPhase = useRef<BackendState['phase'] | null>(null)
  // Goes up on every state transition so a late resync /getState answer is dropped.
  const stateVersion = useRef(0)
  // Drawing IDs this page already dismissed: a late /getState must not open them again.
  const dismissedDrawingIds = useRef(new Set<number>())
  const content = useRef<HTMLDivElement>(null)

  useEffect(() => startConnectionMonitor(), [])

  useEffect(() => {
    boardPhase.current = backendState ? flowPhase(backendState) : null
  }, [backendState])

  // Restore saved paper only until the user chooses a surface for this session.
  const activeTopDistance = backendState?.topDistance && backendState.topDistance > 0 ? backendState.topDistance : null
  useEffect(() => {
    if (surfaceMode !== null || activeTopDistance === null) return
    let cancelled = false
    loadPlaces()
      .then((places) => {
        if (cancelled) return
        const match = currentPlace(places, activeTopDistance)
        if (match) setPaper(match.paper ?? null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeTopDistance, surfaceMode])

  const paperLayout = useMemo(() => {
    if (!paper || !activeTopDistance || !backendState?.safeWidth || backendState.safeWidth <= 0) return null
    return computePaperLayout(
      paper,
      activeTopDistance,
      backendState.safeWidth,
      backendState.safeXFraction,
      backendState.safeYFraction,
    )
  }, [paper, activeTopDistance, backendState?.safeWidth, backendState?.safeXFraction, backendState?.safeYFraction])

  const canvasKey = useMemo(() => {
    if (paperLayout) {
      return `paper:${paperLayout.canvasLeft.toFixed(1)},${paperLayout.canvasTop.toFixed(1)},${paperLayout.canvasWidth.toFixed(1)},${paperLayout.canvasHeight.toFixed(1)}`
    }
    if (backendState?.safeWidth && backendState.safeWidth > 0) {
      return `wall:${backendState.safeWidth.toFixed(1)}`
    }
    return undefined
  }, [paperLayout, backendState?.safeWidth])

  // Virtual backend state used by upload/preview/renderers so they work in local paper-canvas
  // coordinates [0, canvasWidth] × [0, canvasHeight]; commands are shifted & clipped on accept.
  const renderBackendState = useMemo(() => {
    if (!backendState || !paperLayout) return backendState
    return {
      ...backendState,
      safeWidth: paperLayout.canvasWidth,
      homeX: (backendState.homeX ?? 0) - paperLayout.canvasLeft,
      homeY: (backendState.homeY ?? 0) - paperLayout.canvasTop,
    }
  }, [backendState, paperLayout])

  function handlePaperChange(nextPaper: PaperConfig | null) {
    setPaper(nextPaper)
    if (activeTopDistance === null) return
    void loadPlaces()
      .then((places) => {
        const match = currentPlace(places, activeTopDistance)
        if (!match) return
        return savePlaces(places.map((p) => (p.id === match.id ? { ...p, paper: nextPaper } : p)))
      })
      .catch((e) => addDebugEntry('ui', `Saving paper settings failed: ${e instanceof Error ? e.message : String(e)}`))
  }

  useEffect(() => {
    followedDrawingRef.current = followedDrawing
  }, [followedDrawing])

  // A page that follows a drawing it did not start in this session (a reload, for example) gets the
  // commands from this browser's cache, if this browser started that drawing. With the commands,
  // the drawing screen shows the whole drawing and the time left.
  const followedId = followedDrawing?.id ?? null
  const followedHasCommands = Boolean(followedDrawing?.commands)
  useEffect(() => {
    if (followedId === null || followedHasCommands) return
    let current = true
    void loadDrawing(followedId).then((saved) => {
      if (!current || !saved || followedDrawingRef.current?.id !== followedId) return
      const next = { id: followedId, commands: saved.commands, speed: saved.speed }
      followedDrawingRef.current = next
      setFollowedDrawing(next)
    })
    return () => {
      current = false
    }
  }, [followedId, followedHasCommands])

  useEffect(() => {
    if (!backendState || isMockMode() || multiPassHydratedRef.current || multiPassJob !== null) return
    multiPassHydratedRef.current = true
    let cancelled = false
    void loadMultiPassJob().then((saved) => {
      if (cancelled || !saved) return
      const boardTop = backendState.topDistance && backendState.topDistance > 0 ? backendState.topDistance : null
      if (boardTop !== null && saved.topDistance !== null && Math.abs(boardTop - saved.topDistance) > 1.5) {
        return
      }
      const phase = flowPhase(backendState)
      if (backendState.drawing && saved.activeDrawingId !== null && backendState.drawingId === saved.activeDrawingId) {
        setMultiPassJob(saved.job)
        const layer = currentPassLayer(saved.job)
        if (layer) {
          setActivePenSpec(layer.pen)
          setActivePenWidthMm(layer.pen.tipWidthMm)
        }
        return
      }
      if ((phase === 'PenCalibration' || phase === 'BeginDrawing') && backendState.commandsReady) {
        setMultiPassJob(saved.job)
        const layer = currentPassLayer(saved.job)
        if (layer) {
          setRenderedCommands(layer.commands)
          setActivePenSpec(layer.pen)
          setActivePenWidthMm(layer.pen.tipWidthMm)
        }
        return
      }
      if (phase === 'SvgSelect' && backendState.homed) {
        let reconciled = saved.job
        if (
          saved.activeDrawingId !== null &&
          backendState.lastDrawing?.id === saved.activeDrawingId &&
          !backendState.lastDrawing.stopped &&
          !backendState.lastDrawing.error &&
          backendState.lastDrawing.atHome
        ) {
          reconciled = markPassCompleted(reconciled)
          void saveMultiPassJob({
            job: reconciled,
            topDistance: boardTop ?? saved.topDistance,
            activeDrawingId: null,
            savedAt: new Date().toISOString(),
          })
        }
        if (nextRemainingPassIndex(reconciled, -1) !== null) {
          setResumableMultiPassJob(reconciled)
        } else {
          void clearMultiPassJob()
        }
      }
    })
    return () => {
      cancelled = true
    }
  }, [backendState, multiPassJob])

  function persistMultiPass(job: MultiPassJob | null, activeDrawingId: number | null = null, topOverride?: number | null) {
    if (!job || job.layers.length < 2) {
      setResumableMultiPassJob(null)
      void clearMultiPassJob()
      return
    }
    setResumableMultiPassJob(null)
    if (isMockMode()) return
    void saveMultiPassJob({
      job,
      topDistance: topOverride ?? activeTopDistance,
      activeDrawingId,
      savedAt: new Date().toISOString(),
    })
  }

  function handleResumeMultiPassJob(job: MultiPassJob, nextPassIndex: number) {
    const updated = selectPassIndex(job, nextPassIndex)
    const nextLayer = currentPassLayer(updated)
    if (!nextLayer) return
    setResumableMultiPassJob(null)
    setLibraryRequest(null)
    setIsRegistrationMarks(false)
    setMultiPassJob(updated)
    setRenderedCommands(nextLayer.commands)
    setActivePenSpec(nextLayer.pen)
    setActivePenWidthMm(nextLayer.pen.tipWidthMm)
    setLoadedJobName(updated.name)
    persistMultiPass(updated, null)
    setUiPhase('UploadProgress')
  }

  function handleDismissResumableJob() {
    setResumableMultiPassJob(null)
    void clearMultiPassJob()
  }

  function activateLocalMode() {
    stateVersion.current++
    const mock = createLocalMockState({ phase: 'SetTopDistance', homed: true, commandsReady: false })
    enableMockMode(mock)
    setDemoMode()
    setBackendState(mock)
    setUiPhase('DrawingSurface')
  }

  // Reads the board state when the page opens, and again each time the board comes back or
  // restarts (resync): the board can then be at another step.
  useEffect(() => {
    if (isLocalModeRequested()) {
      activateLocalMode()
      return
    }
    const version = ++stateVersion.current
    getState()
      .then((s) => {
        if (version !== stateVersion.current) return
        if (!s?.phase) throw new Error('No backend')
        if (s.drawing && s.drawingId !== undefined && dismissedDrawingIds.current.has(s.drawingId)) return
        if (s.drawing && followedDrawingRef.current === null) {
          const next = { id: s.drawingId ?? null }
          followedDrawingRef.current = next
          setFollowedDrawing(next)
        }
        if (followedDrawingRef.current === null && boardPhase.current !== null && boardPhase.current !== flowPhase(s)) {
          handleStateUpdate(s)
        } else {
          // No navigation: a reload keeps its route when the board is still at that step.
          setBackendState(s)
        }
      })
      .catch(() => {
        if (version !== stateVersion.current || boardPhase.current !== null) return
        if (import.meta.env.DEV) {
          activateLocalMode()
        } else if (getConnectionStatus() === 'online') {
          // The board answers, but not with a state. With no answer at all, the overlay shows.
          showErrorAlert('Failed to retrieve state')
        }
      })
  }, [resync])

  function handleStateUpdate(s: BackendState) {
    stateVersion.current++
    if (s.drawing && followedDrawingRef.current === null) {
      const next = { id: s.drawingId ?? null }
      followedDrawingRef.current = next
      setFollowedDrawing(next)
    }
    setBackendState(s)
    setUiPhase(entryPhase(flowPhase(s), s.drawing))
  }

  // A state from the Home or Pen modal. The page stays on its screen while the step is the same.
  function handleModalState(s: BackendState) {
    if (backendState && flowPhase(s) === flowPhase(backendState)) {
      stateVersion.current++
      setBackendState(s)
    } else {
      handleStateUpdate(s)
    }
  }

  const [penOpen, setPenOpen] = useState(false)
  const [debugOpen, setDebugOpen] = useState(false)
  const [debugOnline, setDebugOnline] = useState(true)

  async function handleHomeButton() {
    try {
      handleModalState(await startHoming())
    } catch (err) {
      await showAlert(`Homing did not start: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // Mural is at home after a drawing, and the board is at the drawing step again.
  async function handleDrawingDone(dismissedId: number | null) {
    // Read the board first: without an answer the page stays on the end card, and the button
    // works again.
    let s: BackendState
    try {
      s = await getState()
    } catch (e) {
      await showAlert(e instanceof Error ? e.message : 'Failed to retrieve state')
      return
    }
    const id = dismissedId ?? followedDrawingRef.current?.id ?? null
    if (id !== null) dismissedDrawingIds.current.add(id)
    // The next drawing starts from the choice of the input. Nothing of this one stays, so an old
    // route cannot upload it again.
    // Another page can have started the next drawing: then follow that one.
    const next = s.drawing ? { id: s.drawingId ?? null } : null
    followedDrawingRef.current = next
    setFollowedDrawing(next)
    setDrawingScreenKey((k) => k + 1)
    startNew()
    setSvgState(null)
    setRasterState(null)
    setSelectedRenderer(null)
    setInputType(null)
    setRenderedCommands(null)
    setLibraryRequest(null)
    setOpenEntry(null)
    setMultiPassJob(null)
    persistMultiPass(null)
    handleStateUpdate(s)
  }

  // Advances a multi-pass job to another pass while Mural holds at home: uploads the chosen
  // pass directly so the board parks the pen at loading depth for the swap with no re-homing.
  async function handleAdvancePass(
    dismissedId: number | null,
    nextPassIndex: number,
    currentOutcome: 'completed' | 'skipped' | 'none',
    skipIndices: number[] = [],
  ) {
    if (!multiPassJob) return
    let s: BackendState
    try {
      s = await getState()
    } catch (e) {
      await showAlert(e instanceof Error ? e.message : 'Failed to retrieve state')
      return
    }
    const id = dismissedId ?? followedDrawingRef.current?.id ?? null
    if (id !== null) dismissedDrawingIds.current.add(id)

    if (s.drawing) {
      const next = { id: s.drawingId ?? null }
      followedDrawingRef.current = next
      setFollowedDrawing(next)
      setDrawingScreenKey((k) => k + 1)
      handleStateUpdate(s)
      return
    }

    let updated = multiPassJob
    if (currentOutcome === 'completed') updated = markPassCompleted(updated)
    else if (currentOutcome === 'skipped') updated = markPassSkipped(updated)
    for (const skipIdx of skipIndices) {
      updated = markPassSkipped(updated, skipIdx)
    }
    updated = selectPassIndex(updated, nextPassIndex)
    const nextLayer = currentPassLayer(updated)
    if (!nextLayer) {
      await handleDrawingDone(dismissedId)
      return
    }

    stateVersion.current++
    followedDrawingRef.current = null
    setFollowedDrawing(null)
    setDrawingScreenKey((k) => k + 1)
    setLibraryRequest(null)
    setMultiPassJob(updated)
    setRenderedCommands(nextLayer.commands)
    setActivePenSpec(nextLayer.pen)
    setActivePenWidthMm(nextLayer.pen.tipWidthMm)
    persistMultiPass(updated, null)
    setBackendState(s)
    setUiPhase('UploadProgress')
  }

  function startNew() {
    setEditingEntry(null)
    setQuickDraw(false)
    setQuickDrawEntry(null)
    setIsRegistrationMarks(false)
    setActivePenWidthMm(null)
    setActivePenSpec(null)
    setActivePreviewDataUrl(null)
    setLoadedJobName(null)
    setMultiPassJob(null)
    persistMultiPass(null)
  }

  // Loads an offline .mural.zip job right from the landing page: presets wall distance & paper,
  // queues the commands for upload + verification, and drops the user into Belts / Home.
  async function handleImportJob(job: LoadedMuralJob) {
    const { manifest, commands, layers, previewDataUrl } = job
    try {
      localStorage.setItem('muralSpeed', String(manifest.speed))
    } catch {
      // Ignore storage errors.
    }
    try {
      const places = await loadPlaces()
      const existing = currentPlace(places, manifest.topDistance)
      if (existing) {
        const updated = markUsed(places, existing.id).map((p) =>
          p.id === existing.id ? { ...p, paper: manifest.paper } : p,
        )
        await savePlaces(updated)
      } else {
        const place = newPlace(manifest.name, manifest.topDistance, DEFAULT_WALL_COLOR, manifest.paper)
        await savePlaces([place, ...places])
      }
    } catch (e) {
      addDebugEntry('ui', `Saving imported wall setup failed: ${e instanceof Error ? e.message : String(e)}`)
    }

    const nextState = await setTopDistance(manifest.topDistance)
    stateVersion.current++
    setSurfaceMode(manifest.paper ? 'paper' : 'wall')
    setPaper(manifest.paper)
    setIsRegistrationMarks(false)
    setLibraryRequest(null)
    if (layers && layers.length > 1) {
      const mp = createMultiPassJob(manifest.name, layers)
      setMultiPassJob(mp)
      setActivePenSpec(mp.layers[0].pen)
      setActivePenWidthMm(mp.layers[0].pen.tipWidthMm)
      setRenderedCommands(mp.layers[0].commands)
      persistMultiPass(mp, null, manifest.topDistance)
    } else {
      setMultiPassJob(null)
      persistMultiPass(null)
      setActivePenSpec(manifest.penSpec)
      setActivePenWidthMm(manifest.penWidthMm)
      setRenderedCommands(commands)
    }
    setActivePreviewDataUrl(previewDataUrl)
    setLoadedJobName(manifest.name)
    setBackendState(nextState)
    setUiPhase('UploadProgress')
  }

  async function handleSelectSavedPlace(chosenPlace: Place) {
    try {
      const places = await loadPlaces()
      await savePlaces(markUsed(places, chosenPlace.id))
    } catch (e) {
      addDebugEntry('ui', `Updating saved wall usage failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    const nextState = await setTopDistance(chosenPlace.distance)
    setSurfaceMode(chosenPlace.paper ? 'paper' : 'wall')
    setPaper(chosenPlace.paper ?? null)
    setDraftPaper(null)
    setDraftDistance(null)
    if (isMockMode()) {
      handleStateUpdate(await doneWithPhase())
    } else {
      handleStateUpdate(nextState)
    }
  }

  // The distance is set, and the board moves to Belts (or Drawing in local mock mode).
  function handleDistanceSet(s: BackendState, chosenPlace: Place) {
    setPaper(selectedSurface === 'wall' ? null : chosenPlace.paper ?? null)
    if (isMockMode()) {
      void doneWithPhase().then(handleStateUpdate)
    } else {
      handleStateUpdate(s)
    }
  }

  // Going back to Surface, Distance, or Belts makes the board forget its homing, so ask first.
  async function handleGoBack(target: StepKey) {
    // Surface and Distance share the board's SetTopDistance phase. Going back from Distance to
    // Surface needs no board command.
    if (target === 'surface' && backendState && flowPhase(backendState) === 'SetTopDistance') {
      setSurfaceInitialPhase('choose')
      setUiPhase('DrawingSurface')
      return
    }
    if (!isMockMode() && (target === 'surface' || target === 'distance' || target === 'belts') && backendState?.homed) {
      const what =
        target === 'surface'
          ? 'Go back to Surface?'
          : target === 'distance'
            ? 'Go back to Distance?'
            : 'Go back to Belts?'
      if (
        !(await showConfirm(
          `${what} Mural forgets its position. Afterwards, home it again, or choose "At its home position" if it has not moved.`,
          { confirmLabel: 'Go back' },
        ))
      ) {
        return
      }
    }
    try {
      startNew()
      if (target === 'surface') {
        setSurfaceInitialPhase('choose')
        handleStateUpdate(await goBack('distance'))
      } else if (target === 'distance') {
        setSurfaceMode(paper ? 'paper' : 'wall')
        const next = await goBack('distance')
        stateVersion.current++
        setBackendState(next)
        setUiPhase('SetTopDistance')
      } else {
        handleStateUpdate(await goBack(target))
      }
    } catch (e) {
      void showErrorAlert(e instanceof Error ? e.message : 'Could not go back')
    }
  }

  async function handleNewDrawingFile(file: File) {
    const canvasWidth = renderBackendState?.safeWidth ?? 1000
    const isSvg = file.name.toLowerCase().endsWith('.svg') || file.type === 'image/svg+xml'
    if (isSvg) {
      const parsedBase = parseSvg(await file.text(), canvasWidth)
      const transform = paperLayout
        ? fitTransformToCanvas(parsedBase.width, parsedBase.baseHeight, canvasWidth, paperLayout.canvasHeight)
        : parsedBase.transform
      startNew()
      setSvgState({ ...parsedBase, transform, sourceFile: file })
      setRasterState(null)
      setInputType('svg')
      setUiPhase('SvgSelect')
    } else {
      const parsedBase = await parseRasterImage(file, canvasWidth)
      const transform = paperLayout
        ? fitTransformToCanvas(parsedBase.naturalWidth, parsedBase.naturalHeight, canvasWidth, paperLayout.canvasHeight)
        : parsedBase.transform
      startNew()
      setRasterState({ ...parsedBase, transform })
      setSvgState(null)
      setInputType('raster')
      setUiPhase('RasterSelect')
    }
  }

  function handleOpenEntry(meta: LibraryMeta) {
    setOpenEntry(meta)
    setUiPhase('LibraryEntry')
  }

  function handleEntryChanged(meta: LibraryMeta | null) {
    setOpenEntry(meta)
    if (!meta) setUiPhase('InputSelect')
  }

  // Loads a library entry into the normal pipeline with its saved position, renderer and settings.
  // quick: use cached commands on Mural when available ("Draw it"), otherwise render and send at once.
  async function loadEntry(meta: LibraryMeta, quick: boolean) {
    if (quick && hasMatchingCachedCommands(meta, backendState?.safeWidth, backendState?.commandsInRam, canvasKey)) {
      try {
        const nextState = await selectLibraryCommands(meta)
        addDebugEntry('ui', `Used cached commands for "${meta.name}" (${meta.id})`)
        setRenderedCommands(isMockMode() ? virtualBot.getLoadedCommands() || null : null)
        setLibraryRequest(null)
        startNew()
        if (meta.penSpec) {
          savePenSpec(meta.penSpec)
          setActivePenSpec(meta.penSpec)
          setActivePenWidthMm(meta.penSpec.tipWidthMm)
        } else if (meta.penWidthMm !== undefined) {
          const inferred = normalizePenSpec({ tipWidthMm: meta.penWidthMm })
          savePenSpec(inferred)
          setActivePenSpec(inferred)
          setActivePenWidthMm(inferred.tipWidthMm)
        }
        handleStateUpdate(nextState)
        return
      } catch (e) {
        addDebugEntry(
          'ui',
          `Cached commands unavailable for "${meta.name}", rendering instead: ${e instanceof Error ? e.message : String(e)}`,
        )
      }
    }
    const file = await fetchLibrarySource(meta)
    const canvasWidth = renderBackendState?.safeWidth ?? 1000
    const isIdentity =
      meta.transform[0] === 1 &&
      meta.transform[1] === 0 &&
      meta.transform[2] === 0 &&
      meta.transform[3] === 1 &&
      meta.transform[4] === 0 &&
      meta.transform[5] === 0
    if (meta.type === 'svg') {
      const parsed = parseSvg(await file.text(), canvasWidth)
      const transform =
        paperLayout && isIdentity
          ? fitTransformToCanvas(parsed.width, parsed.baseHeight, canvasWidth, paperLayout.canvasHeight)
          : meta.transform
      setSvgState({ ...parsed, transform, sourceFile: file })
      setRasterState(null)
    } else {
      const parsed = await parseRasterImage(file, canvasWidth)
      const transform =
        paperLayout && isIdentity
          ? fitTransformToCanvas(parsed.naturalWidth, parsed.naturalHeight, canvasWidth, paperLayout.canvasHeight)
          : meta.transform
      setRasterState({ ...parsed, transform })
      setSvgState(null)
    }
    setInputType(meta.type)
    setEditingEntry(quick ? null : meta)
    setQuickDraw(quick)
    setQuickDrawEntry(quick ? meta : null)
    const renderer = RENDERERS.find((r) => r.id === meta.rendererId && r.inputType === meta.type)
    if (renderer) {
      // The preview screen starts from the last params stored for its renderer.
      localStorage.setItem(`muralParams_${renderer.id}`, JSON.stringify(meta.params))
      if (meta.penSpec) savePenSpec(meta.penSpec)
      else if (meta.penWidthMm !== undefined) savePenSpec(normalizePenSpec({ tipWidthMm: meta.penWidthMm }))
      setSelectedRenderer(renderer)
      setUiPhase('DrawingPreview')
    } else {
      // The saved style no longer exists: pick one, then edit as usual.
      setQuickDraw(false)
      setUiPhase('ChooseRenderer')
    }
  }

  function handleBackToInputSelect() {
    startNew()
    setSvgState(null)
    setRasterState(null)
    setSelectedRenderer(null)
    setInputType(null)
    setUiPhase('InputSelect')
  }

  function handleSvgPreview(state: SvgState) {
    setSvgState(state)
    setUiPhase('ChooseRenderer')
  }

  function handleRasterPreview(state: RasterImageState) {
    setRasterState(state)
    const rasterRenderers = getRenderersByInputType('raster')
    if (rasterRenderers.length === 1) {
      setSelectedRenderer(rasterRenderers[0])
      setUiPhase('DrawingPreview')
    } else {
      setUiPhase('ChooseRenderer')
    }
  }

  function handleRendererChosen(renderer: RendererDefinition) {
    setSelectedRenderer(renderer)
    setUiPhase('DrawingPreview')
  }

  function handleBackFromChooseRenderer() {
    setUiPhase(inputType === 'raster' ? 'RasterSelect' : 'SvgSelect')
  }

  function handleBackFromDrawingPreview() {
    if (inputType === 'raster' && getRenderersByInputType('raster').length === 1) {
      setUiPhase('RasterSelect')
    } else {
      setUiPhase('ChooseRenderer')
    }
  }

  function handleCommandsAccepted(commands: string, library: LibrarySaveRequest) {
    const translate = (raw: string) => (paperLayout ? applyPaperCanvasToCommands(raw, paperLayout) : raw)
    setIsRegistrationMarks(false)
    setLibraryRequest(library)
    setActivePreviewDataUrl(library.previewDataUrl)
    setLoadedJobName(null)
    if (library.layers && library.layers.length > 1) {
      const passLayers = multiPassLayersFromRenderLayers(library.layers, translate)
      const jobTitle = editingEntry?.name ?? rasterState?.file.name ?? svgState?.sourceFile?.name ?? 'Mural drawing'
      const mp = createMultiPassJob(jobTitle, passLayers)
      setMultiPassJob(mp)
      setActivePenSpec(mp.layers[0].pen)
      setActivePenWidthMm(mp.layers[0].pen.tipWidthMm)
      setRenderedCommands(mp.layers[0].commands)
      persistMultiPass(mp, null)
    } else {
      setMultiPassJob(null)
      persistMultiPass(null)
      setActivePenWidthMm(library.penWidthMm ?? library.penSpec?.tipWidthMm ?? null)
      setActivePenSpec(library.penSpec ?? null)
      setRenderedCommands(translate(commands))
    }
    setUiPhase('UploadProgress')
  }

  function handlePrintRegistrationMarks(layout: PaperLayout) {
    startNew()
    setSvgState(null)
    setRasterState(null)
    setSelectedRenderer(null)
    setInputType(null)
    setLibraryRequest(null)
    setIsRegistrationMarks(true)
    setRenderedCommands(generateRegistrationMarksCommands(layout))
    setUiPhase('UploadProgress')
  }

  function handleUploadDone(s: BackendState) {
    handleStateUpdate(s)
    saveUploadToLibrary()
  }

  // Runs in the background: a failed library save must not get in the way of drawing.
  function saveUploadToLibrary() {
    const safeWidth = backendState?.safeWidth
    const isMultiLayer = Boolean(libraryRequest?.layers && libraryRequest.layers.length > 1)
    const canCacheCommands = !backendState?.commandsInRam && safeWidth !== undefined && !isMultiLayer
    if (libraryRequest?.save) {
      const req = libraryRequest
      setLibraryRequest(null)
      const source = inputType === 'svg' ? svgState?.sourceFile : rasterState?.file
      const transform = inputType === 'svg' ? svgState?.transform : rasterState?.transform
      if (!source || !transform || !inputType) return
      setLibrarySaving(true)
      saveToLibrary(source, inputType, transform, req, editingEntry, {
        commandsSafeWidth: canCacheCommands ? safeWidth : undefined,
        commandsCanvasKey: canCacheCommands ? canvasKey : undefined,
        commands: canCacheCommands ? (renderedCommands ?? undefined) : undefined,
      })
        .catch((e) => addDebugEntry('ui', `Library save failed: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => setLibrarySaving(false))
      return
    }
    // An existing library entry drawn via "Draw it" without cached commands (e.g. saved before
    // caching or after a wall-width change): cache the freshly uploaded /commands back onto it.
    if (quickDraw && quickDrawEntry && canCacheCommands) {
      setLibrarySaving(true)
      saveToLibrary(
        null,
        quickDrawEntry.type,
        quickDrawEntry.transform,
        {
          save: true,
          previewDataUrl: null,
          rendererId: quickDrawEntry.rendererId,
          params: quickDrawEntry.params,
          penWidthMm: quickDrawEntry.penWidthMm ?? activePenWidthMm ?? loadSavedPenWidth(),
          penSpec: quickDrawEntry.penSpec ?? activePenSpec ?? loadSavedPenSpec(),
          penKit: quickDrawEntry.penKit,
        },
        quickDrawEntry,
        {
          commandsSafeWidth: safeWidth,
          commandsCanvasKey: canvasKey,
          skipSource: true,
          commands: renderedCommands ?? undefined,
        },
      )
        .then((updated) => {
          setOpenEntry((prev) => (prev?.id === updated.id ? updated : prev))
        })
        .catch((e) => addDebugEntry('ui', `Caching library commands failed: ${e instanceof Error ? e.message : String(e)}`))
        .finally(() => setLibrarySaving(false))
    }
  }

  function handleBackFromUpload() {
    if (selectedRenderer && (svgState || rasterState)) {
      setUiPhase('DrawingPreview')
    } else if (backendState && flowPhase(backendState) === 'RetractBelts') {
      setUiPhase('RetractBelts')
    } else {
      setUiPhase('InputSelect')
    }
  }

  const step = stepOf(uiPhase)
  const wideScreen =
    uiPhase === 'InputSelect' ||
    uiPhase === 'LibraryEntry' ||
    uiPhase === 'ChooseRenderer' ||
    uiPhase === 'DrawingPreview' ||
    uiPhase === 'RasterSelect' ||
    uiPhase === 'SvgSelect' ||
    uiPhase === 'PaperValidate' ||
    uiPhase === 'BeginDrawing' ||
    uiPhase === 'DrawingBegan'
  const surfaceSummary = paper ? formatPaperSummary(paper) : 'Full wall'
  const boardDistance =
    backendState?.topDistance !== undefined && backendState.topDistance > 0 ? backendState.topDistance : null
  const distance = step === 'distance' ? draftDistance : step === 'surface' ? null : boardDistance
  const virtualTopDistance =
    draftDistance !== null && draftDistance > 100
      ? draftDistance
      : boardDistance ?? 1667
  const virtualWallColor = useWallColor(virtualTopDistance)

  // Keep the virtual bot's hanging pin spacing synced while previewing distances on Step 2.
  useEffect(() => {
    if (!isMockMode() || step !== 'distance') return
    if (draftDistance !== null && draftDistance > 100) {
      virtualBot.setGeometry(draftDistance, backendState?.pulleyDiameter, true)
    }
  }, [step, draftDistance, backendState?.pulleyDiameter])

  // Keep the virtual bot's active ink color & width synced with the active pen or pass.
  useEffect(() => {
    if (!isMockMode()) return
    virtualBot.setPenAppearance(activePenSpec?.color, activePenWidthMm ?? activePenSpec?.tipWidthMm)
  }, [activePenSpec, activePenWidthMm])

  const virtualPaperLayout = useMemo(() => {
    const activePaper = step === 'surface' ? (draftPaper ?? paper) : paper
    if (step !== 'surface' && paperLayout) return paperLayout
    if (!activePaper) return null
    const safeX = backendState?.safeXFraction ?? 0.2
    const safeY = backendState?.safeYFraction ?? 0.25
    const safeW = virtualTopDistance * (1 - 2 * safeX)
    return computePaperLayout(activePaper, virtualTopDistance, safeW, safeX, safeY)
  }, [step, draftPaper, paperLayout, paper, virtualTopDistance, backendState?.safeXFraction, backendState?.safeYFraction])

  let currentScreen
  switch (uiPhase) {
    case 'loading':
      currentScreen = <LoadingScreen />
      break
    case 'RetractBelts':
      currentScreen = (
        <RetractBeltsScreen
          distance={backendState && backendState.topDistance && backendState.topDistance > 0 ? backendState.topDistance : null}
          commandsReady={backendState?.commandsReady}
          jobName={loadedJobName}
          onDone={handleStateUpdate}
        />
      )
      break
    case 'DrawingSurface':
      currentScreen = (
        <DrawingSurfaceScreen
          key={surfaceInitialPhase}
          paper={paper}
          initialPhase={surfaceInitialPhase}
          onDraftPaperChange={setDraftPaper}
          onSelectSavedPlace={handleSelectSavedPlace}
          onChooseWall={() => {
            setSurfaceMode('wall')
            setPaper(null)
            setDraftPaper(null)
            setDraftDistance(null)
            setUiPhase('SetTopDistance')
          }}
          onChoosePaper={(chosenPaper) => {
            setSurfaceMode('paper')
            setPaper(chosenPaper)
            setDraftPaper(null)
            setDraftDistance(null)
            setUiPhase('SetTopDistance')
          }}
          onImportJob={handleImportJob}
        />
      )
      break
    case 'SetTopDistance':
      currentScreen = (
        <SetTopDistanceScreen
          surfaceMode={selectedSurface}
          paper={paper}
          savedTopDistance={backendState?.savedTopDistance}
          safeXFraction={backendState?.safeXFraction}
          safeYFraction={backendState?.safeYFraction}
          onDistanceChange={setDraftDistance}
          onBack={() => {
            setSurfaceInitialPhase(surfaceMode === 'paper' ? 'paper' : 'choose')
            setUiPhase('DrawingSurface')
          }}
          onDone={handleDistanceSet}
        />
      )
      break
    case 'ExtendToHome':
      currentScreen = <ExtendToHomeScreen state={backendState!} onDone={handleStateUpdate} />
      break
    case 'PenCalibration':
      currentScreen = backendState?.pusherPen ? (
        <PenInsertScreen
          homed={backendState.homed}
          multiPassJob={multiPassJob}
          onDone={handleStateUpdate}
        />
      ) : (
        <PenCalibrationScreen
          savedPenDistance={backendState?.savedPenDistance}
          multiPassJob={multiPassJob}
          onDone={handleStateUpdate}
        />
      )
      break
    case 'InputSelect':
      currentScreen = (
        <DrawingSelectScreen
          paper={paper}
          resumableJob={resumableMultiPassJob}
          onResumeJob={handleResumeMultiPassJob}
          onDismissResumableJob={handleDismissResumableJob}
          onOpenPaper={() => setUiPhase('PaperValidate')}
          onNewFile={handleNewDrawingFile}
          onOpen={handleOpenEntry}
        />
      )
      break
    case 'PaperValidate':
      currentScreen = (
        <PaperValidateScreen
          state={backendState!}
          paper={paper}
          onPaperChange={handlePaperChange}
          onPrintRegistrationMarks={handlePrintRegistrationMarks}
          onDone={() => setUiPhase('InputSelect')}
        />
      )
      break
    case 'LibraryEntry':
      currentScreen = (
        <LibraryEntryScreen
          meta={openEntry!}
          canSkipRender={hasMatchingCachedCommands(openEntry!, backendState?.safeWidth, backendState?.commandsInRam, canvasKey)}
          onDraw={(meta) => loadEntry(meta, true)}
          onEdit={(meta) => loadEntry(meta, false)}
          onChanged={handleEntryChanged}
          onBack={() => setUiPhase('InputSelect')}
        />
      )
      break
    case 'SvgSelect':
      currentScreen = (
        <SvgUploadScreen
          state={renderBackendState!}
          canvasHeight={paperLayout?.canvasHeight}
          paper={paper}
          paperLayout={paperLayout}
          onPaperChange={handlePaperChange}
          initialState={svgState ?? undefined}
          onPreview={handleSvgPreview}
          onBack={handleBackToInputSelect}
        />
      )
      break
    case 'RasterSelect':
      currentScreen = (
        <RasterUploadScreen
          state={renderBackendState!}
          canvasHeight={paperLayout?.canvasHeight}
          paper={paper}
          paperLayout={paperLayout}
          onPaperChange={handlePaperChange}
          initialState={rasterState ?? undefined}
          onPreview={handleRasterPreview}
          onBack={handleBackToInputSelect}
        />
      )
      break
    case 'ChooseRenderer':
      currentScreen = (
        <ChooseRendererScreen
          renderers={getRenderersByInputType(inputType!)}
          onChoose={handleRendererChosen}
          onBack={handleBackFromChooseRenderer}
        />
      )
      break
    case 'DrawingPreview':
      currentScreen = (
        <DrawingPreviewScreen
          key={selectedRenderer!.id}
          state={renderBackendState!}
          svgState={svgState ?? undefined}
          imageState={rasterState ?? undefined}
          renderer={selectedRenderer!}
          availableRenderers={inputType ? getRenderersByInputType(inputType) : undefined}
          onChangeRenderer={handleRendererChosen}
          onAccept={handleCommandsAccepted}
          editingName={editingEntry?.name ?? null}
          libraryEntry={editingEntry ?? quickDrawEntry}
          autoAccept={quickDraw}
          paperLayout={paperLayout}
          onBack={quickDraw || editingEntry ? () => setUiPhase('LibraryEntry') : handleBackFromDrawingPreview}
        />
      )
      break
    case 'UploadProgress': {
      const activePass = currentPassLayer(multiPassJob)
      const passLabel =
        multiPassJob && multiPassJob.layers.length > 1 && activePass
          ? `Pass ${activePass.passIndex + 1} of ${multiPassJob.layers.length} (${passDisplayName(activePass)})`
          : null
      currentScreen = (
        <UploadProgressScreen
          key={multiPassJob ? `pass-${multiPassJob.activePassIndex}-${renderedCommands?.length ?? 0}` : 'single'}
          commands={renderedCommands!}
          passLabel={passLabel}
          onDone={handleUploadDone}
          onBack={handleBackFromUpload}
        />
      )
      break
    }
    case 'BeginDrawing':
      currentScreen = (
        <BeginDrawingScreen
          state={backendState!}
          commands={renderedLines}
          librarySaving={librarySaving}
          paperLayout={paperLayout}
          penWidthMm={activePenWidthMm}
          penSpec={activePenSpec}
          isRegistrationMarks={isRegistrationMarks}
          jobName={loadedJobName ?? editingEntry?.name ?? rasterState?.file.name ?? svgState?.sourceFile?.name ?? null}
          previewDataUrl={activePreviewDataUrl}
          rendererId={selectedRenderer?.id ?? null}
          inputType={inputType}
          multiPassJob={multiPassJob}
          onBegin={(drawingId, speed) => {
            // Browser Back must not leave the drawing screen while Mural draws.
            stateVersion.current++
            const next = { id: drawingId, commands: renderedLines, speed }
            if (drawingId !== null && renderedLines) void saveDrawing(drawingId, renderedLines, speed)
            if (multiPassJob) persistMultiPass(multiPassJob, drawingId)
            followedDrawingRef.current = next
            setFollowedDrawing(next)
            setBackendState((prev) =>
              prev ? { ...prev, drawing: true, drawingId: drawingId ?? undefined } : prev,
            )
            setDrawingScreenKey((k) => k + 1)
            setUiPhase('DrawingBegan')
          }}
          onReset={handleStateUpdate}
        />
      )
      break
    case 'DrawingBegan':
      currentScreen = (
        <DrawingBeganScreen
          key={drawingScreenKey}
          drawingId={followedDrawing?.id ?? null}
          state={backendState}
          commands={followedDrawing?.commands ?? null}
          speed={followedDrawing?.speed ?? 650}
          paperLayout={paperLayout}
          wallColor={virtualWallColor}
          multiPassJob={multiPassJob}
          onAdvancePass={handleAdvancePass}
          onContinue={handleDrawingDone}
        />
      )
      break
    default:
      currentScreen = (
        <div className="text-center text-caution text-sm">Unrecognized phase: {uiPhase}</div>
      )
  }

  const connectionLost = connection === 'offline'

  // Nothing under the overlay can take a click or the keyboard focus.
  useEffect(() => {
    if (content.current) content.current.inert = connectionLost
  }, [connectionLost])

  const utilityActions = (
    <>
      {backendState && (
        <>
          <button
            type="button"
            onClick={handleHomeButton}
            className={TOOL_BUTTON}
            disabled={
              backendState.drawing ||
              backendState.tracing ||
              !(backendState.topDistance && backendState.topDistance > 0) ||
              backendState.phase === 'RetractBelts' ||
              backendState.phase === 'ExtendToHome'
            }
            title="Home Mural"
          >
            Home
          </button>
          {backendState.pusherPen && (
            <button
              type="button"
              onClick={() => setPenOpen(true)}
              className={TOOL_BUTTON}
              disabled={backendState.drawing || backendState.tracing}
              title="Pen controls and load wizard"
            >
              Pen
            </button>
          )}
        </>
      )}
      <button
        type="button"
        aria-expanded={debugOpen}
        onClick={() => setDebugOpen((o) => !o)}
        className={`min-h-9 rounded-control px-2.5 sm:px-3 py-1.5 text-xs sm:text-sm font-medium border transition-colors ${
          debugOpen && !debugOnline
            ? 'bg-caution border-caution text-marker-ink'
            : debugOpen
              ? 'bg-marker border-marker text-marker-ink'
              : 'bg-plaster border-line text-ink hover:border-marker'
        }`}
      >
        Debug
      </button>
    </>
  )

  return (
    <div className={`min-h-dvh bg-wall ${debugOpen ? 'pb-[45vh]' : ''}`}>
      <div ref={content}>
        {step ? (
          <StepFrame
            step={step}
            distance={distance}
            surfaceSummary={surfaceSummary}
            wide={wideScreen}
            statusBadge={!connectionLost ? <ConnectionBadge status={connection} /> : undefined}
            utilityActions={utilityActions}
            onGoBack={uiPhase === 'UploadProgress' || uiPhase === 'DrawingBegan' ? undefined : handleGoBack}
          >
            {currentScreen}
          </StepFrame>
        ) : (
          <div className="min-h-dvh flex items-center justify-center p-4">{currentScreen}</div>
        )}
        <a
          href="https://github.com/nikivanov/mural"
          target="_blank"
          rel="noopener noreferrer"
          className="block pb-6 text-center text-sm text-muted hover:text-ink transition-colors"
        >
          Mural
        </a>
        <DebugPanel open={debugOpen} onClose={() => setDebugOpen(false)} onOnlineChange={setDebugOnline} />
        {isMockMode() && uiPhase !== 'DrawingBegan' && (
          <VirtualBotPanel paperLayout={virtualPaperLayout} wallColor={virtualWallColor} />
        )}
      </div>
      {backendState?.homingReturn && <HomingModal state={backendState} onState={handleModalState} />}
      {penOpen && backendState && (
        <Sheet title="Pen" onClose={() => setPenOpen(false)}>
          <PenInsertScreen
            homed={backendState.homed}
            modal
            onDone={(s) => {
              setPenOpen(false)
              handleModalState(s)
            }}
          />
        </Sheet>
      )}
      {connectionLost && <ConnectionLostOverlay onEnterLocalMode={activateLocalMode} />}
    </div>
  )
}
