import { useState, useRef, useCallback, useEffect } from 'react'
import type { BackendState, RenderProgress, RenderResult } from '../types'
import type { SvgState } from '../svgControl'
import type { RasterImageState } from '../rasterControl'
import type { RendererDefinition, RendererParamValue } from '../renderers/index'
import type { PenSpec } from '../penWidth'
import type { PenKitConfig } from '../penKit'
import type { PaperLayout } from '../paper'

export interface WorkerRendererState {
  isRendering: boolean
  progress: RenderProgress | null
  result: RenderResult | null
  error: string | null
}

interface RenderInput {
  svgState?: SvgState
  imageState?: RasterImageState
}

/** One render in a worker of its own, without the state of the screen. An abort stops the worker
 *  and rejects with an AbortError. */
export async function renderOnce(
  renderer: RendererDefinition,
  input: RenderInput,
  params: Record<string, RendererParamValue>,
  penWidthMm: number,
  backendState: BackendState,
  signal: AbortSignal,
  penSpec?: PenSpec,
): Promise<RenderResult> {
  const worker = new Worker(`./worker/worker.js?v=${Date.now()}`)
  let abort = () => {}
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(new DOMException('Aborted', 'AbortError'))
    signal.addEventListener('abort', abort)
  })
  try {
    if (signal.aborted) abort()
    return await Promise.race([
      renderer.execute({ ...input, params, penWidthMm, penSpec, backendState, onProgress: () => {}, worker }),
      aborted,
    ])
  } finally {
    signal.removeEventListener('abort', abort)
    worker.terminate()
  }
}

export function useWorkerRenderer() {
  const [state, setState] = useState<WorkerRendererState>({
    isRendering: false,
    progress: null,
    result: null,
    error: null,
  })
  const workerRef = useRef<Worker | null>(null)
  const genRef = useRef(0)

  const render = useCallback(
    async (
      renderer: RendererDefinition,
      inputState: RenderInput,
      params: Record<string, RendererParamValue>,
      penWidthMm: number,
      backendState: BackendState,
      penSpec?: PenSpec,
      paperLayout?: PaperLayout | null,
      penKit?: PenKitConfig,
    ) => {
      const gen = ++genRef.current
      if (workerRef.current) {
        workerRef.current.terminate()
        workerRef.current = null
      }

      setState({ isRendering: true, progress: null, result: null, error: null })

      const worker = new Worker(`./worker/worker.js?v=${Date.now()}`)
      workerRef.current = worker

      try {
        const result = await renderer.execute({
          svgState: inputState.svgState,
          imageState: inputState.imageState,
          params,
          penWidthMm,
          penSpec,
          penKit,
          paperLayout,
          backendState,
          onProgress: (progress) => {
            if (gen === genRef.current) setState((s) => ({ ...s, progress }))
          },
          worker,
        })
        if (gen !== genRef.current) {
          worker.terminate()
          return
        }
        setState({ isRendering: false, progress: null, result, error: null })
      } catch (err) {
        if (gen !== genRef.current) return
        console.error('Render failed:', err)
        setState({
          isRendering: false,
          progress: null,
          result: null,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    },
    [],
  )

  /** Directly adopts a RenderResult produced elsewhere (e.g. by the in-worker optimizer) without re-rendering. */
  const adoptResult = useCallback((result: RenderResult) => {
    genRef.current += 1
    if (workerRef.current) {
      workerRef.current.terminate()
      workerRef.current = null
    }
    setState({ isRendering: false, progress: null, result, error: null })
  }, [])

  // Terminate worker and invalidate pending callbacks on unmount.
  useEffect(() => {
    return () => {
      genRef.current += 1
      workerRef.current?.terminate()
      workerRef.current = null
    }
  }, [])

  return { render, adoptResult, ...state }
}
