import { useState, useEffect, useRef } from 'react'
import type { BackendState } from '../types'
import { parseRasterImage, getRasterPreviewDataUrl, type RasterImageState } from '../rasterControl'
import { nudge, zoom, transformText, DEFAULT_TRANSFORM, type AffineTransform } from '../svgControl'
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
  initialState?: RasterImageState
  onPreview: (imageState: RasterImageState) => void
  onBack: () => void
}

export function RasterUploadScreen({
  state,
  canvasHeight,
  paper = null,
  paperLayout = null,
  onPaperChange,
  initialState,
  onPreview,
  onBack,
}: Props) {
  const [imageState, setImageState] = useState<RasterImageState | null>(initialState ?? null)
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null)
  const [txText, setTxText] = useState(initialState ? transformText(initialState.transform) : '')
  const [undoStack, setUndoStack] = useState<AffineTransform[]>([])
  const [redoStack, setRedoStack] = useState<AffineTransform[]>([])
  const [unit, setUnit] = usePaperUnitState()
  const fileRef = useRef<HTMLInputElement>(null)

  const effectiveCanvasWidth = state.safeWidth ?? 1000
  const effectiveCanvasHeight = paperLayout?.canvasHeight ?? canvasHeight
  const sizedForRef = useRef<{ width: number; height?: number }>({
    width: initialState?.width ?? effectiveCanvasWidth,
    height: effectiveCanvasHeight,
  })

  // Re-fit the loaded image whenever the user changes the drawing area on the paper.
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
    if (!imageState) return

    const nextHeight = (effectiveCanvasWidth / imageState.naturalWidth) * imageState.naturalHeight
    const nextTransform = effectiveCanvasHeight
      ? fitTransformToCanvas(imageState.naturalWidth, imageState.naturalHeight, effectiveCanvasWidth, effectiveCanvasHeight)
      : ([...DEFAULT_TRANSFORM] as AffineTransform)
    setImageState((cur) => (cur ? { ...cur, width: effectiveCanvasWidth, height: nextHeight, transform: nextTransform } : cur))
    setTxText(transformText(nextTransform))
    setUndoStack([])
    setRedoStack([])
  }, [effectiveCanvasWidth, effectiveCanvasHeight, imageState])

  // Revoke raw file object URL when imageState changes or component unmounts
  useEffect(() => {
    return () => {
      if (imageState) URL.revokeObjectURL(imageState.previewUrl)
    }
  }, [imageState])

  // Regenerate transformed preview whenever imageState changes
  useEffect(() => {
    if (!imageState) {
      setPreviewDataUrl(null)
      return
    }

    let cancelled = false
    let blobUrl: string | null = null

    getRasterPreviewDataUrl(imageState).then((url) => {
      if (cancelled) {
        URL.revokeObjectURL(url)
      } else {
        setPreviewDataUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return url
        })
        blobUrl = url
      }
    })

    return () => {
      cancelled = true
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [imageState])

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) {
      setImageState(null)
      setTxText('')
      setUndoStack([])
      setRedoStack([])
      return
    }
    try {
      const canvasWidth = effectiveCanvasWidth
      const parsedBase = await parseRasterImage(file, canvasWidth)
      const initialTransform = effectiveCanvasHeight
        ? fitTransformToCanvas(parsedBase.naturalWidth, parsedBase.naturalHeight, canvasWidth, effectiveCanvasHeight)
        : parsedBase.transform
      const parsed = { ...parsedBase, transform: initialTransform }
      sizedForRef.current = { width: canvasWidth, height: effectiveCanvasHeight }
      setImageState(parsed)
      setTxText(transformText(parsed.transform))
      setUndoStack([])
      setRedoStack([])
    } catch (err) {
      await showAlert(`Failed to load image: ${err}`)
    }
  }

  function applyTransform(t: AffineTransform, recordUndo = true) {
    if (!imageState) return
    if (recordUndo) {
      setUndoStack((prev) => [...prev.slice(-49), [...imageState.transform] as AffineTransform])
      setRedoStack([])
    }
    setImageState({ ...imageState, transform: t })
    setTxText(transformText(t))
  }

  function handleUndo() {
    if (!imageState || undoStack.length === 0) return
    const previous = undoStack[undoStack.length - 1]
    setUndoStack((prev) => prev.slice(0, -1))
    setRedoStack((prev) => [...prev.slice(-49), [...imageState.transform] as AffineTransform])
    applyTransform(previous, false)
  }

  function handleRedo() {
    if (!imageState || redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setRedoStack((prev) => prev.slice(0, -1))
    setUndoStack((prev) => [...prev.slice(-49), [...imageState.transform] as AffineTransform])
    applyTransform(next, false)
  }

  const undoRef = useRef(handleUndo)
  undoRef.current = handleUndo
  const redoRef = useRef(handleRedo)
  redoRef.current = handleRedo
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undoRef.current()
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault()
        redoRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  function handleNudge(dir: Parameters<typeof nudge>[0]) {
    if (!imageState) return
    applyTransform(nudge(dir, imageState.transform))
  }

  function handleZoom(dir: Parameters<typeof zoom>[0]) {
    if (!imageState) return
    if (dir === 'reset' && effectiveCanvasHeight) {
      applyTransform(
        fitTransformToCanvas(imageState.naturalWidth, imageState.naturalHeight, imageState.width, effectiveCanvasHeight),
      )
      return
    }
    applyTransform(zoom(dir, imageState.transform))
  }

  const drawnWidthMm = imageState ? imageState.width * imageState.transform[0] : 0
  const drawnHeightMm = imageState ? imageState.height * imageState.transform[3] : 0

  return (
    <Card title="Select Raster Image" subtitle="Use high-contrast images for best results">
      {previewDataUrl && imageState ? (
        <div className="space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_400px] xl:grid-cols-[minmax(0,1fr)_440px] lg:gap-8 lg:items-start">
          <div className="min-w-0 space-y-2 lg:sticky lg:top-16">
            {paperLayout ? (
              <PaperPreviewFrame layout={paperLayout} previewUrl={previewDataUrl} alt="Image preview on paper" unit={unit} />
            ) : (
              <img
                src={previewDataUrl}
                alt="Image preview"
                className="w-full rounded-control border border-line object-contain max-h-[min(36dvh,300px)] sm:max-h-[min(46dvh,420px)] lg:max-h-[min(70dvh,800px)]"
              />
            )}
            <p className="text-center text-xs text-muted tabular-nums">
              {imageState.naturalWidth} × {imageState.naturalHeight}px →{' '}
              <span className="text-ink">
                {paperLayout
                  ? formatDimensions(drawnWidthMm, drawnHeightMm, unit)
                  : `${drawnWidthMm.toFixed(0)} × ${drawnHeightMm.toFixed(0)} mm`}
              </span>
              {paperLayout && (
                <>
                  {' '}in{' '}
                  <span className="text-ink">{formatDimensions(paperLayout.canvasWidth, paperLayout.canvasHeight, unit)}</span>{' '}
                  draw area
                </>
              )}
            </p>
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
                canUndo={undoStack.length > 0}
                onUndo={handleUndo}
                canRedo={redoStack.length > 0}
                onRedo={handleRedo}
              />
            </div>

            <input
              ref={fileRef}
              type="file"
              accept=".png,.jpg,.jpeg"
              onChange={handleFileChange}
              className="w-full text-sm text-muted file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-well file:text-ink hover:file:bg-line cursor-pointer"
            />

            <Button onClick={() => onPreview(imageState)}>
              Preview drawing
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
            accept=".png,.jpg,.jpeg"
            onChange={handleFileChange}
            className="w-full text-sm text-muted file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-well file:text-ink hover:file:bg-line cursor-pointer"
          />

          <Button onClick={() => imageState && onPreview(imageState)} disabled={!imageState}>
            Preview drawing
          </Button>
          <Button variant="secondary" onClick={onBack}>
            Back
          </Button>
        </div>
      )}
    </Card>
  )
}
