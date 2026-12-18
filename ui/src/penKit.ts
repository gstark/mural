import {
  DEFAULT_INK_COLOR,
  clampPenWidth,
  normalizeHexColor,
  normalizePenSpec,
  type InkType,
  type PenSpec,
  type PenStyle,
  type SurfaceAbsorbency,
} from './penWidth'

export interface KitPen {
  id: string
  name: string
  color: string
  style: PenStyle
  tipWidthMm: number
  minorWidthMm?: number
  nibAngleDeg?: number
  inkType: InkType
  enabled: boolean
}

export interface PenKitConfig {
  /** Whether multi-pen / color mode is enabled for color-capable renderers. */
  multiPenEnabled: boolean
  /** 'auto' selects the best subset up to maxPens; 'all' uses every checked pen. */
  selectionMode: 'auto' | 'all'
  /** Maximum passes to auto-select (2..8). */
  maxPens: number
  /** Color saturation multiplier in OKLab (0.5..1.6). */
  colorSaturation: number
  /** Optional starter preset ID when the kit matches one of PEN_KIT_PRESETS. */
  presetId?: string
  /** User's available pen drawer. */
  pens: KitPen[]
}

export interface PenKitPreset {
  id: string
  label: string
  description: string
  maxPens: number
  selectionMode: 'auto' | 'all'
  pens: KitPen[]
}

export const PEN_KIT_STORAGE_KEY = 'muralPenKit_v1'

export const QUICK_INK_SWATCHES: ReadonlyArray<{ name: string; color: string }> = [
  { name: 'Black', color: '#181818' },
  { name: 'Warm Sepia', color: '#6b4423' },
  { name: 'Slate Gray', color: '#5c6670' },
  { name: 'Cyan', color: '#0093d0' },
  { name: 'Royal Blue', color: '#1e56c5' },
  { name: 'Teal', color: '#0d9488' },
  { name: 'Emerald', color: '#1b8a4b' },
  { name: 'Yellow', color: '#f5c400' },
  { name: 'Ochre', color: '#ca8a04' },
  { name: 'Orange', color: '#ea580c' },
  { name: 'Crimson', color: '#d32f2f' },
  { name: 'Magenta', color: '#d81b60' },
  { name: 'Violet', color: '#7c3aed' },
  { name: 'White Paint', color: '#f5f5f5' },
]

export const PEN_KIT_PRESETS: ReadonlyArray<PenKitPreset> = [
  {
    id: 'staedtler-322-10',
    label: 'Staedtler 322 (10-Color 0.5mm)',
    description: 'Staedtler 322-TB10A6 twin-tip 0.5 mm dye pens — auto-picks the best 4 for each image',
    maxPens: 4,
    selectionMode: 'auto',
    pens: [
      { id: 's322-yellow', name: 'Yellow #1', color: '#f4b61a', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-orange', name: 'Orange #4', color: '#f44e03', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-magenta', name: 'Magenta #20', color: '#e82f51', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-red', name: 'Red #2', color: '#f22500', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-blue', name: 'Navy Blue #3', color: '#01074a', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-aqua', name: 'Aqua #30', color: '#119fc3', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-lime', name: 'Lime Green #50', color: '#79c411', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-green', name: 'Green #5', color: '#066e28', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-brown', name: 'Dark Brown #73', color: '#541e05', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 's322-black', name: 'Black #9', color: '#181818', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
    ],
  },
  {
    id: 'sharpie-creative-2212829',
    label: 'Sharpie Creative (12-Color 1.0mm)',
    description: 'Sharpie 2212829 water-based acrylic fine-tip 1.0 mm opaque markers; auto-picks the best 4 for each image',
    maxPens: 4,
    selectionMode: 'auto',
    pens: [
      { id: 'sc2212829-red', name: 'Red', color: '#d23b41', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-orange', name: 'Orange', color: '#ff9252', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-yellow', name: 'Yellow', color: '#eecb00', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-green', name: 'Green', color: '#42df77', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-light-teal', name: 'Light Teal', color: '#5ed9d4', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-dark-teal', name: 'Dark Teal', color: '#00a4ae', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-blue', name: 'Blue', color: '#1c7eea', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-purple', name: 'Purple', color: '#7d5cbf', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-pink', name: 'Pink', color: '#ef91e0', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-white', name: 'White', color: '#f5f5f5', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-gray', name: 'Gray', color: '#a8bcc7', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
      { id: 'sc2212829-black', name: 'Black', color: '#191919', style: 'marker', tipWidthMm: 1.0, inkType: 'opaque', enabled: true },
    ],
  },
  {
    id: 'fine-cmyk',
    label: 'Fine CMYK + Black',
    description: '4× 0.4 mm translucent fineliners for full-color photographic engraving',
    maxPens: 4,
    selectionMode: 'all',
    pens: [
      { id: 'cmyk-c', name: 'Cyan 04', color: '#0093d0', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'cmyk-m', name: 'Magenta 04', color: '#d81b60', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'cmyk-y', name: 'Yellow 04', color: '#f5c400', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'cmyk-k', name: 'Black 04', color: '#181818', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
    ],
  },
  {
    id: 'fine-8color',
    label: 'Fine 8-Color Pack',
    description: 'Assorted 0.4 mm fineliners — auto-picks the best 4 for each image',
    maxPens: 4,
    selectionMode: 'auto',
    pens: [
      { id: 'f8-black', name: 'Black 04', color: '#181818', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-red', name: 'Crimson 04', color: '#d32f2f', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-blue', name: 'Royal Blue 04', color: '#1e56c5', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-cyan', name: 'Sky Cyan 04', color: '#0093d0', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-green', name: 'Emerald 04', color: '#1b8a4b', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-yellow', name: 'Yellow 04', color: '#f5c400', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-orange', name: 'Orange 04', color: '#ea580c', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
      { id: 'f8-sepia', name: 'Warm Sepia 04', color: '#6b4423', style: 'fine', tipWidthMm: 0.4, inkType: 'translucent', enabled: true },
    ],
  },
  {
    id: 'fine-duotone',
    label: 'Sepia + Black Fine',
    description: 'Classic two-plate copperplate etching (0.5 mm sepia + 0.3 mm black)',
    maxPens: 2,
    selectionMode: 'all',
    pens: [
      { id: 'duo-sepia', name: 'Warm Sepia 05', color: '#7a4924', style: 'fine', tipWidthMm: 0.5, inkType: 'translucent', enabled: true },
      { id: 'duo-black', name: 'Deep Black 03', color: '#181818', style: 'fine', tipWidthMm: 0.3, inkType: 'translucent', enabled: true },
    ],
  },
  {
    id: 'mixed-color-fine',
    label: 'Mixed Marker + Fine',
    description: 'Broad 1.5 mm color washes paired with a 0.3 mm black detail fineliner',
    maxPens: 4,
    selectionMode: 'all',
    pens: [
      { id: 'mix-c', name: 'Cyan Marker', color: '#0093d0', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', enabled: true },
      { id: 'mix-m', name: 'Magenta Marker', color: '#d81b60', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', enabled: true },
      { id: 'mix-y', name: 'Yellow Marker', color: '#f5c400', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', enabled: true },
      { id: 'mix-k', name: 'Black Detail 03', color: '#181818', style: 'fine', tipWidthMm: 0.3, inkType: 'translucent', enabled: true },
    ],
  },
  {
    id: 'mixed-mono-tips',
    label: 'Mixed Black Tips',
    description: '1.5 mm black marker for broad shadows + 0.3 mm fineliner for crisp detail',
    maxPens: 2,
    selectionMode: 'all',
    pens: [
      { id: 'mono-broad', name: 'Black Marker 1.5', color: '#181818', style: 'marker', tipWidthMm: 1.5, inkType: 'translucent', enabled: true },
      { id: 'mono-fine', name: 'Black Fine 03', color: '#181818', style: 'fine', tipWidthMm: 0.3, inkType: 'translucent', enabled: true },
    ],
  },
]

export function defaultPenKitConfig(): PenKitConfig {
  const preset = PEN_KIT_PRESETS[0]
  return {
    multiPenEnabled: false,
    selectionMode: preset.selectionMode,
    maxPens: preset.maxPens,
    colorSaturation: 1.05,
    presetId: preset.id,
    pens: preset.pens.map((p) => ({ ...p })),
  }
}

export function normalizeKitPen(input: Partial<KitPen>, fallbackId = 'pen-1'): KitPen {
  const spec = normalizePenSpec({
    id: input.id,
    name: input.name,
    style: input.style,
    tipWidthMm: input.tipWidthMm,
    minorWidthMm: input.minorWidthMm,
    nibAngleDeg: input.nibAngleDeg,
    color: input.color,
    inkType: input.inkType,
    surface: 'paper',
  }, 0.4)
  return {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : fallbackId,
    name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : `Pen ${spec.tipWidthMm.toFixed(1)}mm`,
    color: normalizeHexColor(input.color, DEFAULT_INK_COLOR),
    style: spec.style,
    tipWidthMm: clampPenWidth(spec.tipWidthMm),
    ...(spec.style === 'chisel'
      ? { minorWidthMm: spec.minorWidthMm, nibAngleDeg: spec.nibAngleDeg }
      : {}),
    inkType: input.inkType === 'opaque' ? 'opaque' : 'translucent',
    enabled: input.enabled !== false,
  }
}

export function normalizePenKitConfig(input?: Partial<PenKitConfig> | null): PenKitConfig {
  const fallback = defaultPenKitConfig()
  if (!input || typeof input !== 'object') return fallback
  const pens = Array.isArray(input.pens) && input.pens.length > 0
    ? input.pens.map((p, i) => normalizeKitPen(p, `pen-${i + 1}`))
    : fallback.pens
  const rawMax = Number(input.maxPens)
  const maxPens = Number.isFinite(rawMax) ? Math.max(1, Math.min(8, Math.round(rawMax))) : fallback.maxPens
  const rawSat = Number(input.colorSaturation)
  const colorSaturation = Number.isFinite(rawSat)
    ? Math.round(Math.max(0.5, Math.min(1.6, rawSat)) * 20) / 20
    : fallback.colorSaturation
  const matched = matchPresetByPens(pens, typeof input.presetId === 'string' ? input.presetId : undefined)
  return {
    multiPenEnabled: Boolean(input.multiPenEnabled),
    selectionMode: input.selectionMode === 'all' ? 'all' : 'auto',
    maxPens,
    colorSaturation,
    ...(matched ? { presetId: matched.id } : {}),
    pens,
  }
}

function pensMatchPreset(pens: KitPen[], preset: PenKitPreset): boolean {
  if (pens.length !== preset.pens.length) return false
  const ids = new Set(pens.map((p) => p.id))
  if (ids.size !== preset.pens.length) return false
  return preset.pens.every((p) => ids.has(p.id))
}

function matchPresetByPens(pens: KitPen[], preferredId?: string): PenKitPreset | null {
  if (preferredId) {
    const preferred = PEN_KIT_PRESETS.find((p) => p.id === preferredId)
    if (preferred && pensMatchPreset(pens, preferred)) return preferred
  }
  return PEN_KIT_PRESETS.find((p) => pensMatchPreset(pens, p)) ?? null
}

/** Returns the starter kit preset matching this config's pen drawer, or null if customized. */
export function matchedPenKitPreset(config: PenKitConfig): PenKitPreset | null {
  return matchPresetByPens(config.pens, config.presetId)
}

/** Human-readable name for the active pen kit (preset name if matched, otherwise pen count). */
export function penKitLabel(config: PenKitConfig): string {
  const preset = matchedPenKitPreset(config)
  if (preset) return preset.label
  const count = config.pens.filter((p) => p.enabled).length
  return `Custom ${count}-pen kit`
}

export function loadSavedPenKit(): PenKitConfig {
  try {
    const raw = localStorage.getItem(PEN_KIT_STORAGE_KEY)
    if (raw) return normalizePenKitConfig(JSON.parse(raw) as Partial<PenKitConfig>)
  } catch {
    // Ignore storage errors
  }
  return defaultPenKitConfig()
}

/** A library entry without a kit is single-pen, even if the last new drawing used several pens. */
export function previewPenKit(entry: { penKit?: PenKitConfig } | null): PenKitConfig {
  if (entry?.penKit) return normalizePenKitConfig(entry.penKit)
  const saved = loadSavedPenKit()
  return entry ? { ...saved, multiPenEnabled: false } : saved
}

export function savePenKit(config: PenKitConfig): void {
  try {
    localStorage.setItem(PEN_KIT_STORAGE_KEY, JSON.stringify(normalizePenKitConfig(config)))
  } catch {
    // Ignore storage errors
  }
}

export function kitPenToPenSpec(pen: KitPen, surface: SurfaceAbsorbency): PenSpec {
  return normalizePenSpec({
    id: pen.id,
    name: pen.name,
    style: pen.style,
    tipWidthMm: pen.tipWidthMm,
    minorWidthMm: pen.minorWidthMm,
    nibAngleDeg: pen.nibAngleDeg,
    color: pen.color,
    inkType: pen.inkType,
    surface,
  })
}

export function enabledKitPenSpecs(config: PenKitConfig, surface: SurfaceAbsorbency): PenSpec[] {
  return config.pens.filter((p) => p.enabled).map((p) => kitPenToPenSpec(p, surface))
}

export function clonePenKitConfig(config: PenKitConfig): PenKitConfig {
  return {
    ...config,
    pens: config.pens.map((p) => ({ ...p })),
  }
}
