import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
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

// Polls GET /debug, feeds firmware lines into the shared debug log, and shows the log plus a
// live motion snapshot in a drawer at the bottom of the screen.
export function DebugPanel() {
  const entries = useSyncExternalStore(subscribeDebug, getDebugEntries)
  const [open, setOpen] = useState(false)
  const [fw, setFw] = useState<FirmwareDebug | null>(null)
  const [online, setOnline] = useState(true)
  const lastSeq = useRef(0)
  const lastUptime = useRef(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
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
  }, [online])

  // Keep the newest line in view while the drawer is open.
  useEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [entries, open])

  const m = fw?.motion

  return (
    <>
      <button
        onClick={() => setOpen((o) => !o)}
        className={`fixed bottom-3 right-3 z-40 rounded-full px-3 py-1.5 text-xs font-mono border ${
          online ? 'bg-gray-800 border-gray-600 text-gray-300' : 'bg-red-900 border-red-600 text-red-200'
        }`}
      >
        {open ? 'Close debug' : online ? 'Debug' : 'Debug · offline'}
      </button>
      {open && (
        <div className="fixed inset-x-0 bottom-0 z-30 h-[45vh] bg-gray-950/95 border-t border-gray-700 flex flex-col font-mono text-xs text-gray-300">
          <div className="flex flex-wrap gap-x-4 gap-y-1 px-3 py-2 border-b border-gray-800">
            <span className={online ? 'text-emerald-400' : 'text-red-400'}>{online ? 'online' : 'offline'}</span>
            {fw && (
              <>
                <span>phase {fw.phase}</span>
                <span>up {formatUptime(fw.uptimeMs)}</span>
                <span>heap {Math.round(fw.freeHeap / 1024)} KB</span>
              </>
            )}
            <button onClick={clearDebugEntries} className="ml-auto mr-24 text-gray-400 hover:text-white">
              clear
            </button>
          </div>
          {m && (
            <div className="grid grid-cols-[auto_1fr_1fr] gap-x-4 px-3 py-2 border-b border-gray-800">
              <span />
              <span className="text-gray-500">left</span>
              <span className="text-gray-500">right</span>
              <span className="text-gray-500">pos</span>
              <span>{m.leftPos}</span>
              <span>{m.rightPos}</span>
              <span className="text-gray-500">target</span>
              <span>{m.leftTarget}</span>
              <span>{m.rightTarget}</span>
              <span className="text-gray-500">speed</span>
              <span>{Math.round(m.leftSpeed)}</span>
              <span>{Math.round(m.rightSpeed)}</span>
              <span className="text-gray-500">state</span>
              <span className="col-span-2">
                {m.moving ? 'moving' : 'idle'} · {m.homed ? 'homed' : 'not homed'} · x {m.x.toFixed(1)} y{' '}
                {m.y.toFixed(1)}
              </span>
            </div>
          )}
          <div ref={listRef} className="flex-1 overflow-y-auto px-3 py-2 space-y-0.5">
            {entries.map((e) => (
              <div key={e.id} className="whitespace-pre-wrap break-words">
                <span className="text-gray-500">{e.time}</span>{' '}
                <span className={e.source === 'fw' ? 'text-cyan-400' : 'text-amber-400'}>{e.source}</span> {e.text}
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
