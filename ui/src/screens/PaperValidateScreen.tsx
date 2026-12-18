import { useState } from 'react'
import { botToHome, botToPoint, penTo } from '../api'
import { Card } from '../components/Card'
import { Button } from '../components/Button'
import { showErrorAlert } from '../components/AlertModal'
import { PaperSetupPanel } from '../components/PaperSetupPanel'
import { computePaperLayout, formatPaperSummary, type PaperConfig, type PaperLayout } from '../paper'
import type { BackendState, DrawingCorner } from '../types'

interface Props {
  state: BackendState
  paper: PaperConfig | null
  onPaperChange: (paper: PaperConfig | null) => void
  onPrintRegistrationMarks: (layout: PaperLayout) => void
  onDone: () => void
}

type TargetMode = 'canvas' | 'paper'

const CORNER_LABELS: Record<DrawingCorner, string> = {
  tl: 'Top-left',
  tr: 'Top-right',
  bl: 'Bottom-left',
  br: 'Bottom-right',
}

export function PaperValidateScreen({ state, paper, onPaperChange, onPrintRegistrationMarks, onDone }: Props) {
  const [targetMode, setTargetMode] = useState<TargetMode>('paper')
  const [movingTo, setMovingTo] = useState<string | null>(null)
  const [activeCorner, setActiveCorner] = useState<string | null>(null)

  const topDistance = state.topDistance && state.topDistance > 0 ? state.topDistance : null
  const safeWidth = state.safeWidth && state.safeWidth > 0 ? state.safeWidth : null
  const layout =
    paper && topDistance && safeWidth
      ? computePaperLayout(paper, topDistance, safeWidth, state.safeXFraction, state.safeYFraction)
      : null

  async function moveTo(label: string, action: () => Promise<number>) {
    setMovingTo(label)
    try {
      // Ensure the pusher pen is up before traveling across the paper.
      if (state.pusherPen) {
        await penTo('up')
      }
      const seconds = await action()
      setActiveCorner(label)
      if (seconds > 0) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(seconds * 1000, 15000)))
      }
    } catch (e) {
      void showErrorAlert(e instanceof Error ? e.message : `Could not move to ${label}`)
    } finally {
      setMovingTo(null)
    }
  }

  function handleCorner(corner: DrawingCorner) {
    if (!layout) return
    const pt = targetMode === 'paper' ? layout.paperCorners[corner] : layout.canvasCorners[corner]
    const label = `${CORNER_LABELS[corner]} (${targetMode === 'paper' ? 'paper' : 'draw area'})`
    void moveTo(label, () => botToPoint(pt.x, pt.y))
  }

  const busy = movingTo !== null

  return (
    <Card
      title="Paper & canvas check"
      subtitle={
        paper
          ? `Active paper: ${formatPaperSummary(paper)}. Send the pen (pen up) to any corner to verify placement on the wall.`
          : 'Enable Paper mode to lock drawings to a physical sheet and check its four corners.'
      }
    >
      <div
        className={
          layout
            ? 'space-y-5 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_420px] xl:grid-cols-[minmax(0,1fr)_460px] lg:gap-8 lg:items-start'
            : 'max-w-lg mx-auto w-full space-y-5'
        }
      >
        {layout && (
          <div className="min-w-0 space-y-3 lg:order-2 lg:sticky lg:top-16 lg:border-l lg:border-line lg:pl-7">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">Move pen to corner</span>
              {layout.hasInsetCanvas && (
                <div className="inline-flex rounded-control border border-line bg-well p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setTargetMode('paper')}
                    disabled={busy}
                    className={`px-2.5 py-1 rounded-control font-medium ${
                      targetMode === 'paper' ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Paper edge
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetMode('canvas')}
                    disabled={busy}
                    className={`px-2.5 py-1 rounded-control font-medium ${
                      targetMode === 'canvas' ? 'bg-marker text-marker-ink' : 'text-muted hover:text-ink'
                    }`}
                  >
                    Drawing area
                  </button>
                </div>
              )}
            </div>

            <div className="rounded-control border border-line bg-well/40 p-3 space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => handleCorner('tl')} disabled={busy || !state.homed}>
                  ↖ Top-left
                </Button>
                <Button variant="secondary" onClick={() => handleCorner('tr')} disabled={busy || !state.homed}>
                  Top-right ↗
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="quiet"
                  onClick={() => moveTo('Center', () => botToPoint(layout.canvasCenter.x, layout.canvasCenter.y))}
                  disabled={busy || !state.homed}
                >
                  Center
                </Button>
                <Button
                  variant="quiet"
                  onClick={() => moveTo('Home', () => botToHome())}
                  disabled={busy || !state.homed}
                >
                  Return home
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="secondary" onClick={() => handleCorner('bl')} disabled={busy || !state.homed}>
                  ↙ Bottom-left
                </Button>
                <Button variant="secondary" onClick={() => handleCorner('br')} disabled={busy || !state.homed}>
                  Bottom-right ↘
                </Button>
              </div>
              {movingTo && (
                <p className="text-xs text-muted text-center" role="status">
                  Moving pen up to {movingTo}…
                </p>
              )}
              {!movingTo && activeCorner && (
                <p className="text-xs text-muted text-center">
                  Last position: <span className="text-ink font-medium">{activeCorner}</span>
                </p>
              )}
              {!state.homed && (
                <p className="text-xs text-caution text-center">Home Mural first before moving the pen to corners.</p>
              )}
            </div>

            <div className="rounded-control border border-line bg-well/40 p-3 space-y-2">
              <Button
                variant="secondary"
                onClick={() => onPrintRegistrationMarks(layout)}
                disabled={busy || !state.homed}
              >
                Print registration marks (pen down)
              </Button>
              <p className="text-xs text-muted">
                Draws 4 corner L-marks and 4 side center marks on the wall (or painter&apos;s tape) at the paper edges so you can align and hang the sheet before printing.
              </p>
            </div>

            <Button onClick={onDone} disabled={busy}>
              Done — choose a drawing
            </Button>
          </div>
        )}

        <div className={layout ? 'min-w-0 lg:order-1' : 'min-w-0 space-y-5'}>
          <PaperSetupPanel
            paper={paper}
            onChange={onPaperChange}
            topDistance={topDistance}
            safeXFraction={state.safeXFraction}
            safeYFraction={state.safeYFraction}
          />
          {!layout && (
            <Button onClick={onDone} disabled={busy}>
              Done — choose a drawing
            </Button>
          )}
        </div>
      </div>
    </Card>
  )
}
