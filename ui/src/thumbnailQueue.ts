// Bounded loader for library thumbnails.
//
// Browsers open up to 6 concurrent HTTP/1.1 connections per host. On a cold cache, a grid of
// raw <img src="/lib/..."> elements saturates all 6 slots and stalls button POSTs, navigation,
// and /ping. Fetching thumbnails through a small concurrency queue keeps browser sockets free,
// honors standard HTTP caching (immutable / ETag 304), retries 503 Retry-After responses, and
// aborts queued or in-flight loads as soon as the user navigates away.

export interface ThumbnailQueueOptions {
  maxConcurrent?: number
  maxRetries?: number
  maxCacheEntries?: number
  fetchImpl?: typeof fetch
  createObjectURL?: (blob: Blob) => string
  revokeObjectURL?: (url: string) => void
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

interface PendingEntry {
  url: string
  controller: AbortController
  waiters: number
  promise: Promise<string>
  started: boolean
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 1000
  const seconds = Number(header.trim())
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(5000, Math.max(200, Math.round(seconds * 1000)))
  }
  return 1000
}

export function createThumbnailQueue(options: ThumbnailQueueOptions = {}) {
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 2)
  const maxRetries = Math.max(0, options.maxRetries ?? 2)
  const maxCacheEntries = Math.max(1, options.maxCacheEntries ?? 100)
  const fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const createObjectURL = options.createObjectURL ?? ((blob: Blob) => URL.createObjectURL(blob))
  const revokeObjectURL = options.revokeObjectURL ?? ((url: string) => URL.revokeObjectURL(url))
  const sleep = options.sleep ?? defaultSleep

  const resolvedCache = new Map<string, string>()
  const inflight = new Map<string, PendingEntry>()
  const waitingQueue: PendingEntry[] = []
  let activeCount = 0

  function rememberObjectUrl(key: string, objectUrl: string) {
    if (resolvedCache.has(key)) {
      resolvedCache.delete(key)
    } else if (resolvedCache.size >= maxCacheEntries) {
      const oldestKey = resolvedCache.keys().next().value
      if (oldestKey !== undefined) {
        const oldestUrl = resolvedCache.get(oldestKey)
        resolvedCache.delete(oldestKey)
        if (oldestUrl) revokeObjectURL(oldestUrl)
      }
    }
    resolvedCache.set(key, objectUrl)
  }

  function pump() {
    while (activeCount < maxConcurrent && waitingQueue.length > 0) {
      const entry = waitingQueue.shift()!
      if (entry.controller.signal.aborted || entry.waiters <= 0) {
        inflight.delete(entry.url)
        continue
      }
      entry.started = true
      activeCount++
      void runEntry(entry)
    }
  }

  async function runEntry(entry: PendingEntry) {
    try {
      for (let attempt = 0; ; attempt++) {
        if (entry.controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError')
        }
        const res = await fetchImpl(entry.url, { signal: entry.controller.signal })
        if (res.status === 503 && attempt < maxRetries) {
          const waitMs = parseRetryAfterMs(res.headers.get('Retry-After'))
          await sleep(waitMs, entry.controller.signal)
          continue
        }
        if (!res.ok) {
          throw new Error(`Thumbnail fetch failed (${res.status})`)
        }
        const blob = await res.blob()
        if (entry.controller.signal.aborted) {
          throw new DOMException('Aborted', 'AbortError')
        }
        const objectUrl = createObjectURL(blob)
        rememberObjectUrl(entry.url, objectUrl)
        entryResolveMap.get(entry)?.(objectUrl)
        return
      }
    } catch (err) {
      entryRejectMap.get(entry)?.(err)
    } finally {
      entryResolveMap.delete(entry)
      entryRejectMap.delete(entry)
      inflight.delete(entry.url)
      activeCount--
      pump()
    }
  }

  const entryResolveMap = new WeakMap<PendingEntry, (url: string) => void>()
  const entryRejectMap = new WeakMap<PendingEntry, (err: unknown) => void>()

  function load(url: string, signal?: AbortSignal): Promise<string> {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) {
      return Promise.resolve(url)
    }
    const cached = resolvedCache.get(url)
    if (cached) {
      // Refresh LRU order
      resolvedCache.delete(url)
      resolvedCache.set(url, cached)
      return Promise.resolve(cached)
    }
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'))
    }

    let entry = inflight.get(url)
    if (!entry) {
      const controller = new AbortController()
      let resolveEntry!: (url: string) => void
      let rejectEntry!: (err: unknown) => void
      const promise = new Promise<string>((resolve, reject) => {
        resolveEntry = resolve
        rejectEntry = reject
      })
      // Avoid unhandled rejection if all waiters abort before completion.
      promise.catch(() => {})
      entry = { url, controller, waiters: 0, promise, started: false }
      entryResolveMap.set(entry, resolveEntry)
      entryRejectMap.set(entry, rejectEntry)
      inflight.set(url, entry)
      waitingQueue.push(entry)
    }

    entry.waiters++
    const currentEntry = entry
    pump()

    return new Promise<string>((resolve, reject) => {
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        currentEntry.waiters--
        if (currentEntry.waiters <= 0) {
          currentEntry.controller.abort()
          if (!currentEntry.started) {
            const idx = waitingQueue.indexOf(currentEntry)
            if (idx >= 0) waitingQueue.splice(idx, 1)
            inflight.delete(currentEntry.url)
          }
        }
        reject(new DOMException('Aborted', 'AbortError'))
      }

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      currentEntry.promise.then(
        (objectUrl) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          currentEntry.waiters--
          resolve(objectUrl)
        },
        (err) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          currentEntry.waiters--
          reject(err)
        },
      )
    })
  }

  function getCached(url: string): string | null {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return url
    return resolvedCache.get(url) ?? null
  }

  function clear() {
    for (const entry of inflight.values()) {
      entry.controller.abort()
    }
    inflight.clear()
    waitingQueue.length = 0
    for (const objectUrl of resolvedCache.values()) {
      revokeObjectURL(objectUrl)
    }
    resolvedCache.clear()
  }

  return { load, getCached, clear }
}

export const thumbnailQueue = createThumbnailQueue()
