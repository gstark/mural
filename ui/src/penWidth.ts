export type PenStyle = 'fine' | 'ballpoint' | 'marker' | 'chisel'
export type SurfaceAbsorbency = 'smooth' | 'paper' | 'wall'
export type InkType = 'translucent' | 'opaque'

export const DEFAULT_INK_COLOR = '#181818'

export interface PenSpec {
  id?: string
  name?: string
  /** Optional source pen kit label (e.g. "Staedtler 322", "Sharpie Creative"). */
  kitName?: string
  style: PenStyle
  /** Nominal tip width [mm]. For chisel tips, this is the broad (major) nib width. */
  tipWidthMm: number
  /** Chisel only: narrow (minor) nib thickness [mm]. */
  minorWidthMm?: number
  /** Chisel only: mounted nib angle in degrees (0 = horizontal broad edge). */
  nibAngleDeg?: number
  /** Surface absorbency: controls ink wicking/bleed and dwell pooling. */
  surface: SurfaceAbsorbency
  /** Ink color as CSS hex (#rrggbb). Defaults to matte black (#181818). */
  color?: string
  /** Ink optical behavior: 'translucent' (fineliners/dye markers) or 'opaque' (paint pens). */
  inkType?: InkType
}

export const PEN_WIDTH_STORAGE_KEY = 'muralPenWidthMm'
export const PEN_SPEC_STORAGE_KEY = 'muralPenSpec'
export const DEFAULT_PEN_WIDTH_MM = 1.5
export const MIN_PEN_WIDTH_MM = 0.2
export const MAX_PEN_WIDTH_MM = 5.0
export const PEN_WIDTH_STEP_MM = 0.1
export const PEN_TIP_PRESETS = [0.3, 0.5, 0.8, 1.0, 1.5] as const

export const PEN_STYLE_OPTIONS: ReadonlyArray<{ value: PenStyle; label: string; hint: string }> = [
  { value: 'fine', label: 'Fine point', hint: 'Fineliner / technical pen (crisp, minimal bleed)' },
  { value: 'ballpoint', label: 'Ballpoint / Gel', hint: 'Smooth low-bleed tip, slightly translucent single pass' },
  { value: 'marker', label: 'Marker', hint: 'Felt bullet marker (bleed & reversal pooling)' },
  { value: 'chisel', label: 'Chisel', hint: 'Flat chisel marker (directional broad/narrow stroke)' },
]

export const PEN_STYLE_PRESETS: Record<PenStyle, readonly number[]> = {
  fine: [0.2, 0.3, 0.5, 0.8],
  ballpoint: [0.3, 0.5, 0.7, 1.0],
  marker: [0.7, 1.0, 1.5, 2.0, 3.0],
  chisel: [2.5, 3.0, 4.0, 5.0],
}

export const SURFACE_OPTIONS: ReadonlyArray<{ value: SurfaceAbsorbency; label: string }> = [
  { value: 'smooth', label: 'Smooth' },
  { value: 'paper', label: 'Paper' },
  { value: 'wall', label: 'Porous wall' },
]

export function inferPenStyle(mm: number): PenStyle {
  return mm >= 1.0 ? 'marker' : 'fine'
}

export function clampPenWidth(mm: number): number {
  if (!Number.isFinite(mm)) return DEFAULT_PEN_WIDTH_MM
  const snapped = Math.round(mm / PEN_WIDTH_STEP_MM) * PEN_WIDTH_STEP_MM
  return parseFloat(Math.max(MIN_PEN_WIDTH_MM, Math.min(MAX_PEN_WIDTH_MM, snapped)).toFixed(1))
}

export function normalizeHexColor(input?: string | null, fallback = DEFAULT_INK_COLOR): string {
  if (typeof input !== 'string') return fallback
  const m = input.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!m) return fallback
  let hex = m[1].toLowerCase()
  if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
  return `#${hex}`
}

export function normalizePenSpec(input?: Partial<PenSpec> | null, fallbackWidthMm = DEFAULT_PEN_WIDTH_MM): PenSpec {
  const tipWidthMm = clampPenWidth(input?.tipWidthMm ?? fallbackWidthMm)
  const style: PenStyle =
    input?.style === 'fine' || input?.style === 'ballpoint' || input?.style === 'marker' || input?.style === 'chisel'
      ? input.style
      : inferPenStyle(tipWidthMm)
  const surface: SurfaceAbsorbency =
    input?.surface === 'smooth' || input?.surface === 'paper' || input?.surface === 'wall'
      ? input.surface
      : 'paper'
  const color = input?.color ? normalizeHexColor(input.color, DEFAULT_INK_COLOR) : undefined
  const inkType: InkType | undefined =
    input?.inkType === 'translucent' || input?.inkType === 'opaque' ? input.inkType : undefined
  const kitName = typeof input?.kitName === 'string' && input.kitName.trim() ? input.kitName.trim() : undefined
  const base: PenSpec = {
    ...(input?.id ? { id: input.id } : {}),
    ...(input?.name ? { name: input.name } : {}),
    ...(kitName ? { kitName } : {}),
    style,
    tipWidthMm,
    surface,
    ...(color ? { color } : {}),
    ...(inkType ? { inkType } : {}),
  }

  if (style === 'chisel') {
    const minAllowed = Math.min(0.3, tipWidthMm)
    const defaultMinor = Math.min(tipWidthMm, Math.max(minAllowed, Math.round(tipWidthMm * 0.32 * 10) / 10))
    const rawMinor = input?.minorWidthMm ?? defaultMinor
    const minorWidthMm = Number.isFinite(rawMinor)
      ? parseFloat(Math.max(minAllowed, Math.min(tipWidthMm, Math.round(rawMinor * 10) / 10)).toFixed(1))
      : defaultMinor
    const rawAngle = input?.nibAngleDeg ?? 35
    const nibAngleDeg = Number.isFinite(rawAngle) ? Math.max(-90, Math.min(90, Math.round(rawAngle))) : 35
    return { ...base, minorWidthMm, nibAngleDeg }
  }

  return base
}

export function loadSavedPenWidth(): number {
  try {
    const raw = localStorage.getItem(PEN_WIDTH_STORAGE_KEY)
    if (raw === null) return DEFAULT_PEN_WIDTH_MM
    return clampPenWidth(parseFloat(raw))
  } catch {
    return DEFAULT_PEN_WIDTH_MM
  }
}

export function savePenWidth(mm: number): void {
  try {
    localStorage.setItem(PEN_WIDTH_STORAGE_KEY, String(clampPenWidth(mm)))
  } catch {
    // Ignore storage errors (private browsing / full storage)
  }
}

export function loadSavedPenSpec(): PenSpec {
  const legacyWidth = loadSavedPenWidth()
  try {
    const raw = localStorage.getItem(PEN_SPEC_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PenSpec>
      return normalizePenSpec(parsed, legacyWidth)
    }
  } catch {
    // Fall back to legacy width
  }
  return normalizePenSpec({ tipWidthMm: legacyWidth }, legacyWidth)
}

export function savePenSpec(spec: PenSpec): void {
  const clean = normalizePenSpec(spec)
  savePenWidth(clean.tipWidthMm)
  try {
    localStorage.setItem(PEN_SPEC_STORAGE_KEY, JSON.stringify(clean))
  } catch {
    // Ignore storage errors
  }
}

export function formatPenWidth(mm: number): string {
  return `${mm.toFixed(1)} mm`
}

export function formatPenSpec(spec: Partial<PenSpec> | null | undefined, fallbackWidthMm?: number): string {
  const resolved = normalizePenSpec(spec, fallbackWidthMm ?? DEFAULT_PEN_WIDTH_MM)
  const label = PEN_STYLE_OPTIONS.find((o) => o.value === resolved.style)?.label ?? resolved.style
  if (resolved.style === 'chisel' && resolved.minorWidthMm !== undefined) {
    return `${resolved.tipWidthMm.toFixed(1)}×${resolved.minorWidthMm.toFixed(1)} mm ${label}`
  }
  return `${resolved.tipWidthMm.toFixed(1)} mm ${label}`
}
