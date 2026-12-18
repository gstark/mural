import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { disableMockMode, enableMockMode } from './api'
import {
  deleteLibraryEntry,
  fetchLibrarySource,
  hasMatchingCachedCommands,
  libraryFileUrl,
  listLibrary,
  renameLibraryEntry,
  saveToLibrary,
  selectLibraryCommands,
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

  it('caches and selects commands when wall width matches, and invalidates on width change', async () => {
    enableMockMode({
      phase: 'SvgSelect',
      topDistance: 1219,
      safeWidth: 731.4,
      homeX: 365.7,
      homeY: 350,
      safeXFraction: 0.2,
      safeYFraction: 0.25,
      homed: true,
    })

    const png = new File(['png-bytes'], 'tower.png', { type: 'image/png' })
    const saved = await saveToLibrary(
      png,
      'raster',
      [1, 0, 0, 1, 0, 0],
      { save: true, previewDataUrl: null, rendererId: 'finiteCurve', params: { resolution: 73 }, penWidthMm: 0.5 },
      null,
      { commandsSafeWidth: 731.4, commands: 'd10\nh10\np0\n0 0\np1\n10 0\np0' },
    )

    expect(saved.penWidthMm).toBe(0.5)
    expect(hasMatchingCachedCommands(saved, 731.4, false)).toBe(true)
    expect(hasMatchingCachedCommands(saved, 731.6, false)).toBe(true)
    expect(hasMatchingCachedCommands(saved, 900, false)).toBe(false)
    expect(hasMatchingCachedCommands(saved, 731.4, true)).toBe(false)

    const nextState = await selectLibraryCommands(saved)
    expect(nextState.phase).toBe('PenCalibration')

    // Updating an existing entry with skipSource keeps its source file while refreshing commandsSafeWidth
    const updated = await saveToLibrary(
      null,
      saved.type,
      saved.transform,
      { save: true, previewDataUrl: null, rendererId: saved.rendererId, params: saved.params, penWidthMm: saved.penWidthMm },
      saved,
      { commandsSafeWidth: 900, skipSource: true, commands: 'd20\nh20\np0\n0 0\np1\n20 0\np0' },
    )
    expect(updated.commandsSafeWidth).toBe(900)
    expect(updated.penWidthMm).toBe(0.5)
    expect(await (await fetchLibrarySource(updated)).text()).toBe('png-bytes')

    await deleteLibraryEntry(updated)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('appends a stable version query parameter to /lib/ URLs for immutable HTTP caching', () => {
    disableMockMode()
    const baseMeta = {
      id: 'a1b2c3d4',
      name: 'Cat',
      created: '2026-12-18T00:00:00.000Z',
      type: 'svg' as const,
      source: 'source.svg',
      rendererId: 'pathTracing',
      params: {},
      transform: [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number],
    }

    // Legacy entries without thumbVersion fall back to created timestamp.
    expect(libraryFileUrl(baseMeta, 'thumb.png')).toBe(
      '/lib/a1b2c3d4/thumb.png?v=2026-12-18T00%3A00%3A00.000Z',
    )
    expect(libraryFileUrl(baseMeta, 'source.svg')).toBe(
      '/lib/a1b2c3d4/source.svg?v=2026-12-18T00%3A00%3A00.000Z',
    )

    // Entries with thumbVersion use the version token so edits bust immutable caches.
    const withVersion = { ...baseMeta, thumbVersion: '9f8e7d6c' }
    expect(libraryFileUrl(withVersion, 'thumb.png')).toBe('/lib/a1b2c3d4/thumb.png?v=9f8e7d6c')
    expect(libraryFileUrl(withVersion, 'meta.json')).toBe('/lib/a1b2c3d4/meta.json')
  })
})
