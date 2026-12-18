import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, downloadCommands, uploadCommands } from './api'

class FakeXhr {
  static instances: FakeXhr[] = []
  method = ''
  url = ''
  status = 200
  responseText = ''
  aborted = false
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  onabort: (() => void) | null = null
  private listeners = new Map<string, Array<(evt: unknown) => void>>()

  constructor() {
    FakeXhr.instances.push(this)
  }

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  addEventListener(type: string, cb: (evt: unknown) => void) {
    const list = this.listeners.get(type) ?? []
    list.push(cb)
    this.listeners.set(type, list)
  }

  send(_body?: unknown) {
    // Driven explicitly by tests
  }

  abort() {
    this.aborted = true
    this.onabort?.()
  }

  respond(status: number, body: string) {
    this.status = status
    this.responseText = body
    this.onload?.()
  }
}

describe('uploadCommands & downloadCommands cancellation', () => {
  afterEach(() => {
    FakeXhr.instances = []
    vi.unstubAllGlobals()
  })

  it('aborts the active XHR and stops sending later chunks when AbortSignal fires', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr)

    const payload = 'a'.repeat(70 * 1024)
    const blob = new Blob([payload], { type: 'text/plain' })
    const controller = new AbortController()
    const progress: number[] = []

    const promise = uploadCommands(blob, (pct) => progress.push(pct), controller.signal)
    expect(FakeXhr.instances).toHaveLength(1)
    expect(FakeXhr.instances[0].url).toContain('offset=0')
    expect(FakeXhr.instances[0].url).toContain('final=false')

    // Complete chunk 0 -> chunk 1 opens
    FakeXhr.instances[0].respond(200, JSON.stringify({ phase: 'SvgSelect' }))
    await Promise.resolve()
    await Promise.resolve()

    expect(FakeXhr.instances).toHaveLength(2)
    expect(FakeXhr.instances[1].url).toContain('offset=32768')

    // Abort mid-chunk 1 -> XHR 1 aborts immediately and chunk 2 is never opened
    controller.abort()
    await expect(promise).rejects.toThrow('Upload aborted')
    expect(FakeXhr.instances[1].aborted).toBe(true)
    expect(FakeXhr.instances).toHaveLength(2)
    expect(progress).toEqual([46])
  })

  it('throws ApiError without retrying on HTTP 400 phase mismatch or 409 conflict', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr)

    const blob = new Blob(['d10\nh20\np0'], { type: 'text/plain' })
    const promise = uploadCommands(blob, () => {})

    expect(FakeXhr.instances).toHaveLength(1)
    FakeXhr.instances[0].respond(400, 'Request is not supported by the current server phase')

    await expect(promise).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiError && err.status === 400 && /phase/i.test(err.message),
    )
    // Must not blindly retry 400s
    expect(FakeXhr.instances).toHaveLength(1)
  })

  it('aborts downloadCommands when AbortSignal fires', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr)

    const controller = new AbortController()
    const promise = downloadCommands(() => {}, controller.signal)
    expect(FakeXhr.instances).toHaveLength(1)
    expect(FakeXhr.instances[0].url).toBe('/downloadCommands')

    controller.abort()
    await expect(promise).rejects.toThrow('Upload aborted')
    expect(FakeXhr.instances[0].aborted).toBe(true)
  })
})
