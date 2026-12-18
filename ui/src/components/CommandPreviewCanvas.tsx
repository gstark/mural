import { useEffect, useMemo, useRef, useState } from 'react'
import { loadSavedPaperUnit, type PaperLayout } from '../paper'
import type { PenSpec } from '../penWidth'
import { DEFAULT_INK_COLOR, formatPenSpec } from '../penWidth'
import { formatPenLabel } from '../penKit'
import type { RenderLayer, RenderLayerRole } from '../types'
import { drawBadgeLabel, DrawPillBadge, paperBadgeLabel, PaperPillBadge } from './PaperSizeBadges'
import { SegmentedControl } from './SegmentedControl'
import { Spinner } from './Spinner'

const ROLE_LABELS: Record<RenderLayerRole, string> = {
  wash: 'Wash',
  color: 'Color',
  shadow: 'Shadow',
  detail: 'Detail',
  accent: 'Accent',
  mono: 'Mono',
}

export type PreviewMode = 'wall' | 'actual' | 'soak'

interface ViewportMm {
  left: number
  top: number
  width: number
  height: number
}

interface PreviewResponsePayload {
  requestId: number
  width: number
  height: number
  rgba: ArrayBuffer
  maxDose: number
  soakFraction: number
}

interface PendingJob {
  kind: 'overview' | 'thumbnail' | 'modal'
  commands: string[]
  layers?: RenderLayer[] | null
  hiddenLayerIds?: ReadonlySet<string>
  cacheKey: string
  widthMm: number
  heightMm: number
  penSpec: PenSpec
  outWidth: number
  outHeight: number
  background: string | null
  mode: PreviewMode
  viewingDistanceM: number
  viewport?: ViewportMm
}

interface Props {
  commands: string[] | null
  /** Optional ordered multi-pen layers (when set, composites visible passes in RGB). */
  layers?: RenderLayer[] | null
  widthMm: number
  heightMm: number
  penSpec: PenSpec
  wallColor: string | null
  /** Optional source image data URL for instant before/after comparison. */
  sourceUrl?: string | null
  /** External busy flag (e.g. worker is rendering new commands). */
  rendering: boolean
  /** Context overlay toggle from parent. */
  contextActive: boolean
  /** Optional handler to toggle wall-context view directly from the preview toolbar. */
  onToggleContext?: () => void
  /** Active paper layout when in Paper mode (renders accurate paper sheet + draw area frame). */
  paperLayout?: PaperLayout | null
  /** Context layout info when contextActive is true. */
  contextSlot?: (previewUrl: string | null, previewBusy: boolean, onEnlarge: () => void) => React.ReactNode
  /** Emits the latest wall-view PNG data URL alongside the commands array it belongs to. */
  onPreviewDataUrl?: (url: string | null, forCommands: string[] | null) => void
  /** Reports whether the physical preview rasterizer is currently busy. */
  onPreviewBusyChange?: (busy: boolean) => void
  /** Reports a preview rasterization error (or null when cleared by a successful render). */
  onPreviewError?: (error: string | null, forCommands: string[] | null) => void
  /** Optional callback to download a single pass's Mural command file. */
  onDownloadLayer?: (layer: RenderLayer) => void
}

export function defaultViewingDistanceM(widthMm: number, heightMm: number): number {
  const diagM = Math.hypot(widthMm, heightMm) / 1000
  return Math.max(0.5, Math.min(4.0, Math.round(diagM * 1.2 * 10) / 10))
}

/**
 * Physically accurate command-based preview canvas.
 * Renders directly from the exact emitted Mural command stream using the shared PenPhysics
 * rasterizer inside a persistent Web Worker with single-in-flight request coalescing.
 */
export function CommandPreviewCanvas({
  commands,
  layers = null,
  widthMm,
  heightMm,
  penSpec,
  wallColor,
  sourceUrl,
  rendering,
  contextActive,
  onToggleContext,
  paperLayout = null,
  contextSlot,
  onPreviewDataUrl,
  onPreviewBusyChange,
  onPreviewError,
  onDownloadLayer,
}: Props) {
  const [mode, setMode] = useState<PreviewMode>('wall')
  const [showOriginal, setShowOriginal] = useState(false)
  const [hiddenLayerIds, setHiddenLayerIds] = useState<Set<string>>(() => new Set())
  const [viewingDistanceM, setViewingDistanceM] = useState(() => defaultViewingDistanceM(widthMm, heightMm))
  const [draftViewingDistanceM, setDraftViewingDistanceM] = useState<number | null>(null)
  const draftViewingRef = useRef<number | null>(null)
  const viewingDraggingRef = useRef(false)
  const viewingCleanupRef = useRef<(() => void) | null>(null)
  const [enlarged, setEnlarged] = useState(false)
  const [zoom, setZoom] = useState<number>(1)
  const [panCenter, setPanCenter] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.5 })
  const [previewBusy, setPreviewBusy] = useState(false)
  const [modalBusy, setModalBusy] = useState(false)
  const [stats, setStats] = useState<{ maxDose: number; soakFraction: number } | null>(null)
  const [overviewUrl, setOverviewUrl] = useState<string | null>(null)

  const overviewCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const modalCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const workerRef = useRef<Worker | null>(null)
  const requestIdRef = useRef(0)
  const inFlightRef = useRef<{ requestId: number; job: PendingJob } | null>(null)
  const pendingJobsRef = useRef<Map<'overview' | 'thumbnail' | 'modal', PendingJob>>(new Map())
  const sentCacheKeyRef = useRef<string | null>(null)
  const commandsKeyCounterRef = useRef(0)
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)
  const onPreviewDataUrlRef = useRef(onPreviewDataUrl)
  onPreviewDataUrlRef.current = onPreviewDataUrl
  const onPreviewErrorRef = useRef(onPreviewError)
  onPreviewErrorRef.current = onPreviewError

  const hasLayers = Boolean(layers && layers.length > 0)

  useEffect(() => {
    setHiddenLayerIds(new Set())
  }, [layers])

  const hiddenLayersKey = useMemo(
    () => (hiddenLayerIds.size === 0 ? '' : [...hiddenLayerIds].sort().join(',')),
    [hiddenLayerIds],
  )

  const cacheKey = useMemo(() => {
    if (layers && layers.length > 0) {
      commandsKeyCounterRef.current += 1
      return `layers-${commandsKeyCounterRef.current}-${layers.length}`
    }
    if (!commands) return ''
    commandsKeyCounterRef.current += 1
    return `cmd-${commandsKeyCounterRef.current}-${commands.length}`
  }, [commands, layers])

  useEffect(() => {
    setViewingDistanceM(defaultViewingDistanceM(widthMm, heightMm))
    setDraftViewingDistanceM(null)
    draftViewingRef.current = null
  }, [widthMm, heightMm])

  useEffect(() => {
    return () => {
      viewingCleanupRef.current?.()
    }
  }, [])

  function commitViewingDistance() {
    viewingDraggingRef.current = false
    viewingCleanupRef.current?.()
    viewingCleanupRef.current = null
    const pending = draftViewingRef.current
    draftViewingRef.current = null
    setDraftViewingDistanceM(null)
    if (pending !== null) setViewingDistanceM(pending)
  }

  useEffect(() => {
    onPreviewBusyChange?.(previewBusy)
  }, [previewBusy, onPreviewBusyChange])

  // Single-in-flight coalesced dispatcher: guarantees slider drags and 60 Hz pan events
  // never pile up obsolete renders in the worker queue.
  const pumpQueueRef = useRef<() => void>(() => {})
  const latestCommandsRef = useRef<string[] | null>(commands)
  latestCommandsRef.current = commands
  const workerFatalErrorRef = useRef<string | null>(null)

  useEffect(() => {
    let worker: Worker | null = null

    const clearBusyIfDone = () => {
      if (!pendingJobsRef.current.has('overview') && !pendingJobsRef.current.has('thumbnail')) {
        setPreviewBusy(false)
      }
      if (!pendingJobsRef.current.has('modal')) {
        setModalBusy(false)
      }
    }

    const pump = () => {
      if (workerFatalErrorRef.current !== null || worker === null || workerRef.current !== worker) {
        if (pendingJobsRef.current.size > 0) {
          const affected =
            pendingJobsRef.current.get('overview')?.commands ??
            pendingJobsRef.current.get('thumbnail')?.commands ??
            latestCommandsRef.current
          pendingJobsRef.current.clear()
          onPreviewErrorRef.current?.(workerFatalErrorRef.current ?? 'Preview worker unavailable', affected)
        }
        setPreviewBusy(false)
        setModalBusy(false)
        return
      }
      if (inFlightRef.current !== null) return
      // Prioritize interactive modal zoom, then overview, then background wall thumbnail.
      const nextKind: 'modal' | 'overview' | 'thumbnail' | null =
        pendingJobsRef.current.has('modal')
          ? 'modal'
          : pendingJobsRef.current.has('overview')
            ? 'overview'
            : pendingJobsRef.current.has('thumbnail')
              ? 'thumbnail'
              : null
      if (!nextKind) return
      const job = pendingJobsRef.current.get(nextKind)!
      pendingJobsRef.current.delete(nextKind)

      const reqId = ++requestIdRef.current
      inFlightRef.current = { requestId: reqId, job }
      const needCommands = sentCacheKeyRef.current !== job.cacheKey
      sentCacheKeyRef.current = job.cacheKey

      try {
        const useLayers = Boolean(job.layers && job.layers.length > 0)
        worker.postMessage({
          type: 'renderCommandPreview',
          requestId: reqId,
          ...(useLayers
            ? {
                layers: job.layers!.map((l) => ({
                  id: l.id,
                  ...(needCommands ? { commands: l.commands } : {}),
                  penWidthMm: l.pen.tipWidthMm,
                  penSpec: l.pen,
                  visible: !job.hiddenLayerIds?.has(l.id),
                })),
              }
            : needCommands
              ? { commands: job.commands }
              : {}),
          cacheKey: job.cacheKey,
          widthMm: job.widthMm,
          heightMm: job.heightMm,
          penWidthMm: job.penSpec.tipWidthMm,
          penSpec: job.penSpec,
          outWidth: job.outWidth,
          outHeight: job.outHeight,
          background: job.background,
          mode: job.mode,
          viewingDistanceM: job.viewingDistanceM,
          viewport: job.viewport,
        })
      } catch (err) {
        inFlightRef.current = null
        sentCacheKeyRef.current = null
        onPreviewErrorRef.current?.(
          err instanceof Error ? err.message : 'Preview dispatch failed',
          job.commands,
        )
        clearBusyIfDone()
        pump()
      }
    }
    pumpQueueRef.current = pump

    try {
      worker = new Worker(`./worker/worker.js?v=${Date.now()}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Preview worker failed to start'
      workerFatalErrorRef.current = msg
      onPreviewErrorRef.current?.(msg, latestCommandsRef.current)
      setPreviewBusy(false)
      setModalBusy(false)
      return
    }
    workerFatalErrorRef.current = null
    workerRef.current = worker
    sentCacheKeyRef.current = null
    inFlightRef.current = null
    pendingJobsRef.current.clear()

    worker.onmessage = (e: MessageEvent<{ type: string; payload: unknown }>) => {
      const current = inFlightRef.current
      if (e.data.type === 'commandPreview') {
        const p = e.data.payload as PreviewResponsePayload
        if (!current || p.requestId !== current.requestId) return
        const { job } = current
        inFlightRef.current = null

        if (job.kind === 'modal') {
          const canvas = modalCanvasRef.current
          if (canvas) {
            canvas.width = p.width
            canvas.height = p.height
            const ctx = canvas.getContext('2d')
            if (ctx) {
              ctx.putImageData(new ImageData(new Uint8ClampedArray(p.rgba), p.width, p.height), 0, 0)
            }
          }
        } else {
          const canvas = overviewCanvasRef.current ?? document.createElement('canvas')
          canvas.width = p.width
          canvas.height = p.height
          const ctx = canvas.getContext('2d')
          if (ctx) {
            ctx.putImageData(new ImageData(new Uint8ClampedArray(p.rgba), p.width, p.height), 0, 0)
            const url = canvas.toDataURL('image/png')
            if (job.kind === 'overview') {
              setOverviewUrl(url)
              setStats({ maxDose: p.maxDose, soakFraction: p.soakFraction })
              onPreviewErrorRef.current?.(null, job.commands)
              if (job.mode === 'wall' && (!job.hiddenLayerIds || job.hiddenLayerIds.size === 0)) {
                onPreviewDataUrlRef.current?.(url, job.commands)
              }
            } else if (job.kind === 'thumbnail') {
              onPreviewErrorRef.current?.(null, job.commands)
              onPreviewDataUrlRef.current?.(url, job.commands)
            }
          } else {
            onPreviewErrorRef.current?.('Unable to initialize preview canvas', job.commands)
          }
        }
        clearBusyIfDone()
        pump()
      } else if (e.data.type === 'previewError') {
        const p = e.data.payload as { requestId: number; error?: string }
        if (!current || p.requestId !== current.requestId) return
        const failedCommands = current.job.commands
        inFlightRef.current = null
        sentCacheKeyRef.current = null
        onPreviewErrorRef.current?.(p.error ?? 'Preview render failed', failedCommands)
        clearBusyIfDone()
        pump()
      }
    }

    worker.onerror = (err) => {
      const msg = err.message || 'Preview worker error'
      const affectedCommands =
        pendingJobsRef.current.get('overview')?.commands ??
        pendingJobsRef.current.get('thumbnail')?.commands ??
        latestCommandsRef.current ??
        inFlightRef.current?.job.commands ??
        null
      workerFatalErrorRef.current = msg
      inFlightRef.current = null
      pendingJobsRef.current.clear()
      sentCacheKeyRef.current = null
      worker.terminate()
      if (workerRef.current === worker) workerRef.current = null
      onPreviewErrorRef.current?.(msg, affectedCommands)
      setPreviewBusy(false)
      setModalBusy(false)
    }

    return () => {
      worker.terminate()
      workerRef.current = null
      inFlightRef.current = null
      pendingJobsRef.current.clear()
      sentCacheKeyRef.current = null
    }
  }, [])

  const overviewSize = useMemo(() => {
    const isWide = typeof window !== 'undefined' && window.innerWidth >= 1024
    const maxDim = isWide ? 1440 : 960
    const aspect = widthMm / Math.max(1, heightMm)
    if (aspect >= 1) {
      return { w: maxDim, h: Math.max(1, Math.round(maxDim / aspect)) }
    }
    return { w: Math.max(1, Math.round(maxDim * aspect)), h: maxDim }
  }, [widthMm, heightMm])

  const penSpecKey = `${penSpec.style}|${penSpec.tipWidthMm}|${penSpec.minorWidthMm ?? ''}|${penSpec.nibAngleDeg ?? ''}|${penSpec.surface}|${penSpec.color ?? ''}|${penSpec.inkType ?? ''}`

  // Schedule overview render (plus wall-view library thumbnail if currently inspecting Actual/Soak or filtered layers).
  // Deliberately keeps the previous overviewUrl visible at 40% opacity while re-rendering (no blank flash).
  useEffect(() => {
    if ((!commands || commands.length === 0) && !hasLayers) {
      pendingJobsRef.current.delete('overview')
      pendingJobsRef.current.delete('thumbnail')
      setPreviewBusy(false)
      return
    }

    const jobCommands = commands ?? layers?.[0]?.commands ?? []
    setPreviewBusy(true)
    pendingJobsRef.current.set('overview', {
      kind: 'overview',
      commands: jobCommands,
      layers,
      hiddenLayerIds,
      cacheKey,
      widthMm,
      heightMm,
      penSpec,
      outWidth: overviewSize.w,
      outHeight: overviewSize.h,
      background: wallColor,
      mode,
      viewingDistanceM,
    })

    if (mode !== 'wall' || hiddenLayerIds.size > 0) {
      // Scale thumbnail uniformly so non-square drawings keep their exact aspect ratio.
      const thumbScale = Math.min(1, 480 / Math.max(overviewSize.w, overviewSize.h))
      pendingJobsRef.current.set('thumbnail', {
        kind: 'thumbnail',
        commands: jobCommands,
        layers,
        hiddenLayerIds: new Set(),
        cacheKey,
        widthMm,
        heightMm,
        penSpec,
        outWidth: Math.max(1, Math.round(overviewSize.w * thumbScale)),
        outHeight: Math.max(1, Math.round(overviewSize.h * thumbScale)),
        background: wallColor,
        mode: 'wall',
        viewingDistanceM,
      })
    } else {
      pendingJobsRef.current.delete('thumbnail')
    }

    pumpQueueRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commands, layers, hasLayers, hiddenLayersKey, cacheKey, widthMm, heightMm, penSpecKey, wallColor, mode, viewingDistanceM, overviewSize.w, overviewSize.h])

  const modalViewport = useMemo<ViewportMm | undefined>(() => {
    if (!enlarged || zoom <= 1) return undefined
    const vpW = widthMm / zoom
    const vpH = heightMm / zoom
    const left = Math.max(0, Math.min(widthMm - vpW, panCenter.x * widthMm - vpW * 0.5))
    const top = Math.max(0, Math.min(heightMm - vpH, panCenter.y * heightMm - vpH * 0.5))
    return { left, top, width: vpW, height: vpH }
  }, [enlarged, zoom, panCenter.x, panCenter.y, widthMm, heightMm])

  const effectiveModalMode: PreviewMode = zoom > 1 && mode === 'wall' ? 'actual' : mode

  useEffect(() => {
    if (!enlarged || ((!commands || commands.length === 0) && !hasLayers)) {
      pendingJobsRef.current.delete('modal')
      setModalBusy(false)
      return
    }

    const modalMax = typeof window !== 'undefined' && window.innerWidth >= 1024 ? 1600 : 1100
    const aspect = widthMm / Math.max(1, heightMm)
    const outW = aspect >= 1 ? modalMax : Math.max(1, Math.round(modalMax * aspect))
    const outH = aspect >= 1 ? Math.max(1, Math.round(modalMax / aspect)) : modalMax

    setModalBusy(true)
    pendingJobsRef.current.set('modal', {
      kind: 'modal',
      commands: commands ?? layers?.[0]?.commands ?? [],
      layers,
      hiddenLayerIds,
      cacheKey,
      widthMm,
      heightMm,
      penSpec,
      outWidth: outW,
      outHeight: outH,
      background: wallColor,
      mode: effectiveModalMode,
      viewingDistanceM,
      viewport: modalViewport,
    })
    pumpQueueRef.current()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enlarged, commands, layers, hasLayers, hiddenLayersKey, cacheKey, widthMm, heightMm, penSpecKey, wallColor, effectiveModalMode, viewingDistanceM, modalViewport])

  // Lock body scroll and handle Escape + arrow-key panning while enlarged modal is open.
  useEffect(() => {
    if (!enlarged) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEnlarged(false)
        return
      }
      if (zoom <= 1) return
      const step = 0.15 / zoom
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setPanCenter((p) => ({ ...p, x: Math.max(0.5 / zoom, p.x - step) }))
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setPanCenter((p) => ({ ...p, x: Math.min(1 - 0.5 / zoom, p.x + step) }))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setPanCenter((p) => ({ ...p, y: Math.max(0.5 / zoom, p.y - step) }))
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        setPanCenter((p) => ({ ...p, y: Math.min(1 - 0.5 / zoom, p.y + step) }))
      }
    }

    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [enlarged, zoom])

  const busy = rendering || previewBusy
  const wallStyle = wallColor ? { backgroundColor: wallColor } : undefined

  const handleModalPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (zoom <= 1) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: panCenter.x, origY: panCenter.y }
  }

  const handleModalPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current || zoom <= 1) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    const dx = (e.clientX - dragRef.current.startX) / (rect.width * zoom)
    const dy = (e.clientY - dragRef.current.startY) / (rect.height * zoom)
    setPanCenter({
      x: Math.max(0.5 / zoom, Math.min(1 - 0.5 / zoom, dragRef.current.origX - dx)),
      y: Math.max(0.5 / zoom, Math.min(1 - 0.5 / zoom, dragRef.current.origY - dy)),
    })
  }

  const handleModalPointerUp = () => {
    dragRef.current = null
  }

  const paperUnit = useMemo(loadSavedPaperUnit, [])

  const openEnlarged = () => {
    if (!busy && overviewUrl) {
      setZoom(1)
      setPanCenter({ x: 0.5, y: 0.5 })
      setEnlarged(true)
    }
  }

  return (
    <div className="space-y-2">
      <canvas ref={overviewCanvasRef} className="hidden" />

      {/* Main preview frame */}
      {paperLayout && !contextActive ? (
        <div className="flex flex-col items-center gap-2 rounded-control border border-line bg-well/60 px-3 pt-4 pb-3 [--preview-max-h:min(28dvh,230px)] sm:[--preview-max-h:min(42dvh,380px)] lg:[--preview-max-h:min(70dvh,800px)]">
          <div
            className="relative bg-white border-[1.5px] border-ink/75 shadow-sm max-w-full"
            style={{
              aspectRatio: `${paperLayout.paperWidth} / ${paperLayout.paperHeight}`,
              width: `min(100%, calc(var(--preview-max-h) * ${paperLayout.paperWidth / paperLayout.paperHeight}))`,
            }}
          >
            {(() => {
              const leftPct = ((paperLayout.canvasLeft - paperLayout.paperLeft) / paperLayout.paperWidth) * 100
              const topPct = ((paperLayout.canvasTop - paperLayout.paperTop) / paperLayout.paperHeight) * 100
              const widthPct = (paperLayout.canvasWidth / paperLayout.paperWidth) * 100
              const heightPct = (paperLayout.canvasHeight / paperLayout.paperHeight) * 100
              const drawCenterXPct = leftPct + widthPct / 2
              const badgeAbove = topPct >= 10
              return (
                <>
                  <div
                    className="absolute overflow-hidden"
                    style={{
                      left: `${leftPct}%`,
                      top: `${topPct}%`,
                      width: `${widthPct}%`,
                      height: `${heightPct}%`,
                    }}
                  >
                    {showOriginal && sourceUrl ? (
                      <img
                        src={sourceUrl}
                        alt="Original source image"
                        className="block w-full h-auto select-none pointer-events-none"
                      />
                    ) : (
                      <>
                        {overviewUrl && (
                          <img
                            src={overviewUrl}
                            alt="Physical drawing preview"
                            onClick={openEnlarged}
                            className={`block w-full h-full object-fill transition-opacity duration-150 ${
                              busy ? 'opacity-40 cursor-wait' : 'opacity-100 cursor-zoom-in'
                            }`}
                          />
                        )}
                        {busy && (
                          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <Spinner />
                          </div>
                        )}
                      </>
                    )}
                    <div
                      className="absolute inset-0 border-[1.5px] border-dashed border-marker pointer-events-none"
                      aria-hidden="true"
                    />
                  </div>
                  <div
                    className={`absolute z-10 pointer-events-none -translate-x-1/2 ${
                      badgeAbove ? '-translate-y-[calc(100%+4px)]' : 'translate-y-1.5'
                    }`}
                    style={{ left: `${drawCenterXPct}%`, top: `${topPct}%` }}
                  >
                    <DrawPillBadge label={drawBadgeLabel(paperLayout, paperUnit)} />
                  </div>
                </>
              )
            })()}
          </div>
          <PaperPillBadge label={paperBadgeLabel(paperLayout, paperUnit)} />
        </div>
      ) : (
        <div
          className="relative w-full max-h-[min(28dvh,230px)] sm:max-h-[min(42dvh,380px)] lg:max-h-[min(70dvh,820px)] overflow-hidden rounded-control border border-line bg-plaster"
          style={{ aspectRatio: `${widthMm} / ${heightMm}`, ...wallStyle }}
        >
          {showOriginal && sourceUrl ? (
            <img
              src={sourceUrl}
              alt="Original source image"
              className="absolute inset-0 w-full h-full object-contain"
            />
          ) : contextActive && contextSlot ? (
            contextSlot(overviewUrl, busy, openEnlarged)
          ) : (
            <>
              {overviewUrl && (
                <img
                  src={overviewUrl}
                  alt="Physical drawing preview"
                  onClick={openEnlarged}
                  className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-150 ${
                    busy ? 'opacity-40 cursor-wait' : 'opacity-100 cursor-zoom-in'
                  }`}
                />
              )}
              {busy && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                  <Spinner />
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Preview mode bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <SegmentedControl
          ariaLabel="Preview view mode"
          value={showOriginal ? ('' as PreviewMode) : mode}
          options={[
            { value: 'wall', label: 'Wall view' },
            { value: 'actual', label: 'Actual strokes' },
            { value: 'soak', label: 'Soak map' },
          ]}
          onChange={(next) => {
            setShowOriginal(false)
            setMode(next)
          }}
        />

        <div className="flex flex-wrap items-center gap-2">
          {onToggleContext && (
            <button
              type="button"
              aria-pressed={contextActive}
              onClick={onToggleContext}
              className={`min-h-9 px-2.5 py-1.5 rounded-control border text-xs font-medium transition-colors ${
                contextActive
                  ? 'bg-marker border-marker text-marker-ink'
                  : 'bg-well border-line text-ink hover:border-marker'
              }`}
            >
              Wall placement
            </button>
          )}
          {sourceUrl && (
            <button
              type="button"
              aria-pressed={showOriginal}
              onClick={() => setShowOriginal((v) => !v)}
              className={`min-h-9 px-2.5 py-1.5 rounded-control border text-xs font-medium transition-colors ${
                showOriginal
                  ? 'bg-marker border-marker text-marker-ink'
                  : 'bg-well border-line text-ink hover:border-marker'
              }`}
            >
              {showOriginal ? 'Showing original' : 'Compare original'}
            </button>
          )}
          <button
            type="button"
            disabled={!overviewUrl || busy}
            onClick={() => {
              setZoom(4)
              setPanCenter({ x: 0.5, y: 0.5 })
              setEnlarged(true)
            }}
            className="min-h-9 px-2.5 py-1.5 rounded-control border border-line bg-well text-ink font-medium hover:border-marker disabled:opacity-40"
          >
            Inspect 4×
          </button>
        </div>
      </div>

      {!showOriginal && mode === 'wall' && (
        <div className="flex items-center gap-3 text-xs text-muted">
          <label htmlFor="viewingDistance" className="whitespace-nowrap">
            Viewing distance:{' '}
            <span className="text-ink font-medium tabular-nums">
              {(draftViewingDistanceM ?? viewingDistanceM).toFixed(1)} m
            </span>
          </label>
          <input
            id="viewingDistance"
            type="range"
            min={0.3}
            max={4.0}
            step={0.1}
            value={draftViewingDistanceM ?? viewingDistanceM}
            onPointerDown={() => {
              viewingDraggingRef.current = true
              viewingCleanupRef.current?.()
              const onRelease = () => commitViewingDistance()
              window.addEventListener('pointerup', onRelease, { once: true })
              window.addEventListener('pointercancel', onRelease, { once: true })
              viewingCleanupRef.current = () => {
                window.removeEventListener('pointerup', onRelease)
                window.removeEventListener('pointercancel', onRelease)
              }
            }}
            onKeyDown={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
                viewingDraggingRef.current = true
              }
            }}
            onKeyUp={(e) => {
              if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
                commitViewingDistance()
              }
            }}
            onBlur={() => {
              if (viewingDraggingRef.current || draftViewingRef.current !== null) commitViewingDistance()
            }}
            onChange={(e) => {
              const next = parseFloat(e.target.value)
              if (viewingDraggingRef.current) {
                draftViewingRef.current = next
                setDraftViewingDistanceM(next)
                return
              }
              setViewingDistanceM(next)
            }}
            className="flex-1 accent-marker cursor-pointer"
          />
        </div>
      )}

      {stats && stats.soakFraction > 0.06 && (
        <p className="text-xs text-warn">
          Ink overlap warning: {(stats.soakFraction * 100).toFixed(0)}% of inked area exceeds {hasLayers ? 'multi-pass' : formatPenSpec(penSpec)} single-spot soak limit (peak {stats.maxDose.toFixed(1)}× passes). Switch to Soak map to inspect.
        </p>
      )}

      {/* Multi-pen pass breakdown & per-layer preview inspector */}
      {hasLayers && layers && (
        <div className="rounded-control border border-line bg-well/60 p-2.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">
              Planned pen passes ({layers.length})
            </span>
            {hiddenLayerIds.size > 0 && (
              <button
                type="button"
                onClick={() => setHiddenLayerIds(new Set())}
                className="text-[11px] font-medium text-marker hover:underline"
              >
                Show all passes
              </button>
            )}
          </div>
          <div className="space-y-1">
            {layers.map((layer) => {
              const visible = !hiddenLayerIds.has(layer.id)
              const isSolo = visible && hiddenLayerIds.size === layers.length - 1 && layers.length > 1
              return (
                <div
                  key={layer.id}
                  className={`flex items-center gap-2 rounded-[6px] border px-2 py-1.5 transition-colors ${
                    visible ? 'border-line bg-plaster/80' : 'border-line/50 bg-well/40 opacity-55'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={visible}
                    aria-label={`Toggle pass ${layer.passIndex + 1}`}
                    onChange={() => {
                      setHiddenLayerIds((prev) => {
                        const next = new Set(prev)
                        if (next.has(layer.id)) next.delete(layer.id)
                        else next.add(layer.id)
                        return next
                      })
                    }}
                    className="w-3.5 h-3.5 rounded accent-marker shrink-0 cursor-pointer"
                  />
                  <span className="text-[10px] font-semibold tabular-nums text-muted w-4 text-center shrink-0">
                    #{layer.passIndex + 1}
                  </span>
                  <span
                    className="w-3.5 h-3.5 rounded-full border border-ink/25 shrink-0"
                    style={{ backgroundColor: layer.pen.color ?? DEFAULT_INK_COLOR }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-medium text-ink truncate">
                        {formatPenLabel(layer.pen)}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-well border border-line/80 text-muted shrink-0">
                        {ROLE_LABELS[layer.role]}
                      </span>
                    </div>
                    <p className="text-[11px] text-muted tabular-nums">
                      {formatPenSpec(layer.pen)} · {layer.strokeCount} strokes · {(layer.drawDistance / 1000).toFixed(1)}m · {Math.max(1, Math.round(layer.commandBytes / 1024))} KB
                    </p>
                  </div>
                  {layers.length > 1 && (
                    <button
                      type="button"
                      aria-pressed={isSolo}
                      onClick={() => {
                        if (isSolo) {
                          setHiddenLayerIds(new Set())
                        } else {
                          setHiddenLayerIds(new Set(layers.filter((l) => l.id !== layer.id).map((l) => l.id)))
                        }
                      }}
                      className={`px-1.5 py-0.5 rounded text-[11px] font-medium border transition-colors shrink-0 ${
                        isSolo
                          ? 'bg-marker border-marker text-marker-ink'
                          : 'bg-well border-line text-muted hover:text-ink hover:border-marker'
                      }`}
                    >
                      Solo
                    </button>
                  )}
                  {onDownloadLayer && (
                    <button
                      type="button"
                      title={`Download Pass ${layer.passIndex + 1} commands (.txt)`}
                      onClick={() => onDownloadLayer(layer)}
                      className="px-1.5 py-0.5 rounded text-[11px] border border-line bg-well text-muted hover:text-ink hover:border-marker shrink-0"
                    >
                      .txt
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <p className="text-[11px] text-muted">
            Ordered lightest / broadest → darkest / finest so light tips stay clean and fine detail lands on top.
          </p>
        </div>
      )}

      {/* Full-screen interactive zoomable 1:1 inspection modal */}
      {enlarged && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Drawing preview close-up"
          className="fixed inset-0 z-50 bg-ink/70 flex flex-col items-center justify-center p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] gap-2"
          onClick={() => setEnlarged(false)}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-2 w-full max-w-[96vw] rounded-panel bg-plaster border border-line px-3 py-2 text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-1.5">
              <span className="text-muted font-medium">Zoom:</span>
              {[1, 2, 4, 8].map((z) => (
                <button
                  key={z}
                  type="button"
                  aria-pressed={zoom === z}
                  onClick={() => {
                    setZoom(z)
                    if (z === 1) setPanCenter({ x: 0.5, y: 0.5 })
                  }}
                  className={`px-2 py-1 rounded-control border font-medium ${
                    zoom === z ? 'bg-marker border-marker text-marker-ink' : 'bg-well border-line text-ink'
                  }`}
                >
                  {z}×
                </button>
              ))}
              {modalViewport && (
                <span className="ml-2 text-muted tabular-nums">
                  Window: {Math.round(modalViewport.width)} × {Math.round(modalViewport.height)} mm (drag or arrow keys to pan)
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {(['wall', 'actual', 'soak'] as const).map((m) => {
                const active = effectiveModalMode === m
                const disabled = zoom > 1 && m === 'wall'
                return (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={active}
                    disabled={disabled}
                    onClick={() => setMode(m)}
                    className={`px-2 py-1 rounded-control border font-medium capitalize ${
                      active
                        ? 'bg-marker border-marker text-marker-ink'
                        : 'bg-well border-line text-ink'
                    } disabled:opacity-40`}
                  >
                    {m}
                  </button>
                )
              })}
              <button
                type="button"
                onClick={() => setEnlarged(false)}
                className="ml-2 px-2.5 py-1 rounded-control border border-line bg-well text-ink font-medium hover:border-marker"
              >
                Close
              </button>
            </div>
          </div>

          <div
            className="relative flex-1 w-full max-w-[96vw] flex items-center justify-center overflow-hidden rounded-panel bg-plaster border border-line"
            onClick={(e) => e.stopPropagation()}
          >
            <canvas
              ref={modalCanvasRef}
              onPointerDown={handleModalPointerDown}
              onPointerMove={handleModalPointerMove}
              onPointerUp={handleModalPointerUp}
              onPointerCancel={handleModalPointerUp}
              className={`max-w-full max-h-full object-contain touch-none ${zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-out'}`}
              onClick={() => {
                if (zoom === 1) setEnlarged(false)
              }}
            />
            {modalBusy && (
              <div className="absolute inset-0 flex items-center justify-center bg-plaster/30 pointer-events-none">
                <Spinner />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
