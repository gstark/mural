import { useEffect, useRef, useState } from 'react'
import { checkConnectionNow, getLastSeen, useConnectionChecking, type ConnectionStatus } from '../connection'
import { Button } from './Button'

const BADGE: Record<ConnectionStatus, { dot: string; label: string }> = {
  connecting: { dot: 'bg-warn animate-pulse', label: 'Connecting…' },
  online: { dot: 'bg-ok', label: 'Connected' },
  offline: { dot: 'bg-caution', label: 'No connection' },
  demo: { dot: 'bg-nail', label: 'Local mode (no bot)' },
}

/** A small mark in the corner of every screen: is the board reachable now? */
export function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  const { dot, label } = BADGE[status]
  return (
    <div
      role="status"
      className="fixed bottom-3 left-3 z-40 flex items-center gap-2 rounded-full border border-line bg-well px-3 py-1.5 text-xs font-medium text-ink"
    >
      <span className={`h-2 w-2 rounded-full ${dot}`} />
      {label}
    </div>
  )
}

function ago(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return `${s} ${s === 1 ? 'second' : 'seconds'} ago`
  const m = Math.round(s / 60)
  return `${m} ${m === 1 ? 'minute' : 'minutes'} ago`
}

/** Covers the whole page while the board does not answer. The monitor removes it when the board is back. */
export function ConnectionLostOverlay({ onEnterLocalMode }: { onEnterLocalMode?: () => void }) {
  const checking = useConnectionChecking()
  const [now, setNow] = useState(() => Date.now())
  const button = useRef<HTMLButtonElement>(null)
  const lastSeen = getLastSeen()

  useEffect(() => {
    button.current?.focus()
    const iv = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(iv)
  }, [])

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="connection-lost-title"
      aria-describedby="connection-lost-text"
      className="fixed inset-0 z-[200] overflow-y-auto bg-caution text-marker-ink"
    >
      <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center gap-5 px-6 py-8">
        <svg viewBox="0 0 64 64" className="h-16 w-16" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" aria-hidden="true">
          {/* WiFi arcs with a line through them */}
          <path d="M7 26a36 36 0 0 1 50 0M16 36a23 23 0 0 1 32 0M25 46a10 10 0 0 1 14 0" />
          <circle cx="32" cy="54" r="2" fill="currentColor" />
          <path d="M12 8l40 50" />
        </svg>
        <div className="space-y-2">
          <h1 id="connection-lost-title" className="text-[2.25rem] font-semibold leading-tight tracking-[-0.01em]">
            {lastSeen === null ? 'No connection to Mural' : 'Connection lost'}
          </h1>
          <p id="connection-lost-text" className="text-lg leading-relaxed">
            This page cannot reach Mural. Nothing on this page works until the connection is back.
          </p>
          <p className="flex items-center gap-2 text-sm" aria-live="polite">
            <span className="h-3 w-3 rounded-full border-2 border-marker-ink/30 border-t-marker-ink animate-spin" />
            {lastSeen === null ? 'Trying again' : `Last answer ${ago(now - lastSeen)}. Trying again`}
            {checking ? ' now…' : '…'}
          </p>
        </div>
        <ul className="list-disc space-y-2 rounded-panel bg-plaster py-5 pl-9 pr-5 text-[0.95rem] leading-relaxed text-ink">
          <li>Check that Mural has power.</li>
          <li>Check that this device is on the same WiFi network as Mural.</li>
          <li>Mural restarts after a drawing and after an update. That takes a few seconds.</li>
        </ul>
        <Button ref={button} variant="secondary" onClick={checkConnectionNow}>
          Try now
        </Button>
        {onEnterLocalMode && lastSeen === null && (
          <Button variant="secondary" onClick={onEnterLocalMode}>
            Continue in local mode (no bot)
          </Button>
        )}
      </div>
    </div>
  )
}
