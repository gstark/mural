import type { ReactNode } from 'react'

interface SheetProps {
  title: string
  /** The ✕ button and a tap outside the panel call it. */
  onClose: () => void
  closeLabel?: string
  children: ReactNode
}

// A modal panel over the page for a task that does not belong to the step on the page, such as
// homing or setting the pen. It scrolls when its content is taller than the screen.
export function Sheet({ title, onClose, closeLabel = 'Close', children }: SheetProps) {
  return (
    <div
      className="fixed inset-0 z-50 overflow-y-auto bg-ink/40 p-3 sm:p-6"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="mx-auto w-full max-w-lg bg-wall border border-line rounded-panel shadow-2xl p-3 sm:p-5 space-y-3"
      >
        <div className="flex items-center justify-between px-1">
          <h2 className="text-lg font-semibold text-ink">{title}</h2>
          <button
            onClick={onClose}
            aria-label={closeLabel}
            className="text-muted hover:text-ink transition-colors text-xl leading-none px-2 py-1"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}
