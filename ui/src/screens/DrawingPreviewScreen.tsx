import { useState, useEffect, useMemo, useRef } from 'react'
import type { LibrarySaveRequest } from '../library'
import type { BackendState, RenderProgress, RenderResult } from '../types'
import type { SvgState } from '../svgControl'
import type { RasterImageState } from '../rasterControl'
import { jsonToPreviewDataUrl, getRenderedHeight } from '../svgControl'
import { getRasterRenderedHeight } from '../rasterControl'
import { nextPaint, type RendererDefinition, type RendererParamLeaf, type RendererParamValue } from '../renderers/index'
import { useWorkerRenderer } from '../hooks/useWorkerRenderer'
import { formatDuration, savedDrawSpeed, useDrawingWork } from '../hooks/useDrawingTime'
import { drawingSeconds } from '../simulation/timeline'
import { Card } from '../components/Card'
import { Slider } from '../components/Slider'
import { Button } from '../components/Button'
import { DrawingSimulation } from '../components/DrawingSimulation'
import { ZigZagOptimize } from '../components/ZigZagOptimize'
import { RenderProgressView } from '../components/RenderProgressView'
import { useWallColor } from '../hooks/useWallColor'

// The preview is drawn on the page itself, after the worker is done. The worker does not count this step.
const PREVIEW_STEP: RenderProgress = { label: 'Drawing the preview', step: 0, steps: 0, fraction: null }


const hatchStyle: React.CSSProperties = {
  backgroundColor: '#111',
  backgroundImage: [
    'repeating-linear-gradient(45deg, rgba(255,255,255,0.05) 0, rgba(255,255,255,0.05) 1px, transparent 0, transparent 50%)',
    'repeating-linear-gradient(-45deg, rgba(255,255,255,0.05) 0, rgba(255,255,255,0.05) 1px, transparent 0, transparent 50%)',
  ].join(', '),
  backgroundSize: '8px 8px',
}

const fmtMm = (v: number) => `${Math.round(v)} mm`

const dimLineClass = 'absolute border-dashed border-line pointer-events-none z-10'

function DimLabel({ left, top, centerY = true, children }: {
  left: string
  top: string
  centerY?: boolean
  children: React.ReactNode
}) {
  return (
    <span
      className={`absolute -translate-x-1/2 ${centerY ? '-translate-y-1/2' : ''} text-[10px] leading-none px-1 py-0.5 rounded bg-plaster/80 text-ink whitespace-nowrap tabular-nums pointer-events-none z-20`}
      style={{ left, top }}
    >
      {children}
    </span>
  )
}

interface Props {
  state: BackendState
  svgState?: SvgState
  imageState?: RasterImageState
  renderer: RendererDefinition
  onAccept: (commands: string, library: LibrarySaveRequest) => void
  /** Name of the library entry being edited, or null for a new drawing */
  editingName: string | null
  /** Renders with the current settings and accepts at once, without the editor */
  autoAccept?: boolean
  onBack: () => void
}

function defaultParams(renderer: RendererDefinition): Record<string, RendererParamValue> {
  const p: Record<string, RendererParamValue> = {}
  for (const param of renderer.params) {
    if (param.type === 'row') {
      for (const item of param.items) p[item.id] = item.default
    } else {
      p[param.id] = param.default
    }
  }
  return p
}

function renderLeaf(
  param: RendererParamLeaf,
  params: Record<string, RendererParamValue>,
  onChange: (id: string, value: RendererParamValue) => void,
) {
  if (param.type === 'slider') {
    const disabled = param.disabledWhen ? params[param.disabledWhen.id] === param.disabledWhen.value : false
    return (
      <Slider
        id={param.id}
        label={param.label}
        min={param.min}
        max={param.max}
        step={param.step}
        value={Number(params[param.id] ?? param.default)}
        onChange={(v) => onChange(param.id, v)}
        disabled={disabled}
      />
    )
  }
  if (param.type === 'checkbox') {
    const disabled = param.disabledWhen ? params[param.disabledWhen.id] === param.disabledWhen.value : false
    return (
      <label className={`flex items-center gap-2 cursor-pointer ${disabled ? 'opacity-40 pointer-events-none' : ''}`}>
        <input
          type="checkbox"
          checked={Boolean(params[param.id] ?? param.default)}
          onChange={(e) => onChange(param.id, e.target.checked)}
          disabled={disabled}
          className="w-4 h-4 rounded accent-marker shrink-0"
        />
        <span className="text-sm text-ink leading-tight">{param.label}</span>
      </label>
    )
  }
  if (param.type === 'select') {
    return (
      <div className="space-y-1">
        <label className="text-sm text-muted">{param.label}</label>
        <select
          value={String(params[param.id] ?? param.default)}
          onChange={(e) => onChange(param.id, e.target.value)}
          className="w-full bg-well border border-line text-ink rounded-control px-4 py-2 focus:outline-none focus:ring-2 focus:ring-marker"
        >
          {param.options.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>
      </div>
    )
  }
  return null
}

export function DrawingPreviewScreen({ state, svgState, imageState, renderer, onAccept, onBack, editingName, autoAccept = false }: Props) {
  const [saveToLibrary, setSaveToLibrary] = useState(!autoAccept)
  const [params, setParams] = useState<Record<string, RendererParamValue>>(() => {
    const defaults = defaultParams(renderer)
    try {
      const saved = localStorage.getItem(`muralParams_${renderer.id}`)
      if (saved) return { ...defaults, ...JSON.parse(saved) }
    } catch {}
    return defaults
  })
  const { render, isRendering, progress, result } = useWorkerRenderer()

  // The preview picture, with the result and the pen width that it shows.
  const [preview, setPreview] = useState<{ url: string; result: RenderResult; penWidthMm: number; wallColor: string | null } | null>(null)
  const previewUrl = preview?.url ?? null
  // Date.now() at the start of the work that the progress view shows.
  const [busySince, setBusySince] = useState(Date.now)
  const [enlarged, setEnlarged] = useState(false)
  const [showContext, setShowContext] = useState(false)
  const [penWidthMm, setPenWidthMm] = useState<number>(() =>
    parseFloat(localStorage.getItem('muralPenWidthMm') ?? '1.5'),
  )
  const [commandsText, setCommandsText] = useState<string | null>(null)
  const [simulating, setSimulating] = useState(false)
  const [optimizing, setOptimizing] = useState(false)

  const previewWidth = svgState?.width ?? imageState?.width ?? state.safeWidth ?? 1000
  const previewHeight = svgState
    ? getRenderedHeight(svgState)
    : imageState ? getRasterRenderedHeight(imageState) : 1000

  // Context-view geometry (only valid when topDistance is known)
  const topDist = (state.topDistance && state.topDistance > 0) ? state.topDistance : null
  // The ink shows on the color of the wall, when the saved wall has one.
  const wallColor = useWallColor(topDist)
  const wallStyle = wallColor ? { backgroundColor: wallColor } : undefined
  const ctxOffsetX = topDist ? topDist * state.safeXFraction : 0
  const ctxOffsetY = topDist ? topDist * state.safeYFraction : 0
  const ctxTotalH = ctxOffsetY + previewHeight
  const ctxDrawingLeftPct  = topDist ? (ctxOffsetX / topDist) * 100 : 0
  const ctxDrawingTopPct   = topDist ? (ctxOffsetY / ctxTotalH) * 100 : 0
  const ctxDrawingWidthPct = topDist ? (previewWidth / topDist) * 100 : 100
  const ctxDrawingHeightPct = topDist ? (previewHeight / ctxTotalH) * 100 : 100
  // Dimension annotation anchors: centre of the left margin, centre of the right margin, drawing mid-height
  const ctxLeftGapXPct  = ctxDrawingLeftPct / 2
  const ctxRightGapXPct = ctxDrawingLeftPct + ctxDrawingWidthPct + ctxDrawingLeftPct / 2
  const ctxMidYPct      = ctxDrawingTopPct + ctxDrawingHeightPct / 2

  const contextActive = showContext && !!topDist && !!previewUrl

  // Trigger initial render
  useEffect(() => {
    triggerRender(params)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    localStorage.setItem(`muralParams_${renderer.id}`, JSON.stringify(params))
  }, [params, renderer.id])

  useEffect(() => {
    localStorage.setItem('muralPenWidthMm', String(penWidthMm))
  }, [penWidthMm])

  // The drawing time, at the speed that the Draw step starts with. The model needs the top distance.
  const drawingWork = useDrawingWork(result?.commands ?? null, state)
  const drawSpeed = savedDrawSpeed()
  // The plan of all lines at this speed. A large drawing has 100000 lines and more.
  const drawingSec = useMemo(() => (drawingWork ? drawingSeconds(drawingWork, drawSpeed) : null), [drawingWork, drawSpeed])

  // The picture is not yet the one of this result, this pen width and this wall color.
  const drawingPreview =
    result !== null && (preview?.result !== result || preview.penWidthMm !== penWidthMm || preview.wallColor !== wallColor)
  const busy = isRendering || drawingPreview || optimizing

  // Draws the preview when the result or the pen width changes. The page cannot answer while it
  // draws a large drawing, so the note of this step comes on the screen first.
  useEffect(() => {
    if (!result) return
    let stale = false
    void nextPaint().then(() => {
      if (stale) return
      const url = jsonToPreviewDataUrl(result.svgJson, previewWidth, previewHeight, penWidthMm, wallColor ?? undefined)
      setPreview({ url, result, penWidthMm, wallColor })
    })
    return () => {
      stale = true
    }
  }, [result, previewWidth, previewHeight, penWidthMm, wallColor])

  // Recompute the plain command text once per render result — reused for
  // upload, size drives the thermometer. Don't clear it while re-rendering
  // (result is briefly null); the Accept button is already disabled via
  // isRendering, so keeping the old text avoids a layout shift that scrolls
  // the page on every slider drag.
  useEffect(() => {
    if (!result) return
    setCommandsText(result.commands.join('\n'))
  }, [result])

  // The size of the upload. A large drawing has many megabytes, so this is not calculated at each render of the screen.
  const commandsKb = useMemo(() => (commandsText === null ? null : Math.round(new Blob([commandsText]).size / 1024)), [commandsText])

  function triggerRender(p: Record<string, RendererParamValue>, penWidth = penWidthMm) {
    setBusySince(Date.now())
    render(renderer, { svgState, imageState }, p, penWidth, state)
  }

  function handlePenWidthChange(mm: number) {
    setBusySince(Date.now())
    setPenWidthMm(mm)
    if (renderer.usesPenWidth) triggerRender(params, mm)
  }

  function handleOptimized(found: Record<string, RendererParamValue>) {
    setParams(found)
    triggerRender(found)
  }

  function handleParamChange(id: string, value: RendererParamValue) {
    let newParams = { ...params, [id]: value }
    setParams(newParams)
    triggerRender(newParams)
  }

  function handleAccept() {
    if (!commandsText) return
    onAccept(commandsText, { save: saveToLibrary && !state.commandsInRam, previewDataUrl: previewUrl, rendererId: renderer.id, params })
  }

  // "Draw it" from the library: accept as soon as the first render is done.
  const accepted = useRef(false)
  useEffect(() => {
    if (autoAccept && commandsText && !busy && !accepted.current) {
      accepted.current = true
      handleAccept()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoAccept, commandsText, busy])

  function handleReset() {
    const defaults = defaultParams(renderer)
    setParams(defaults)
    triggerRender(defaults)
  }

  const contextDrawingStyle: React.CSSProperties = {
    position: 'absolute',
    left:   `${ctxDrawingLeftPct}%`,
    top:    `${ctxDrawingTopPct}%`,
    width:  `${ctxDrawingWidthPct}%`,
    height: `${ctxDrawingHeightPct}%`,
  }

  if (autoAccept) {
    return (
      <Card title="Preparing the drawing" subtitle="Mural renders it with the saved settings, then sends it.">
        <RenderProgressView progress={isRendering ? progress : PREVIEW_STEP} since={busySince} />
        <Button variant="secondary" onClick={onBack}>
          Cancel
        </Button>
      </Card>
    )
  }

  return (
    <Card title="Drawing preview">
      {/* Preview area — height is pinned to the drawing's own aspect ratio so toggling context view doesn't cause a scroll jump */}
      <div
        className="relative w-full max-h-56 sm:max-h-72 lg:max-h-96 2xl:max-h-[60vh] overflow-hidden rounded-lg border border-line bg-plaster"
        style={{ aspectRatio: `${previewWidth} / ${previewHeight}`, ...wallStyle }}
      >
        {contextActive ? (
          <div
            className={`absolute inset-0 flex items-center justify-center ${busy ? 'cursor-wait' : 'cursor-zoom-in'}`}
            style={{ ...hatchStyle, containerType: 'size' }}
            onClick={() => { if (!busy) setEnlarged(true) }}
          >
            {/* Canvas context — contain-fit into the stable container without distorting its aspect ratio */}
            <div
              className="relative"
              style={{ aspectRatio: `${topDist} / ${ctxTotalH}`, width: `min(100cqw, calc(100cqh * ${topDist! / ctxTotalH}))`, ...wallStyle }}
            >
              {/* Safe-area dashed outline */}
              <div className="absolute border border-dashed border-line pointer-events-none z-10" style={contextDrawingStyle} />
              {/* Motor pulley dots */}
              <div className="absolute w-2.5 h-2.5 rounded-full bg-nail -translate-x-1/2 -translate-y-1/2" style={{ left: '0%', top: '0%' }} />
              <div className="absolute w-2.5 h-2.5 rounded-full bg-nail translate-x-1/2 -translate-y-1/2" style={{ right: '0%', top: '0%' }} />
              {/* Drawing image */}
              <img
                src={previewUrl!}
                alt="Render preview"
                className={`transition-opacity duration-150 ${busy ? 'opacity-40' : 'opacity-100'}`}
                style={contextDrawingStyle}
              />
              {/* Dimension annotations (mm) */}
              {/* Pin to pin */}
              <div className={`${dimLineClass} border-t`} style={{ left: 0, right: 0, top: 0 }} />
              <DimLabel left="50%" top="2px" centerY={false}>{fmtMm(topDist!)}</DimLabel>
              {/* Top (Y) margin */}
              <div className={`${dimLineClass} border-l`} style={{ left: `${ctxLeftGapXPct}%`, top: 0, height: `${ctxDrawingTopPct}%` }} />
              {/* Kept ≥60px left of centre so it never collides with the centred pin/width labels in narrow layouts */}
              <DimLabel left={`min(${ctxLeftGapXPct}%, calc(50% - 60px))`} top={`max(${ctxDrawingTopPct / 2}%, 8px)`}>{fmtMm(ctxOffsetY)}</DimLabel>
              {/* Side (X) margin */}
              <div className={`${dimLineClass} border-t`} style={{ left: 0, width: `${ctxDrawingLeftPct}%`, top: `${ctxMidYPct}%` }} />
              <DimLabel left={`${ctxLeftGapXPct}%`} top={`${ctxMidYPct}%`}>{fmtMm(ctxOffsetX)}</DimLabel>
              {/* Drawing width — just above the drawing; slides onto its top edge rather than under the pin label when the top margin is tiny */}
              <DimLabel left={`${ctxDrawingLeftPct + ctxDrawingWidthPct / 2}%`} top={`max(calc(${ctxDrawingTopPct}% - 9px), 25px)`}>{fmtMm(previewWidth)}</DimLabel>
              {/* Drawing height */}
              <div className={`${dimLineClass} border-l`} style={{ left: `${ctxRightGapXPct}%`, top: `${ctxDrawingTopPct}%`, bottom: 0 }} />
              <DimLabel left={`${ctxRightGapXPct}%`} top={`${ctxMidYPct}%`}>{fmtMm(previewHeight)}</DimLabel>
            </div>
            {busy && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-20">
                <div className="w-8 h-8 border-2 border-line border-t-marker rounded-full animate-spin" />
              </div>
            )}
          </div>
        ) : (
          <>
            {previewUrl && (
              <img
                src={previewUrl}
                alt="Render preview"
                onClick={() => { if (!busy) setEnlarged(true) }}
                className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-150 ${busy ? 'opacity-40 cursor-wait' : 'opacity-100 cursor-zoom-in'}`}
              />
            )}
            {busy && (
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <div className="w-8 h-8 border-2 border-line border-t-marker rounded-full animate-spin" />
              </div>
            )}
          </>
        )}
      </div>

      {/* Enlarged modal */}
      {enlarged && previewUrl && (
        <div
          className="fixed inset-0 z-50 bg-ink/40 flex items-center justify-center p-2 cursor-zoom-out"
          onClick={() => setEnlarged(false)}
        >
          <img
            src={previewUrl}
            alt="Render preview enlarged"
            className="w-full h-full rounded-lg object-contain"
          />
        </div>
      )}

      {/* Status row: the progress of a render, then its totals. Its height is fixed to prevent layout shift */}
      <div className="flex min-h-[2.5rem] flex-col justify-center">
        {optimizing ? null : busy ? (
          <RenderProgressView progress={isRendering ? progress : PREVIEW_STEP} since={busySince} />
        ) : result ? (
          <div className="text-center text-xs 2xl:text-sm text-muted">
            <p>
              Total:{' '}
              <span className="text-ink font-medium">{(result.distance / 1000).toFixed(1)}m</span>
              {' '}/ Draw:{' '}
              <span className="text-ink font-medium">{(result.drawDistance / 1000).toFixed(1)}m</span>
              {' '}/ Lifts:{' '}
              <span className="text-ink font-medium">{result.penLiftCount}</span>
              {result.toneError !== undefined && (
                <>
                  {' '}/ Tone error:{' '}
                  <span className="text-ink font-medium whitespace-nowrap">{(result.toneError * 100).toFixed(1)} %</span>
                </>
              )}
            </p>
            {topDist && (
              <p role="status">
                Drawing time:{' '}
                {drawingSec !== null ? (
                  <>
                    <span className="text-ink font-medium">about {formatDuration(drawingSec)}</span>
                    {' '}at {drawSpeed} steps/s
                  </>
                ) : (
                  'calculating…'
                )}
              </p>
            )}
          </div>
        ) : null}
      </div>

      {topDist && (
        <Button variant="secondary" onClick={() => setSimulating(true)} disabled={!result || busy}>
          Preview drawing path
        </Button>
      )}
      {simulating && result && topDist && (
        <DrawingSimulation
          commands={result.commands}
          topDistance={topDist}
          pulleyDiameter={state.pulleyDiameter}
          pusherPen={state.pusherPen}
          penDownAngle={state.savedPenDistance}
          speed={drawSpeed}
          penWidthMm={penWidthMm}
          onClose={() => setSimulating(false)}
        />
      )}

      {renderer.id === 'rasterZigZag' && imageState && topDist && (
        <ZigZagOptimize
          renderer={renderer}
          imageState={imageState}
          params={params}
          penWidthMm={penWidthMm}
          state={state}
          topDistance={topDist}
          drawSpeed={drawSpeed}
          disabled={busy}
          onRunning={setOptimizing}
          onFound={handleOptimized}
        />
      )}

      {/* The search sets these controls when it ends. */}
      <fieldset disabled={optimizing} className={`space-y-5 min-w-0 ${optimizing ? 'opacity-40' : ''}`}>
        {/* Canvas context toggle + reset */}
        <div className="flex items-center justify-between">
          {topDist && (
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={showContext}
                onChange={(e) => setShowContext(e.target.checked)}
                className="w-4 h-4 rounded accent-marker shrink-0"
              />
              <span className="text-sm text-ink">Show in canvas area</span>
            </label>
          )}
          <button
            onClick={handleReset}
            className="text-sm text-muted hover:text-ink transition-colors ml-auto"
          >
            Reset
          </button>
        </div>

        {/* Dynamic renderer params */}
        <div className="space-y-4">
          {renderer.params.map((param, idx) => {
            if (param.type === 'row') {
              return (
                <div key={idx} className="grid gap-4" style={{ gridTemplateColumns: `repeat(${param.items.length}, 1fr)` }}>
                  {param.items.map((item) => (
                    <div key={item.id} className={item.type === 'checkbox' ? 'flex items-end pb-1' : ''}>
                      {renderLeaf(item, params, handleParamChange)}
                    </div>
                  ))}
                </div>
              )
            }
            return (
              <div key={'id' in param ? param.id : idx}>
                {renderLeaf(param, params, handleParamChange)}
              </div>
            )
          })}
        </div>

        <div className="border-t border-line pt-3">
          <Slider
            label="Pen width in the preview (mm)"
            min={0.5}
            max={2}
            step={0.1}
            value={penWidthMm}
            onChange={handlePenWidthChange}
          />
        </div>
      </fieldset>

      {commandsKb !== null && (() => {
        const MAX_KB = state.freeKb ?? 2600
        const WARN_KB = Math.round(MAX_KB * 0.8)
        const sizeKb = commandsKb
        const pct = Math.min(100, (sizeKb / MAX_KB) * 100)
        const barColor = sizeKb >= MAX_KB ? 'bg-caution' : sizeKb >= WARN_KB ? 'bg-warn' : 'bg-ok'
        const labelColor = sizeKb >= MAX_KB ? 'text-caution' : sizeKb >= WARN_KB ? 'text-warn' : 'text-muted'
        return (
          <div className="space-y-1">
            <div className="flex justify-between items-baseline">
              <p className={`text-xs ${labelColor}`}>Upload size</p>
              <p className={`text-xs font-medium ${labelColor}`}>{sizeKb} / {MAX_KB} kb</p>
            </div>
            <div className="w-full h-2 bg-well rounded-full overflow-hidden">
              <div className={`h-full rounded-full transition-all duration-300 ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            {sizeKb >= MAX_KB && (
              <p className="text-xs text-caution">Warning: upload exceeds device storage. Drawing may fail.</p>
            )}
            {state.commandsInRam && (
              <p className="text-xs text-muted">No SD card: the drawing goes to memory. A restart erases it.</p>
            )}
          </div>
        )
      })()}

      {!state.commandsInRam && <label className="flex items-center gap-3 text-sm text-ink cursor-pointer select-none">
        <input
          type="checkbox"
          checked={saveToLibrary}
          onChange={(e) => setSaveToLibrary(e.target.checked)}
          className="w-4 h-4 accent-marker"
        />
        {editingName ? `Save these settings to "${editingName}"` : 'Save to the library'}
      </label>}

      <Button onClick={handleAccept} disabled={!commandsText || busy}>
        Accept
      </Button>
      <Button variant="secondary" onClick={onBack}>
        Back
      </Button>
    </Card>
  )
}
