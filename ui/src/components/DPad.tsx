import { UndoControls } from './UndoControls'

type NudgeDir = 'up' | 'down' | 'left' | 'right'
type ZoomDir = 'in' | 'out' | 'reset'

interface DPadProps {
  onNudge: (dir: NudgeDir) => void
  onZoom: (dir: ZoomDir) => void
  transformText?: string
  canUndo?: boolean
  onUndo?: () => void
  canRedo?: boolean
  onRedo?: () => void
}

export function DPad({ onNudge, onZoom, transformText, canUndo = false, onUndo, canRedo = false, onRedo }: DPadProps) {
  return (
    <div className="space-y-2">
      <div className="flex gap-3 items-center justify-center">

        {/* Circle d-pad */}
        <div className="relative w-28 h-28 sm:w-36 sm:h-36 lg:w-44 lg:h-44 rounded-full overflow-hidden bg-well border border-line shadow-sm">

          {/* UP */}
          <button
            type="button"
            aria-label="Move up"
            onClick={() => onNudge('up')}
            style={{ clipPath: 'polygon(50% 50%, 0% 0%, 100% 0%)' }}
            className="absolute inset-0 bg-well hover:bg-line active:bg-line transition-colors select-none"
          >
            <span
              className="absolute text-ink text-xs sm:text-sm leading-none pointer-events-none"
              style={{ left: '50%', top: '13.4%', transform: 'translate(-50%, -50%)' }}
            >▲</span>
          </button>

          {/* RIGHT */}
          <button
            type="button"
            aria-label="Move right"
            onClick={() => onNudge('right')}
            style={{ clipPath: 'polygon(50% 50%, 100% 0%, 100% 100%)' }}
            className="absolute inset-0 bg-well hover:bg-line active:bg-line transition-colors select-none"
          >
            <span
              className="absolute text-ink text-xs sm:text-sm leading-none pointer-events-none"
              style={{ left: '86.6%', top: '50%', transform: 'translate(-50%, -50%)' }}
            >▶︎</span>
          </button>

          {/* DOWN */}
          <button
            type="button"
            aria-label="Move down"
            onClick={() => onNudge('down')}
            style={{ clipPath: 'polygon(50% 50%, 100% 100%, 0% 100%)' }}
            className="absolute inset-0 bg-well hover:bg-line active:bg-line transition-colors select-none"
          >
            <span
              className="absolute text-ink text-xs sm:text-sm leading-none pointer-events-none"
              style={{ left: '50%', top: '86.6%', transform: 'translate(-50%, -50%)' }}
            >▼</span>
          </button>

          {/* LEFT */}
          <button
            type="button"
            aria-label="Move left"
            onClick={() => onNudge('left')}
            style={{ clipPath: 'polygon(50% 50%, 0% 100%, 0% 0%)' }}
            className="absolute inset-0 bg-well hover:bg-line active:bg-line transition-colors select-none"
          >
            <span
              className="absolute text-ink text-xs sm:text-sm leading-none pointer-events-none"
              style={{ left: '13.4%', top: '50%', transform: 'translate(-50%, -50%)' }}
            >◀︎</span>
          </button>

          {/* Divider lines (diagonal, matching sector boundaries) */}
          <div
            className="absolute top-1/2 left-1/2 pointer-events-none z-10 bg-line/60 h-px"
            style={{ width: '141.4%', transform: 'translate(-50%, -50%) rotate(45deg)' }}
          />
          <div
            className="absolute top-1/2 left-1/2 pointer-events-none z-10 bg-line/60 h-px"
            style={{ width: '141.4%', transform: 'translate(-50%, -50%) rotate(-45deg)' }}
          />

          {/* Center decorative circle */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 sm:w-7 sm:h-7 lg:w-9 lg:h-9 rounded-full bg-plaster border border-line pointer-events-none z-20" />
        </div>

        {/* Zoom pill */}
        <div className="flex flex-col w-10 sm:w-12 lg:w-14 rounded-panel overflow-hidden bg-well border border-line shadow-sm">
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => onZoom('in')}
            className="flex-1 aspect-square flex items-center justify-center text-lg text-ink hover:bg-line active:bg-line transition-colors select-none"
          >+</button>
          <div className="h-px bg-well shrink-0" />
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => onZoom('out')}
            className="flex-1 aspect-square flex items-center justify-center text-lg text-ink hover:bg-line active:bg-line transition-colors select-none"
          >−</button>
          <div className="h-px bg-well shrink-0" />
          <button
            type="button"
            aria-label="Reset position"
            onClick={() => onZoom('reset')}
            className="flex-1 aspect-square flex items-center justify-center text-xs text-muted hover:bg-line active:bg-line transition-colors select-none"
          >↺</button>
        </div>

      </div>

      {(transformText || onUndo) && (
        <div className="flex items-center justify-center gap-3">
          {transformText && (
            <p className="text-center text-sm text-muted tabular-nums">{transformText}</p>
          )}
          {onUndo && <UndoControls canUndo={canUndo} onUndo={onUndo} canRedo={canRedo} onRedo={onRedo} />}
        </div>
      )}
    </div>
  )
}
