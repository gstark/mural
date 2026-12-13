import { useState, useEffect, useRef } from 'react'
import type { BackendState } from '../types'
import { parseSvg, nudge, zoom, getPreviewDataUrl, transformText, type SvgState, type AffineTransform, DEFAULT_TRANSFORM } from '../svgControl'
import { fitTransformToCanvas } from '../paper'
import { showAlert } from '../components/AlertModal'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { DPad } from '../components/DPad'

interface Props {
  state: BackendState
  canvasHeight?: number
  initialState?: SvgState
  onPreview: (svgState: SvgState) => void
  onBack: () => void
}

export function SvgUploadScreen({ state, canvasHeight, initialState, onPreview, onBack }: Props) {
  const [svgState, setSvgState] = useState<SvgState | null>(initialState ?? null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(
    initialState ? getPreviewDataUrl(initialState).dataUrl : null,
  )
  const [txText, setTxText] = useState(initialState ? transformText(initialState.transform) : '')
  const [undoStack, setUndoStack] = useState<AffineTransform[]>([])
  const [redoStack, setRedoStack] = useState<AffineTransform[]>([])
  const fileRef = useRef<HTMLInputElement>(null)

  function applyTransform(doc: SvgState['originalDoc'], width: number, baseHeight: number, t: AffineTransform, recordUndo = true) {
    if (recordUndo && svgState) {
      setUndoStack((prev) => [...prev.slice(-49), [...svgState.transform] as AffineTransform])
      setRedoStack([])
    }
    const newState: SvgState = { originalDoc: doc, width, baseHeight, transform: t, sourceFile: svgState?.sourceFile }
    const { dataUrl } = getPreviewDataUrl(newState)
    setSvgState(newState)
    setPreviewUrl(dataUrl)
    setTxText(transformText(t))
  }

  function handleUndo() {
    if (!svgState || undoStack.length === 0) return
    const previous = undoStack[undoStack.length - 1]
    setUndoStack((prev) => prev.slice(0, -1))
    setRedoStack((prev) => [...prev.slice(-49), [...svgState.transform] as AffineTransform])
    applyTransform(svgState.originalDoc, svgState.width, svgState.baseHeight, previous, false)
  }

  function handleRedo() {
    if (!svgState || redoStack.length === 0) return
    const next = redoStack[redoStack.length - 1]
    setRedoStack((prev) => prev.slice(0, -1))
    setUndoStack((prev) => [...prev.slice(-49), [...svgState.transform] as AffineTransform])
    applyTransform(svgState.originalDoc, svgState.width, svgState.baseHeight, next, false)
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

  async function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) {
      setSvgState(null)
      setPreviewUrl(null)
      setUndoStack([])
      setRedoStack([])
      return
    }
    try {
      const svgString = await file.text()
      const canvasWidth = state.safeWidth ?? 1000
      const parsedBase = parseSvg(svgString, canvasWidth)
      const initialTransform = canvasHeight
        ? fitTransformToCanvas(parsedBase.width, parsedBase.baseHeight, canvasWidth, canvasHeight)
        : DEFAULT_TRANSFORM
      const parsed = { ...parsedBase, transform: initialTransform, sourceFile: file }
      const { dataUrl } = getPreviewDataUrl(parsed)
      setSvgState(parsed)
      setPreviewUrl(dataUrl)
      setTxText(transformText(initialTransform))
      setUndoStack([])
      setRedoStack([])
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
    const t = zoom(dir, svgState.transform)
    applyTransform(svgState.originalDoc, svgState.width, svgState.baseHeight, t)
  }

  return (
    <Card title="Select SVG Image" subtitle="Use black and white line art SVGs for best results">
      {previewUrl && svgState ? (
        <div className="space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,1fr)] lg:gap-8 lg:items-start">
          <div className="min-w-0 lg:sticky lg:top-6">
            <img
              src={previewUrl}
              alt="SVG preview"
              className="w-full rounded-[min(1vw,12px)] border border-line object-contain max-h-64 sm:max-h-80 lg:max-h-[min(58dvh,560px)]"
            />
          </div>

          <div className="min-w-0 space-y-4 lg:border-l lg:border-line lg:pl-7">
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
              accept=".svg"
              onChange={handleFileChange}
              className="w-full text-sm text-muted file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-medium file:bg-well file:text-ink hover:file:bg-line cursor-pointer"
            />

            <Button onClick={() => onPreview(svgState)}>
              Preview drawing
            </Button>
            <Button variant="secondary" onClick={onBack}>
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div className="max-w-lg mx-auto w-full space-y-4">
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
