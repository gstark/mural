import { describe, expect, it, vi } from 'vitest'
import { createThumbnailQueue } from './thumbnailQueue'

interface DeferredFetch {
  url: string
  signal: AbortSignal
  resolve: (res: Response) => void
  reject: (err: unknown) => void
}

function createMockFetcher() {
  const pending: DeferredFetch[] = []
  let active = 0
  let maxActive = 0

  const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const signal = init?.signal as AbortSignal
    active++
    maxActive = Math.max(maxActive, active)
    return new Promise<Response>((resolve, reject) => {
      const entry: DeferredFetch = {
        url,
        signal,
        resolve: (res) => {
          active--
          resolve(res)
        },
        reject: (err) => {
          active--
          reject(err)
        },
      }
      signal.addEventListener(
        'abort',
        () => {
          const idx = pending.indexOf(entry)
          if (idx >= 0) {
            pending.splice(idx, 1)
            active--
            reject(new DOMException('Aborted', 'AbortError'))
          }
        },
        { once: true },
      )
      pending.push(entry)
    })
  })

  return {
    fetchImpl,
    pending,
    getActive: () => active,
    getMaxActive: () => maxActive,
  }
}

describe('thumbnailQueue', () => {
  it('caps concurrent thumbnail fetches and caches resolved object URLs', async () => {
    const fetcher = createMockFetcher()
    let nextBlobId = 1
    const queue = createThumbnailQueue({
      maxConcurrent: 2,
      fetchImpl: fetcher.fetchImpl,
      createObjectURL: () => `blob:thumb-${nextBlobId++}`,
      revokeObjectURL: vi.fn(),
    })

    const p1 = queue.load('/lib/0001/thumb.png?v=1')
    const p2 = queue.load('/lib/0002/thumb.png?v=1')
    const p3 = queue.load('/lib/0003/thumb.png?v=1')
    const p4 = queue.load('/lib/0004/thumb.png?v=1')

    expect(fetcher.pending.map((p) => p.url)).toEqual([
      '/lib/0001/thumb.png?v=1',
      '/lib/0002/thumb.png?v=1',
    ])
    expect(fetcher.getMaxActive()).toBe(2)

    fetcher.pending.shift()!.resolve(new Response(new Blob(['img1'])))
    expect(await p1).toBe('blob:thumb-1')
    await Promise.resolve()

    expect(fetcher.pending.map((p) => p.url)).toEqual([
      '/lib/0002/thumb.png?v=1',
      '/lib/0003/thumb.png?v=1',
    ])

    fetcher.pending.shift()!.resolve(new Response(new Blob(['img2'])))
    expect(await p2).toBe('blob:thumb-2')
    await Promise.resolve()

    fetcher.pending.shift()!.resolve(new Response(new Blob(['img3'])))
    fetcher.pending.shift()!.resolve(new Response(new Blob(['img4'])))
    expect(await p3).toBe('blob:thumb-3')
    expect(await p4).toBe('blob:thumb-4')
    expect(fetcher.getMaxActive()).toBe(2)

    // Subsequent load hits memory cache without another network request.
    expect(await queue.load('/lib/0001/thumb.png?v=1')).toBe('blob:thumb-1')
    expect(fetcher.fetchImpl).toHaveBeenCalledTimes(4)
  })

  it('aborts queued and in-flight requests when navigating away', async () => {
    const fetcher = createMockFetcher()
    const queue = createThumbnailQueue({
      maxConcurrent: 2,
      fetchImpl: fetcher.fetchImpl,
      createObjectURL: () => 'blob:ok',
      revokeObjectURL: vi.fn(),
    })

    const ac = new AbortController()
    const p1 = queue.load('/lib/0001/thumb.png?v=1', ac.signal)
    const p2 = queue.load('/lib/0002/thumb.png?v=1', ac.signal)
    const p3 = queue.load('/lib/0003/thumb.png?v=1', ac.signal)

    expect(fetcher.pending).toHaveLength(2)
    ac.abort()

    await expect(p1).rejects.toThrow()
    await expect(p2).rejects.toThrow()
    await expect(p3).rejects.toThrow()
    expect(fetcher.getActive()).toBe(0)
    // p3 was never even sent to fetch
    expect(fetcher.fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('retries 503 responses honoring Retry-After', async () => {
    const sleep = vi.fn(() => Promise.resolve())
    let attempts = 0
    const fetchImpl = vi.fn(async () => {
      attempts++
      if (attempts === 1) {
        return new Response('Busy', { status: 503, headers: { 'Retry-After': '1' } })
      }
      return new Response(new Blob(['ok']), { status: 200 })
    })

    const queue = createThumbnailQueue({
      maxConcurrent: 2,
      maxRetries: 2,
      fetchImpl,
      createObjectURL: () => 'blob:retried',
      revokeObjectURL: vi.fn(),
      sleep,
    })

    const url = await queue.load('/lib/0001/thumb.png?v=1')
    expect(url).toBe('blob:retried')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(1000, expect.any(AbortSignal))
  })
})
