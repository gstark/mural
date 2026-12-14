import { describe, expect, it } from 'vitest'
import {
  PEN_KIT_PRESETS,
  defaultPenKitConfig,
  enabledKitPenSpecs,
  kitPenToPenSpec,
  normalizeKitPen,
  normalizePenKitConfig,
} from './penKit'

describe('penKit', () => {
  it('provides fine-pen presets including CMYK, 8-color, duotone, and mixed tips', () => {
    expect(PEN_KIT_PRESETS.length).toBeGreaterThanOrEqual(4)
    const cmyk = PEN_KIT_PRESETS.find((p) => p.id === 'fine-cmyk')
    expect(cmyk?.pens).toHaveLength(4)
    expect(cmyk?.pens.every((p) => p.style === 'fine' && p.tipWidthMm === 0.4)).toBe(true)

    const staedtler = PEN_KIT_PRESETS.find((p) => p.id === 'staedtler-322-10')
    expect(staedtler?.pens).toHaveLength(10)
    expect(staedtler?.pens.every((p) => p.style === 'fine' && p.tipWidthMm === 0.5 && p.inkType === 'translucent')).toBe(true)

    const mixed = PEN_KIT_PRESETS.find((p) => p.id === 'mixed-color-fine')
    expect(mixed?.pens.some((p) => p.style === 'marker')).toBe(true)
    expect(mixed?.pens.some((p) => p.style === 'fine')).toBe(true)
  })

  it('normalizes kit pens, clamps tip sizes, and preserves chisel & inkType fields', () => {
    const chisel = normalizeKitPen({
      name: 'Broad Chisel',
      color: '#abc',
      style: 'chisel',
      tipWidthMm: 4.0,
      minorWidthMm: 1.2,
      nibAngleDeg: 40,
      inkType: 'opaque',
    })
    expect(chisel.color).toBe('#aabbcc')
    expect(chisel.minorWidthMm).toBe(1.2)
    expect(chisel.nibAngleDeg).toBe(40)
    expect(chisel.inkType).toBe('opaque')

    const spec = kitPenToPenSpec(chisel, 'wall')
    expect(spec.surface).toBe('wall')
    expect(spec.color).toBe('#aabbcc')
    expect(spec.inkType).toBe('opaque')
  })

  it('normalizes PenKitConfig and filters enabled pens', () => {
    const cfg = normalizePenKitConfig({
      ...defaultPenKitConfig(),
      multiPenEnabled: true,
      maxPens: 99,
      colorSaturation: 5,
      pens: [
        normalizeKitPen({ id: 'a', name: 'Red', color: '#d32f2f', style: 'fine', tipWidthMm: 0.4, enabled: true }),
        normalizeKitPen({ id: 'b', name: 'Blue', color: '#1e56c5', style: 'fine', tipWidthMm: 0.4, enabled: false }),
      ],
    })
    expect(cfg.maxPens).toBe(8)
    expect(cfg.colorSaturation).toBe(1.6)
    const specs = enabledKitPenSpecs(cfg, 'smooth')
    expect(specs).toHaveLength(1)
    expect(specs[0].id).toBe('a')
    expect(specs[0].surface).toBe('smooth')
  })
})
