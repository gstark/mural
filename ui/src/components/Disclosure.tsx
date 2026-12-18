import { useId, useState, type ReactNode } from 'react'

interface DisclosureProps {
  title: string
  /** Optional concise state summary shown on the right of the header (e.g. "Fine 0.4 mm" or "Default"). */
  summary?: ReactNode
  defaultOpen?: boolean
  /** Controlled open state (optional). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
  className?: string
}

/** Accessible collapsible section for secondary controls and details. */
export function Disclosure({
  title,
  summary,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  children,
  className = '',
}: DisclosureProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen)
  const open = controlledOpen ?? uncontrolledOpen
  const panelId = useId()

  function toggle() {
    const next = !open
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  return (
    <div className={`rounded-control border border-line bg-well/40 ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={toggle}
        className="flex w-full min-h-11 items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-well/60 transition-colors rounded-control"
      >
        <span className="text-sm font-medium text-ink shrink-0">{title}</span>
        <span className="flex items-center gap-2 min-w-0">
          {summary && <span className="text-xs text-muted truncate">{summary}</span>}
          <svg
            viewBox="0 0 16 16"
            className={`w-4 h-4 shrink-0 text-muted transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M4 6l4 4 4-4" />
          </svg>
        </span>
      </button>
      {open && (
        <div id={panelId} className="border-t border-line px-3.5 py-3 space-y-3">
          {children}
        </div>
      )}
    </div>
  )
}
