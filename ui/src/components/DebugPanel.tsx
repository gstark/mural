import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { getDebug, isMockMode } from '../api'
import {
  addDebugEntry,
  clearDebugEntries,
  formatUptime,
  getDebugEntries,
  subscribeDebug,
  type FirmwareDebug,
} from '../debugLog'

const POLL_MS = 1000

// While the drawer is open, polls GET /debug, feeds firmware lines into the shared debug log, and
// shows the log plus a live motion snapshot. It does not poll while closed: each answer is a WiFi
// burst on the board, and the board keeps its recent lines, so opening the drawer catches up.
// actions: more buttons, shown to the left of the Debug button.
export function DebugPanel({ actions }: { actions?: ReactNode }) {
  const entries = useSyncExternalStore(subscribeDebug, getDebugEntries)
  const [open, setOpen] = useState(false)
  const [fw, setFw] = useState<FirmwareDebug | null>(null)
  const [online, setOnline] = useState(true)
  const lastSeq = useRef(0)
  const lastUptime = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    async function poll() {
      if (isMockMode()) return
      try {
        const d = await getDebug(lastSeq.current)
        if (cancelled) return
        // The board restarted: its sequence numbers start again from 1.
        if (d.uptimeMs < lastUptime.current) {
          lastSeq.current = 0
          addDebugEntry('ui', 'Board restarted')
        }
        lastUptime.current = d.uptimeMs
        for (const line of d.lines) {
          if (line.seq <= lastSeq.current) continue
          addDebugEntry('fw', line.msg, formatUptime(line.ms))
          lastSeq.current = line.seq
        }
        setFw(d)
        if (!online) addDebugEntry('ui', 'Board back online')
        setOnline(true)
      } catch {
        if (cancelled) return
        if (online) addDebugEntry('ui', 'Board not answering /debug')
        setOnline(false)
      }
    }
    poll()
    const iv = setInterval(poll, POLL_MS)
    return () => {
      cancelled = true
      clearInterval(iv)
    }
  }, [online, open])

  // Keep the newest line in view while the drawer is open.
  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [entries, open])

  const m = fw?.motion

  return (
    <>
      <div className="fixed bottom-3 right-3 z-40 flex items-center gap-2">
        {actions}
        <button
          onClick={() => setOpen((o) => !o)}
          className={`rounded-full px-3 py-1.5 text-xs font-mono border ${
            !open || online ? 'bg-well border-line text-ink' : 'bg-caution border-caution text-marker-ink'
          }`}
        >
          {open ? 'Close debug' : 'Debug'}
        </button>
      </div>
      {open && (
        <div className="fixed inset-x-0 bottom-0 z-30 h-[45vh] bg-wall/95 border-t border-line flex flex-col font-mono text-xs text-ink">
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 border-b border-line">
            <span className={online ? 'text-ok' : 'text-caution'}>{online ? 'online' : 'offline'}</span>
            {fw && (
              <>
                <span>phase {fw.phase}</span>
                <span>up {formatUptime(fw.uptimeMs)}</span>
                <span>heap {Math.round(fw.freeHeap / 1024)} KB</span>
              </>
            )}
            <button onClick={clearDebugEntries} className="ml-auto mr-24 text-muted hover:text-ink">
              clear
            </button>
          </div>
          {m && (
            <div className="grid grid-cols-[auto_1fr_1fr] gap-x-4 px-3 py-2 border-b border-line">
              <span />
              <span className="text-muted">left</span>
              <span className="text-muted">right</span>
              <span className="text-muted">pos</span>
              <span>{m.leftPos}</span>
              <span>{m.rightPos}</span>
              <span className="text-muted">target</span>
              <span>{m.leftTarget}</span>
              <span>{m.rightTarget}</span>
              <span className="text-muted">speed</span>
              <span>{Math.round(m.leftSpeed)}</span>
              <span>{Math.round(m.rightSpeed)}</span>
              <span className="text-muted">state</span>
              <span className="col-span-2">
                {m.moving ? 'moving' : 'idle'} · {m.homed ? 'homed' : 'not homed'} · x {m.x.toFixed(1)} y{' '}
                {m.y.toFixed(1)}
              </span>
            </div>
          )}
          <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-2 space-y-0.5">
            {entries.map((e) => (
              <div key={e.id} className="whitespace-pre-wrap break-words">
                <span className="text-muted">{e.time}</span>{' '}
                <span className={e.source === 'fw' ? 'text-marker' : 'text-warn'}>{e.source}</span> {e.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
