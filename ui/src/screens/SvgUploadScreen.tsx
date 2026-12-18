import { useState, useEffect, useRef, useCallback } from 'react'
import type { BackendState } from '../types'
import { useUndoHistory } from '../hooks/useUndoHistory'
import {
  parseSvg,
  rescaleSvgState,
  nudge,
  zoom,
  getPreviewDataUrl,
  transformText,
  type SvgState,
  type AffineTransform,
  DEFAULT_TRANSFORM,
} from '../svgControl'
import { fitTransformToCanvas, formatDimensions, type PaperConfig, type PaperLayout } from '../paper'
import { showAlert } from '../components/AlertModal'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { DPad } from '../components/DPad'
import { PaperPreviewFrame, PaperRangeEditor, usePaperUnitState } from '../components/PaperPreviewFrame'

interface Props {
  state: BackendState
  canvasHeight?: number
  paper?: PaperConfig | null
  paperLayout?: PaperLayout | null
  onPaperChange?: (paper: PaperConfig) => void
  initialState?: SvgState
  onPreview: (svgState: SvgState) => void
  onBack: () => void
}

export function SvgUploadScreen({
  state,
  canvasHeight,
  paper = null,
  paperLayout = null,
  onPaperChange,
  initialState,
  onPreview,
  onBack,
}: Props) {
  const [svgState, setSvgState] = useState<SvgState | null>(initialState ?? null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(
    initialState ? getPreviewDataUrl(initialState).dataUrl : null,
  )
  const [txText, setTxText] = useState(initialState ? transformText(initialState.transform) : '')
  const [unit, setUnit] = usePaperUnitState()
  const fileRef = useRef<HTMLInputElement>(null)

  const restoreTransform = useCallback(
    (t: AffineTransform) => {
      setSvgState((cur) => {
        if (!cur) return cur
        const next: SvgState = { ...cur, transform: t }
        setPreviewUrl(getPreviewDataUrl(next).dataUrl)
        setTxText(transformText(t))
        return next
      })
    },
    [],
  )

  const history = useUndoHistory<AffineTransform>({
    current: svgState ? ([...svgState.transform] as AffineTransform) : null,
    onRestore: restoreTransform,
    enabled: Boolean(svgState),
    maxHistory: 50,
  })

  const effectiveCanvasWidth = state.safeWidth ?? 1000
  const effectiveCanvasHeight = paperLayout?.canvasHeight ?? canvasHeight
  const sizedForRef = useRef<{ width: number; height?: number }>({
    width: initialState?.width ?? effectiveCanvasWidth,
    height: effectiveCanvasHeight,
  })

  // Re-fit the loaded SVG whenever the user changes the drawing area on the paper.
  useEffect(() => {
    const prev = sizedForRef.current
    const widthChanged = Math.abs(effectiveCanvasWidth - prev.width) > 0.05
    const heightChanged =
      effectiveCanvasHeight !== prev.height &&
      (effectiveCanvasHeight === undefined ||
        prev.height === undefined ||
        Math.abs(effectiveCanvasHeight - prev.height) > 0.05)
    if (!widthChanged && !heightChanged) return
    sizedForRef.current = { width: effectiveCanvasWidth, height: effectiveCanvasHeight }
    if (!svgState) return

    const rescaled = rescaleSvgState(svgState, effectiveCanvasWidth)
    const nextTransform = effectiveCanvasHeight
      ? fitTransformToCanvas(rescaled.width, rescaled.baseHeight, effectiveCanvasWidth, effectiveCanvasHeight)
      : ([...DEFAULT_TRANSFORM] as AffineTransform)
    const nextState: SvgState = { ...rescaled, transform: nextTransform }
    const { dataUrl } = getPreviewDataUrl(nextState)
    setSvgState(nextState)
    setPreviewUrl(dataUrl)
    setTxText(transformText(nextTransform))
    history.clear()
  }, [effectiveCanvasWidth, effectiveCanvasHeight, svgState, history.clear])

  function applyTransform(doc: SvgState['originalDoc'], width: number, baseHeight: number, t: AffineTransform) {
    if (svgState) {
      history.push([...svgState.transform] as AffineTransform)
    }
    const newState: SvgState = { originalDoc: doc, width, baseHeight, transform: t, sourceFile: svgState?.sourceFile }
    const { dataUrl } = getPreviewDataUrl(newState)
    setSvgState(newState)
    setPreviewUrl(dataUrl)
    setTxText(transformText(t))
  }

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) {
      setSvgState(null)
      setPreviewUrl(null)
      history.clear()
      return
    }
    try {
      const svgString = await file.text()
      const canvasWidth = effectiveCanvasWidth
      const parsedBase = parseSvg(svgString, canvasWidth)
      const initialTransform = effectiveCanvasHeight
        ? fitTransformToCanvas(parsedBase.width, parsedBase.baseHeight, canvasWidth, effectiveCanvasHeight)
        : DEFAULT_TRANSFORM
      const parsed = { ...parsedBase, transform: initialTransform, sourceFile: file }
      const { dataUrl } = getPreviewDataUrl(parsed)
      sizedForRef.current = { width: canvasWidth, height: effectiveCanvasHeight }
      setSvgState(parsed)
      setPreviewUrl(dataUrl)
      setTxText(transformText(initialTransform))
      history.clear()
    } catch (err) {
      await showAlert(`Failed to parse SVG: ${err}`)
    }
  }

  function handleNudge(dir: Parameters<typeof nudge>[0]) {
    if (!svgState) return
    const t = nudge(dir, svgState.transform)
    applyTransform(svgState.originalDoc, svgState.width, svgState.baseHeight, t)
  }

  function handleZoom(dir: Parameters<typeof zoom>[0]) {
    if (!svgState) return
    if (dir === 'reset' && effectiveCanvasHeight) {
      const t = fitTransformToCanvas(svgState.width, svgState.baseHeight, svgState.width, effectiveCanvasHeight)
      applyTransform(svgState.originalDoc, svgState.width, svgState.baseHeight, t)
      return
    }
    const t = zoom(dir, svgState.transform)
    applyTransform(svgState.originalDoc, svgState.width, svgState.baseHeight, t)
  }

  const drawnWidthMm = svgState ? svgState.width * svgState.transform[0] : 0
  const drawnHeightMm = svgState ? svgState.baseHeight * svgState.transform[3] : 0

  return (
    <Card title="Position SVG drawing" subtitle="Move or scale the artwork inside the drawing area.">
      {previewUrl && svgState ? (
        <div className="space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_440px] lg:gap-8 lg:items-start">
          <div className="min-w-0 space-y-2 lg:sticky lg:top-16">
            {paperLayout ? (
              <PaperPreviewFrame layout={paperLayout} previewUrl={previewUrl} alt="SVG preview on paper" unit={unit} />
            ) : (
              <img
                src={previewUrl}
                alt="SVG preview"
                className="w-full rounded-control border border-line object-contain max-h-[min(36dvh,300px)] sm:max-h-[min(46dvh,420px)] lg:max-h-[min(70dvh,800px)]"
              />
            )}
            {paperLayout && (
              <p className="text-center text-xs text-muted tabular-nums">
                Artwork:{' '}
                <span className="text-ink">{formatDimensions(drawnWidthMm, drawnHeightMm, unit)}</span> in{' '}
                <span className="text-ink">{formatDimensions(paperLayout.canvasWidth, paperLayout.canvasHeight, unit)}</span>{' '}
                draw area
              </p>
            )}
          </div>

          <div className="min-w-0 space-y-4 lg:border-l lg:border-line lg:pl-7">
            {paper && paperLayout && onPaperChange && (
              <PaperRangeEditor paper={paper} unit={unit} onUnitChange={setUnit} onChange={onPaperChange} />
            )}

            <div className="flex justify-center py-1">
              <DPad
                onNudge={handleNudge}
                onZoom={handleZoom}
                transformText={txText}
                canUndo={history.canUndo}
                onUndo={history.undo}
                canRedo={history.canRedo}
                onRedo={history.redo}
              />
            </div>

            <input
              ref={fileRef}
              type="file"
              accept=".svg"
              onChange={handleFileChange}
              className="w-full text-sm text-muted file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-well file:text-ink hover:file:bg-line cursor-pointer"
            />

            <Button onClick={() => onPreview(svgState)}>
              Choose drawing style
            </Button>
            <Button variant="secondary" onClick={onBack}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="max-w-lg mx-auto w-full space-y-4">
          {paper && paperLayout && onPaperChange && (
            <>
              <PaperPreviewFrame layout={paperLayout} previewUrl={null} alt="Paper drawing area" unit={unit} />
              <PaperRangeEditor paper={paper} unit={unit} onUnitChange={setUnit} onChange={onPaperChange} />
            </>
          )}

          <input
            ref={fileRef}
            type="file"
            accept=".svg"
            onChange={handleFileChange}
            className="w-full text-sm text-muted file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-well file:text-ink hover:file:bg-line cursor-pointer"
          />

          <Button
            onClick={() => svgState && onPreview(svgState)}
            disabled={!svgState}
          >
            Choose drawing style
          </Button>
          <Button variant="secondary" onClick={onBack}>
            Back
          </Button>
        </div>
      )}
    </Card>
  )
}
