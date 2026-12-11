import { beforeEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_PEN_WIDTH_MM,
  MAX_PEN_WIDTH_MM,
  MIN_PEN_WIDTH_MM,
  PEN_SPEC_STORAGE_KEY,
  PEN_WIDTH_STORAGE_KEY,
  clampPenWidth,
  formatPenSpec,
  formatPenWidth,
  loadSavedPenSpec,
  loadSavedPenWidth,
  normalizePenSpec,
  savePenSpec,
  savePenWidth,
} from './penWidth'

describe('penWidth', () => {
  const store = new Map<string, string>()

  beforeEach(() => {
    store.clear()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      },
    })
  })

  it('clamps and snaps pen tip sizes to the supported range', () => {
    expect(clampPenWidth(0.5)).toBe(0.5)
    expect(clampPenWidth(0.05)).toBe(MIN_PEN_WIDTH_MM)
    expect(clampPenWidth(8)).toBe(MAX_PEN_WIDTH_MM)
    expect(clampPenWidth(0.54)).toBe(0.5)
    expect(clampPenWidth(0.56)).toBe(0.6)
    expect(clampPenWidth(Number.NaN)).toBe(DEFAULT_PEN_WIDTH_MM)
  })

  it('loads default when unset and round-trips saved pen tip sizes', () => {
    expect(loadSavedPenWidth()).toBe(DEFAULT_PEN_WIDTH_MM)

    savePenWidth(0.5)
    expect(store.get(PEN_WIDTH_STORAGE_KEY)).toBe('0.5')
    expect(loadSavedPenWidth()).toBe(0.5)

    store.set(PEN_WIDTH_STORAGE_KEY, 'not-a-number')
    expect(loadSavedPenWidth()).toBe(DEFAULT_PEN_WIDTH_MM)
  })

  it('formats pen width cleanly with one decimal place', () => {
    expect(formatPenWidth(0.5)).toBe('0.5 mm')
    expect(formatPenWidth(1)).toBe('1.0 mm')
    expect(formatPenWidth(1.5)).toBe('1.5 mm')
  })

  it('normalizes, saves, loads, and formats full PenSpec including chisel and legacy widths', () => {
    // Legacy width-only storage infers pen style cleanly.
    savePenWidth(0.3)
    expect(loadSavedPenSpec()).toEqual({ style: 'fine', tipWidthMm: 0.3, surface: 'paper' })

    const chisel = normalizePenSpec({ style: 'chisel', tipWidthMm: 4.0, minorWidthMm: 1.2, nibAngleDeg: 30, surface: 'wall' })
    savePenSpec(chisel)
    expect(store.get(PEN_SPEC_STORAGE_KEY)).toBeTruthy()
    expect(loadSavedPenSpec()).toEqual(chisel)
    expect(formatPenSpec(chisel)).toBe('4.0×1.2 mm Chisel')
    expect(formatPenSpec({ style: 'marker', tipWidthMm: 1.5, surface: 'paper' })).toBe('1.5 mm Marker')
    expect(formatPenSpec(undefined, 0.5)).toBe('0.5 mm Fine point')
  })
})
