import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PEN_KIT_PRESETS,
  defaultPenKitConfig,
  enabledKitPenSpecs,
  formatPenLabel,
  kitPenToPenSpec,
  matchedPenKitPreset,
  matchedPenKitPresets,
  normalizeKitPen,
  normalizePenKitConfig,
  penKitLabel,
  penKitOriginLabel,
  previewPenKit,
  togglePenKitPreset,
} from './penKit'

describe('previewPenKit', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the local kit but disables it for saved single-pen drawings', () => {
    const saved = { ...defaultPenKitConfig(), multiPenEnabled: true, maxPens: 3 }
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(saved) })
    const local = previewPenKit(null)
    expect(local.multiPenEnabled).toBe(true)
    expect(previewPenKit({})).toEqual({ ...local, multiPenEnabled: false })
    expect(previewPenKit({ penKit: { ...saved, maxPens: 2 } })).toMatchObject({ multiPenEnabled: true, maxPens: 2 })
  })
})

describe('penKit', () => {
  it('provides fine-pen presets including CMYK, 8-color, duotone, and mixed tips', () => {
    expect(PEN_KIT_PRESETS.length).toBeGreaterThanOrEqual(4)
    const cmyk = PEN_KIT_PRESETS.find((p) => p.id === 'fine-cmyk')
    expect(cmyk?.pens).toHaveLength(4)
    expect(cmyk?.pens.every((p) => p.style === 'fine' && p.tipWidthMm === 0.4)).toBe(true)

    const staedtler = PEN_KIT_PRESETS.find((p) => p.id === 'staedtler-322-10')
    expect(staedtler?.pens).toHaveLength(10)
    expect(staedtler?.pens.every((p) => p.style === 'fine' && p.tipWidthMm === 0.5 && p.inkType === 'translucent')).toBe(true)

    const sharpieCreative = PEN_KIT_PRESETS.find((p) => p.id === 'sharpie-creative-2212829')
    expect(sharpieCreative?.pens).toHaveLength(12)
    expect(sharpieCreative?.pens.every((p) => p.style === 'marker' && p.tipWidthMm === 1.0 && p.inkType === 'opaque')).toBe(true)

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

  it('returns the matched starter kit name or a custom label when modified', () => {
    const def = defaultPenKitConfig()
    expect(matchedPenKitPreset(def)?.id).toBe('staedtler-322-10')
    expect(penKitLabel(def)).toBe('Staedtler 322 (10-Color 0.5mm)')

    // Matches legacy configs without presetId stored
    const legacy = { ...def, presetId: undefined }
    expect(penKitLabel(legacy)).toBe('Staedtler 322 (10-Color 0.5mm)')

    // Falls back to custom label when pens are customized
    const custom = { ...def, pens: def.pens.slice(0, 3) }
    expect(matchedPenKitPreset(custom)).toBeNull()
    expect(penKitLabel(custom)).toBe('Custom 3-pen kit')
  })

  it('toggles multiple starter kits on and off to combine pens across kits', () => {
    const start = defaultPenKitConfig()
    expect(matchedPenKitPresets(start).map((p) => p.id)).toEqual(['staedtler-322-10'])

    // Toggling off the only active kit is a no-op so the drawer never empties
    expect(togglePenKitPreset(start, 'staedtler-322-10').pens).toHaveLength(10)

    // Add Sharpie Creative alongside Staedtler 322
    const combined = togglePenKitPreset(start, 'sharpie-creative-2212829')
    expect(combined.pens).toHaveLength(22)
    expect(matchedPenKitPreset(combined)).toBeNull()
    expect(matchedPenKitPresets(combined).map((p) => p.id)).toEqual([
      'staedtler-322-10',
      'sharpie-creative-2212829',
    ])
    expect(combined.presetIds).toEqual(['staedtler-322-10', 'sharpie-creative-2212829'])
    expect(penKitLabel(combined)).toBe('Staedtler 322 + Sharpie Creative')

    // Adding a third kit switches label to kit count summary
    const threeKits = togglePenKitPreset(combined, 'fine-duotone')
    expect(threeKits.pens).toHaveLength(24)
    expect(penKitLabel(threeKits)).toBe('3 pen kits (24 pens)')

    // Removing Staedtler leaves Sharpie Creative + Sepia & Black
    const withoutStaedtler = togglePenKitPreset(threeKits, 'staedtler-322-10')
    expect(withoutStaedtler.pens).toHaveLength(14)
    expect(matchedPenKitPresets(withoutStaedtler).map((p) => p.id)).toEqual([
      'sharpie-creative-2212829',
      'fine-duotone',
    ])

    // Removing Sepia & Black returns to an exact single preset match
    const onlySharpie = togglePenKitPreset(withoutStaedtler, 'fine-duotone')
    expect(onlySharpie.pens).toHaveLength(12)
    expect(matchedPenKitPreset(onlySharpie)?.id).toBe('sharpie-creative-2212829')
    expect(penKitLabel(onlySharpie)).toBe('Sharpie Creative (12-Color 1.0mm)')
  })

  it('handles partial kit restoration, custom pens, and auto-selection when combining kits', () => {
    const duotonePreset = PEN_KIT_PRESETS.find((p) => p.id === 'fine-duotone')!
    const duotone = normalizePenKitConfig({
      multiPenEnabled: true,
      selectionMode: 'all',
      maxPens: 2,
      pens: duotonePreset.pens.map((p) => ({ ...p })),
    })

    // Adding a large auto-pick kit switches mode from 'all' to 'auto' and raises maxPens
    const expanded = togglePenKitPreset(duotone, 'sharpie-creative-2212829')
    expect(expanded.selectionMode).toBe('auto')
    expect(expanded.maxPens).toBe(4)
    expect(expanded.pens).toHaveLength(14)

    // Deleting one Sharpie pen marks Sharpie incomplete; re-toggling restores only the missing pen
    const missingOne = normalizePenKitConfig({
      ...expanded,
      pens: expanded.pens.filter((p) => p.id !== 'sc2212829-white'),
    })
    expect(matchedPenKitPresets(missingOne).map((p) => p.id)).toEqual(['fine-duotone'])
    expect(penKitLabel(missingOne)).toBe('Sepia + Black + 11 custom')

    const restored = togglePenKitPreset(missingOne, 'sharpie-creative-2212829')
    expect(restored.pens).toHaveLength(14)
    expect(new Set(restored.pens.map((p) => p.id)).size).toBe(14)
    expect(matchedPenKitPresets(restored).map((p) => p.id)).toEqual([
      'sharpie-creative-2212829',
      'fine-duotone',
    ])
  })

  it('resolves and formats the source pen kit name for preset, legacy, and custom pens', () => {
    const staedtlerYellow = PEN_KIT_PRESETS[0].pens[0]
    expect(staedtlerYellow.kitName).toBe('Staedtler 322')
    expect(kitPenToPenSpec(staedtlerYellow, 'paper').kitName).toBe('Staedtler 322')
    expect(formatPenLabel(staedtlerYellow)).toBe('Staedtler 322 · Yellow #1')

    // Legacy saved pen without kitName still resolves its kit from preset pen ID
    expect(penKitOriginLabel({ id: 'sc2212829-orange' })).toBe('Sharpie Creative')
    expect(
      formatPenLabel({ id: 'sc2212829-orange', name: 'Sharpie Orange', style: 'marker', tipWidthMm: 1.0 }),
    ).toBe('Sharpie Creative · Orange')

    // Custom pen without kitName uses plain name or Custom when requested
    const customPen = normalizeKitPen({ id: 'pen-custom-1', name: 'Micron 04 Blue', color: '#1e56c5' })
    expect(penKitOriginLabel(customPen)).toBeUndefined()
    expect(formatPenLabel(customPen)).toBe('Micron 04 Blue')
    expect(formatPenLabel(customPen, { fallbackCustom: true })).toBe('Custom · Micron 04 Blue')
  })
})
