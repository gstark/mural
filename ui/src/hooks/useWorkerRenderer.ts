import { useState, useRef, useCallback, useEffect } from 'react'
import type { BackendState, RenderProgress, RenderResult } from '../types'
import type { SvgState } from '../svgControl'
import type { RasterImageState } from '../rasterControl'
import type { RendererDefinition, RendererParamValue } from '../renderers/index'

export interface WorkerRendererState {
  isRendering: boolean
  progress: RenderProgress | null
  result: RenderResult | null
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
      renderer.execute({ ...input, params, penWidthMm, backendState, onProgress: () => {}, worker }),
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
  })
  const workerRef = useRef<Worker | null>(null)

  const render = useCallback(
    async (
      renderer: RendererDefinition,
      inputState: RenderInput,
      params: Record<string, RendererParamValue>,
      penWidthMm: number,
      backendState: BackendState,
    ) => {
      if (workerRef.current) {
        workerRef.current.terminate()
      }

      setState({ isRendering: true, progress: null, result: null })

      const worker = new Worker(`./worker/worker.js?v=${Date.now()}`)
      workerRef.current = worker

      try {
        const result = await renderer.execute({
          svgState: inputState.svgState,
          imageState: inputState.imageState,
          params,
          penWidthMm,
          backendState,
          onProgress: (progress) => setState((s) => ({ ...s, progress })),
          worker,
        })
        setState({ isRendering: false, progress: null, result })
      } catch (err) {
        console.error('Render failed:', err)
        setState({ isRendering: false, progress: null, result: null })
      }
    },
    [],
  )

  // Terminate worker on unmount
  useEffect(() => {
    return () => workerRef.current?.terminate()
  }, [])

  return { render, ...state }
}
