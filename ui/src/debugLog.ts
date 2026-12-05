// Debug log shared by the whole UI: firmware lines (from GET /debug) and the UI's own API calls.
// Every entry is also printed to the browser console with a "[mural fw]" or "[mural ui]" prefix.

export interface DebugEntry {
  id: number
  time: string
  source: 'fw' | 'ui'
  text: string
}

export interface MotionSnapshot {
  moving: boolean
  homed: boolean
  x: number
  y: number
  leftPos: number
  leftTarget: number
  leftSpeed: number
  rightPos: number
  rightTarget: number
  rightSpeed: number
}

export interface FirmwareDebug {
  uptimeMs: number
  phase: string
  freeHeap: number
  motion: MotionSnapshot
  lines: { seq: number; ms: number; msg: string }[]
}

const MAX_ENTRIES = 500
let entries: DebugEntry[] = []
let nextId = 1
const listeners = new Set<() => void>()

function notify() {
  for (const l of listeners) l()
}

export function addDebugEntry(source: DebugEntry['source'], text: string, time?: string) {
  const stamp = time ?? new Date().toLocaleTimeString()
  entries = [...entries.slice(-(MAX_ENTRIES - 1)), { id: nextId++, time: stamp, source, text }]
  console.log(`[mural ${source}] ${stamp} ${text}`)
  notify()
}

export function clearDebugEntries() {
  entries = []
  notify()
}

export function getDebugEntries(): DebugEntry[] {
  return entries
}

export function subscribeDebug(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function formatUptime(ms: number): string {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}
