interface UndoControlsProps {
  canUndo: boolean
  onUndo: () => void
  canRedo?: boolean
  onRedo?: () => void
  disabled?: boolean
}

export function UndoControls({
  canUndo,
  onUndo,
  canRedo = false,
  onRedo,
  disabled = false,
}: UndoControlsProps) {
  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={onUndo}
        disabled={disabled || !canUndo}
        title="Undo last change (Cmd/Ctrl+Z)"
        className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 rounded-control border border-line bg-well text-xs font-medium text-ink hover:border-marker disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        <svg
          viewBox="0 0 16 16"
          className="w-3.5 h-3.5 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4.5 6.5H10a3.5 3.5 0 1 1 0 7H7.5" />
          <path d="M6.5 4 4 6.5 6.5 9" />
        </svg>
        Undo
      </button>
      {onRedo && canRedo && (
        <button
          type="button"
          onClick={onRedo}
          disabled={disabled}
          title="Redo change (Cmd/Ctrl+Shift+Z)"
          className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 rounded-control border border-line bg-well text-xs font-medium text-ink hover:border-marker disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          <svg
            viewBox="0 0 16 16"
            className="w-3.5 h-3.5 shrink-0"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M11.5 6.5H6a3.5 3.5 0 1 0 0 7h2.5" />
            <path d="M9.5 4 12 6.5 9.5 9" />
          </svg>
          Redo
        </button>
      )}
    </div>
  )
}
