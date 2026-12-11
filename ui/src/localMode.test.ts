import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLocalMockState,
  disableMockMode,
  doneWithPhase,
  enableMockMode,
  getState,
  goBack,
  setPulleyDiameter,
  setTopDistance,
} from './api'
import { loadPlaces, newPlace, savePlaces } from './places'

function installMemoryStorage() {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
  })
}

describe('local mode (no bot)', () => {
  beforeEach(() => {
    installMemoryStorage()
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('fetch must not be called in local mode'))))
    enableMockMode(createLocalMockState())
  })

  afterEach(() => {
    disableMockMode()
    vi.unstubAllGlobals()
  })

  it('recomputes safeWidth/homeX and persists virtual wall geometry without hitting the network', async () => {
    const initial = await getState()
    expect(initial.phase).toBe('SvgSelect')
    expect(initial.topDistance).toBe(1667)
    expect(initial.safeWidth).toBe(1000.2)

    const updated = await setTopDistance(2000)
    expect(updated.topDistance).toBe(2000)
    expect(updated.safeWidth).toBe(1200)
    expect(updated.homeX).toBe(600)

    await setPulleyDiameter(12.5)
    const reloaded = createLocalMockState()
    expect(reloaded.topDistance).toBe(2000)
    expect(reloaded.safeWidth).toBe(1200)
    expect(reloaded.pulleyDiameter).toBe(12.5)

    expect((await goBack('distance')).phase).toBe('SetTopDistance')
    expect((await doneWithPhase()).phase).toBe('SvgSelect')
  })

  it('stores and loads wall places (including wall colors and paper settings) in localStorage', async () => {
    expect(await loadPlaces()).toEqual([])
    const wall = newPlace('Studio wall', 2000, '#f4efe6', {
      widthMm: 558.8,
      heightMm: 711.2,
      marginMm: 15,
      topOffsetMm: 0,
    })
    await savePlaces([wall])
    const loaded = await loadPlaces()
    expect(loaded).toHaveLength(1)
    expect(loaded[0].name).toBe('Studio wall')
    expect(loaded[0].wallColor).toBe('#f4efe6')
    expect(loaded[0].paper?.widthMm).toBe(558.8)
  })
})
