import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableMockMode } from './api'
import {
  deleteLibraryEntry,
  fetchLibrarySource,
  libraryFileUrl,
  listLibrary,
  renameLibraryEntry,
  saveToLibrary,
} from './library'

describe('library in mock/demo mode', () => {
  const fetchSpy = vi.fn()

  beforeEach(() => {
    enableMockMode({
      phase: 'SvgSelect',
      topDistance: 1667,
      safeWidth: 1000,
      homeX: 500,
      homeY: 0,
      safeXFraction: 0.2,
      safeYFraction: 0.25,
    })
    fetchSpy.mockReset()
    vi.stubGlobal('fetch', fetchSpy)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists, saves, renames, reads, and deletes entries in memory without hitting the network', async () => {
    expect(await listLibrary()).toEqual([])

    const svg = new File(['<svg/>'], 'square.svg', { type: 'image/svg+xml' })
    const saved = await saveToLibrary(svg, 'svg', [1, 0, 0, 1, 0, 0], {
      save: true,
      previewDataUrl: null,
      rendererId: 'pathTracing',
      params: {},
    })

    expect(saved.name).toBe('square')
    expect(saved.source).toBe('source.svg')
    expect(libraryFileUrl(saved, saved.source)).toMatch(/^blob:/)

    const listed = await listLibrary()
    expect(listed.map((e) => e.id)).toEqual([saved.id])

    await renameLibraryEntry(saved, 'Calibration square')
    expect((await listLibrary())[0]?.name).toBe('Calibration square')

    const loaded = await fetchLibrarySource({ ...saved, name: 'Calibration square' })
    expect(loaded.name).toBe('Calibration square.svg')
    expect(await loaded.text()).toBe('<svg/>')

    await deleteLibraryEntry(saved)
    expect(await listLibrary()).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
