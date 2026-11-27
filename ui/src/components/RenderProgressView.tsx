import { useEffect, useState } from 'react'
import type { RenderProgress } from '../types'
import { ProgressBar } from './ProgressBar'

interface Props {
  /** null before the first report of a render. */
  progress: RenderProgress | null
  /** Date.now() at the start of the work. */
  since: number
}

/** The step that runs now, a bar for that step, and the time since the start. The bar restarts at
 *  each step: the steps have very different lengths (the infill can be nearly all of the time), so
 *  one bar over all steps would stand still and then jump. A step that cannot count its work gets a
 *  moving block. */
export function RenderProgressView({ progress, since }: Props) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const counted = progress !== null && progress.steps > 0 && progress.step > 0
  const percent = progress === null || progress.fraction === null ? null : progress.fraction * 100
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

  return (
    <div className="space-y-1" role="status">
      <div className="flex items-baseline justify-between gap-3 text-xs 2xl:text-sm text-muted">
        <p className="truncate">{progress?.label ?? 'Rendering'}…</p>
        <p className="shrink-0 tabular-nums">
          {counted && `Step ${progress.step} of ${progress.steps} · `}
          {elapsed}
        </p>
      </div>
      <ProgressBar value={percent} />
    </div>
  )
}
