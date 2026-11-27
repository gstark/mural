// Watches the connection between this page and the board.
//
// Every answer from the board proves the connection: the API calls report theirs with noteAlive().
// When nothing answered for PING_INTERVAL_MS, the monitor asks GET /ping. Any HTTP answer counts,
// also the 404 of a firmware without /ping, because only a reachable board can send one. After
// FAILURES_BEFORE_OFFLINE pings with no answer the status is 'offline', and the page covers itself
// (ConnectionLostOverlay). The monitor then asks again every RETRY_INTERVAL_MS.
//
// During a drawing the board sends its status about twice each second (drawingStatus.ts). Each
// status reports here too, so the monitor does not ping then.
//
// `resync` goes up when the board comes back, and when its uptime shows a restart. The page then
// reads the board state again, because the board can be at another step.

import { useSyncExternalStore } from 'react'

/** demo: the dev server runs with no board, so there is nothing to watch. */
export type ConnectionStatus = 'connecting' | 'online' | 'offline' | 'demo'

const PING_INTERVAL_MS = 3000
const RETRY_INTERVAL_MS = 2000
const PING_TIMEOUT_MS = 4000
// A timeout that runs this much after its time means that the page was busy, not that the board is gone.
const PING_TIMER_LATE_MS = 500
const FAILURES_BEFORE_OFFLINE = 2
// After the board said that it restarts: ask this often, and stop waiting after this time.
const RESTART_PING_INTERVAL_MS = 1000
const RESTART_WAIT_MS = 60000

let status: ConnectionStatus = 'connecting'
let resync = 0
let checking = false
let lastSeen: number | null = null

let running = false
let failures = 0
let lastUptime: { ms: number; at: number } | null = null
let restartExpectedSince: number | null = null
let pinging = false
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function emit() {
  for (const l of listeners) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(subscribe, () => status)
}

/** Goes up each time the page must read the board state again. */
export function useConnectionResync(): number {
  return useSyncExternalStore(subscribe, () => resync)
}

/** True while a ping waits for its answer. */
export function useConnectionChecking(): boolean {
  return useSyncExternalStore(subscribe, () => checking)
}

export function getConnectionStatus(): ConnectionStatus {
  return status
}

/** Time of the last answer from the board (Date.now()), or null before the first one. */
export function getLastSeen(): number | null {
  return lastSeen
}

/** Resolves at once with a connection, and without one when the board is back. */
export function whenConnected(): Promise<void> {
  if (status !== 'offline') return Promise.resolve()
  return new Promise((resolve) => {
    const unsubscribe = subscribe(() => {
      if (status === 'offline') return
      unsubscribe()
      resolve()
    })
  })
}

/** The board answered. Every API call reports this, so the monitor pings only when the page is quiet. */
export function noteAlive() {
  if (status === 'demo') return
  lastSeen = Date.now()
  failures = 0
  if (status === 'online') return
  if (status === 'offline') resync++
  status = 'online'
  emit()
}

/** A request got no answer. One failed request proves little, so ask the board now. */
export function reportTrouble() {
  checkConnectionNow()
}

/** Pings at once, for the "Try now" button and after a failed request. */
export function checkConnectionNow() {
  if (!running) return
  clearTimeout(timer)
  void tick(true)
}

/** The board said that it restarts now, at the end of a drawing. The monitor then asks more often,
 *  and an uptime that started after this moment means that the restart is done. */
export function expectRestart() {
  restartExpectedSince = Date.now()
  checkConnectionNow()
}

/** The dev server has no board: stop watching. */
export function setDemoMode() {
  stop()
  status = 'demo'
  emit()
}

export function startConnectionMonitor(): () => void {
  if (status === 'demo') return () => {}
  running = true
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', checkConnectionNow)
  window.addEventListener('offline', checkConnectionNow)
  // The page's first request reports the connection, so the first ping can wait.
  schedule(PING_INTERVAL_MS)
  return stop
}

function stop() {
  running = false
  clearTimeout(timer)
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('online', checkConnectionNow)
  window.removeEventListener('offline', checkConnectionNow)
}

function onVisibility() {
  if (!document.hidden) checkConnectionNow()
}

function schedule(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(() => void tick(false), ms)
}

function setChecking(on: boolean) {
  if (checking === on) return
  checking = on
  emit()
}

async function tick(force: boolean) {
  if (!running || pinging) return
  // A hidden tab does not ping: its timers are slow, and each ping is radio work on the board.
  // onVisibility starts the monitor again.
  if (document.hidden) return
  if (restartExpectedSince !== null && Date.now() - restartExpectedSince > RESTART_WAIT_MS) restartExpectedSince = null
  const quiet = lastSeen === null ? Infinity : Date.now() - lastSeen
  if (!force && restartExpectedSince === null && status === 'online' && quiet < PING_INTERVAL_MS) {
    schedule(PING_INTERVAL_MS - quiet)
    return
  }

  pinging = true
  setChecking(true)
  const answer = await ping()
  pinging = false
  if (!running) return

  if (answer.alive) {
    // The uptime of the board must grow with the clock of this page. PING_TIMEOUT_MS covers the
    // difference in the delay of 2 answers.
    const now = Date.now()
    let restarted = false
    if (answer.uptime !== null) {
      if (lastUptime !== null && answer.uptime < lastUptime.ms + (now - lastUptime.at) - PING_TIMEOUT_MS) restarted = true
      // The board started after it said that it restarts.
      if (restartExpectedSince !== null && answer.uptime < now - restartExpectedSince + PING_TIMEOUT_MS) restarted = true
      lastUptime = { ms: answer.uptime, at: now }
    }
    if (restarted) restartExpectedSince = null
    // A restart between 2 pings: the status stays 'online', but the board is at another step.
    if (restarted && status === 'online') {
      resync++
      emit()
    }
    noteAlive()
  } else {
    failures++
    if (failures >= FAILURES_BEFORE_OFFLINE && status !== 'offline') {
      status = 'offline'
      emit()
    }
  }
  setChecking(false)
  schedule(
    restartExpectedSince !== null ? RESTART_PING_INTERVAL_MS : status === 'online' ? PING_INTERVAL_MS : RETRY_INTERVAL_MS,
  )
}

/** uptime: the board's milliseconds since its start, when the firmware has /ping. */
async function ping(): Promise<{ alive: boolean; uptime: number | null }> {
  const abort = new AbortController()
  // A page that is busy (a large drawing in the preview) runs this timer late, and the answer of
  // the board waits behind the same work. An abort then reports a board that answered in time as
  // gone. So a late timer proves nothing: it gives the answer one more timeout to arrive.
  let due = performance.now() + PING_TIMEOUT_MS
  const onTimeout = () => {
    if (performance.now() - due > PING_TIMER_LATE_MS) {
      due = performance.now() + PING_TIMEOUT_MS
      timeout = setTimeout(onTimeout, PING_TIMEOUT_MS)
    } else {
      abort.abort()
    }
  }
  let timeout = setTimeout(onTimeout, PING_TIMEOUT_MS)
  try {
    const res = await fetch('/ping', { cache: 'no-store', signal: abort.signal })
    const text = await res.text()
    const uptime = res.ok && /^\d+$/.test(text.trim()) ? Number(text) : null
    return { alive: true, uptime }
  } catch {
    return { alive: false, uptime: null }
  } finally {
    clearTimeout(timeout)
  }
}
