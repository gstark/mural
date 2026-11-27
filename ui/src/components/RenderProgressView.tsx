import { useEffect, useState } from 'react'
import type { RenderProgress } from '../types'
import { ProgressBar } from './ProgressBar'

interface Props {
  /** null before the first report of a render. */
  progress: RenderProgress | null
  /** Date.now() at the start of the work. */
  since: number
}

/** The step that runs now, a bar over the steps of the worker, and the time since the start. A bar
 *  with no known amount and a clock that counts show that the work goes on. */
export function RenderProgressView({ progress, since }: Props) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const counted = progress !== null && progress.steps > 0 && progress.step > 0
  // Each step of the worker has an equal part of the bar.
  const percent = counted ? ((progress.step - 1 + (progress.fraction ?? 0)) / progress.steps) * 100 : null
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
