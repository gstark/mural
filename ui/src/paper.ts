// Paper mode: defines a physical sheet centered between Mural's nails, computes exact
// tape-measure placement instructions, corner coordinates for pen validation, and clips/shifts
// rendered commands so the bot always draws strictly inside the paper's printable area.

import type { AffineTransform } from './svgControl'
import type { DrawingCorner } from './types'
import { beltLengths, makeGeometry } from './simulation/kinematics'

export const MM_PER_INCH = 25.4

import { cubicArcLength, flattenCubicAdaptive, parseCurveCommand } from './simulation/cubicCurve'

export type PaperUnit = 'in' | 'mm' | 'cm'

export const PAPER_UNITS: readonly PaperUnit[] = ['in', 'mm', 'cm']

const PAPER_UNIT_STORAGE_KEY = 'muralPaperUnit'

export function isPaperUnit(value: unknown): value is PaperUnit {
  return value === 'in' || value === 'mm' || value === 'cm'
}

export function loadSavedPaperUnit(): PaperUnit {
  try {
    const raw = localStorage.getItem(PAPER_UNIT_STORAGE_KEY)
    return isPaperUnit(raw) ? raw : 'in'
  } catch {
    return 'in'
  }
}

export function savePaperUnit(unit: PaperUnit): void {
  try {
    localStorage.setItem(PAPER_UNIT_STORAGE_KEY, unit)
  } catch {
    // Ignore storage errors (private browsing / full storage)
  }
}

export function mmToUnit(mm: number, unit: PaperUnit): number {
  if (unit === 'in') return mm / MM_PER_INCH
  if (unit === 'cm') return mm / 10
  return mm
}

export function unitToMm(value: number, unit: PaperUnit): number {
  if (unit === 'in') return value * MM_PER_INCH
  if (unit === 'cm') return value * 10
  return value
}

export function secondaryUnitFor(unit: PaperUnit): PaperUnit {
  return unit === 'in' ? 'mm' : 'in'
}

/** Strips IEEE-754 floating-point noise while preserving full decimal precision. */
export function cleanDecimal(value: number, maxDecimals = 6): number {
  const factor = 10 ** maxDecimals
  const rounded = Math.round(value * factor) / factor
  return Object.is(rounded, -0) ? 0 : rounded
}

function fmtTrimmed(value: number, maxDecimals: number): string {
  return String(cleanDecimal(value, maxDecimals))
}

/** Formats a mm value for a numeric input in the given unit, preserving decimals and trimming trailing zeros. */
export function formatUnitValue(mm: number, unit: PaperUnit): string {
  return fmtTrimmed(mmToUnit(mm, unit), 4)
}

/** Formats a single measurement in the requested unit with decimal precision, e.g. `12"`, `304.8 mm`, or `30.48 cm`. */
export function formatMeasurement(mm: number, unit: PaperUnit): string {
  const val = fmtTrimmed(mmToUnit(mm, unit), 2)
  if (unit === 'in') return `${val}"`
  return `${val} ${unit}`
}

export interface PaperDrawArea {
  /** Desired drawing area width inside the paper [mm] */
  widthMm: number
  /** Desired drawing area height inside the paper [mm] */
  heightMm: number
  /** Optional horizontal offset from the paper's left edge [mm]. Omit to center horizontally. */
  offsetXMm?: number
  /** Optional vertical offset from the paper's top edge [mm]. Omit to center vertically. */
  offsetYMm?: number
}

export interface PaperConfig {
  /** Sheet width [mm] */
  widthMm: number
  /** Sheet height [mm] */
  heightMm: number
  /** Uniform inset margin on all 4 sides [mm] (used when drawArea is not set) */
  marginMm: number
  /** Optional explicit sub-region within the paper to draw on (overrides marginMm when set) */
  drawArea?: PaperDrawArea | null
  /** Extra vertical offset below the top safe line (minSafeY) [mm], default 0 */
  topOffsetMm: number
  /** Optional preset identifier for UI display */
  presetId?: string
}

export interface ResolvedDrawBox {
  /** Inset from paper's left edge to drawing area left edge [mm] */
  insetLeft: number
  /** Inset from paper's top edge to drawing area top edge [mm] */
  insetTop: number
  /** Inset from drawing area right edge to paper's right edge [mm] */
  insetRight: number
  /** Inset from drawing area bottom edge to paper's bottom edge [mm] */
  insetBottom: number
  /** Drawing area width inside the paper [mm] (before wall safeWidth clamping) */
  width: number
  /** Drawing area height inside the paper [mm] */
  height: number
  /** True when an explicit custom drawArea is active */
  isCustomArea: boolean
  /** True when custom drawArea specifies an explicit left/top offset instead of centering */
  isCustomOffset: boolean
}

export interface PaperPreset {
  id: string
  label: string
  widthMm: number
  heightMm: number
  unit: PaperUnit
}

export const PAPER_PRESETS: PaperPreset[] = [
  { id: 'poster-22x28', label: '22" × 28" Poster Board', widthMm: 22 * MM_PER_INCH, heightMm: 28 * MM_PER_INCH, unit: 'in' },
  { id: 'poster-18x24', label: '18" × 24" Poster', widthMm: 18 * MM_PER_INCH, heightMm: 24 * MM_PER_INCH, unit: 'in' },
  { id: 'poster-24x36', label: '24" × 36" Poster', widthMm: 24 * MM_PER_INCH, heightMm: 36 * MM_PER_INCH, unit: 'in' },
  { id: 'iso-a2', label: 'A2 (420 × 594 mm)', widthMm: 420, heightMm: 594, unit: 'mm' },
  { id: 'iso-a1', label: 'A1 (594 × 841 mm)', widthMm: 594, heightMm: 841, unit: 'mm' },
]

const PAPER_PRESETS_STORAGE_KEY = 'muralPaperPresets'

function isPaperPreset(value: unknown): value is PaperPreset {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  return (
    typeof p.id === 'string' &&
    p.id.trim().length > 0 &&
    typeof p.label === 'string' &&
    p.label.trim().length > 0 &&
    typeof p.widthMm === 'number' &&
    Number.isFinite(p.widthMm) &&
    p.widthMm >= 50 &&
    p.widthMm <= 5000 &&
    typeof p.heightMm === 'number' &&
    Number.isFinite(p.heightMm) &&
    p.heightMm >= 50 &&
    p.heightMm <= 5000 &&
    isPaperUnit(p.unit)
  )
}

export function loadPaperPresets(): PaperPreset[] {
  try {
    const raw = localStorage.getItem(PAPER_PRESETS_STORAGE_KEY)
    if (!raw) return PAPER_PRESETS.map((p) => ({ ...p }))
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(isPaperPreset)
      if (valid.length > 0) return valid
    }
  } catch {
    // Fall back to defaults on corrupt or unavailable storage.
  }
  return PAPER_PRESETS.map((p) => ({ ...p }))
}

export function savePaperPresets(presets: PaperPreset[]): void {
  try {
    localStorage.setItem(PAPER_PRESETS_STORAGE_KEY, JSON.stringify(presets))
  } catch {
    // Ignore storage errors (private browsing / full storage)
  }
}

export function createPaperPreset(label: string, widthMm: number, heightMm: number, unit: PaperUnit): PaperPreset {
  const id = `paper-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const cleanW = cleanDecimal(widthMm)
  const cleanH = cleanDecimal(heightMm)
  return {
    id,
    label: label.trim() || `${formatMeasurement(cleanW, unit)} × ${formatMeasurement(cleanH, unit)}`,
    widthMm: cleanW,
    heightMm: cleanH,
    unit,
  }
}

export function findPresetForPaper(presets: PaperPreset[], paper: PaperConfig): PaperPreset | null {
  if (paper.presetId) {
    const byId = presets.find((p) => p.id === paper.presetId)
    if (byId) return byId
  }
  const minP = Math.min(paper.widthMm, paper.heightMm)
  const maxP = Math.max(paper.widthMm, paper.heightMm)
  return (
    presets.find((p) => {
      const minQ = Math.min(p.widthMm, p.heightMm)
      const maxQ = Math.max(p.widthMm, p.heightMm)
      return Math.abs(minP - minQ) < 0.6 && Math.abs(maxP - maxQ) < 0.6
    }) ?? null
  )
}

export type PaperOrientation = 'landscape' | 'portrait'

export interface DrawAreaPreset {
  id: string
  label: string
  orientation: PaperOrientation
  mode: 'margin' | 'custom'
  /** Margin [mm] when mode === 'margin'. */
  marginMm: number
  /** Custom sub-region [mm] when mode === 'custom'. */
  drawArea?: PaperDrawArea | null
  /** Optional paper preset ID this custom drawing area was created for (null/undefined = any paper). */
  paperPresetId?: string | null
  /** True for built-in defaults that work on every sheet. */
  builtIn?: boolean
}

const DEFAULT_MARGIN_MM = 15

export const DEFAULT_DRAW_AREA_PRESETS: DrawAreaPreset[] = [
  {
    id: 'area-landscape-margin',
    label: 'Landscape (standard margin)',
    orientation: 'landscape',
    mode: 'margin',
    marginMm: DEFAULT_MARGIN_MM,
    builtIn: true,
  },
  {
    id: 'area-portrait-margin',
    label: 'Portrait (standard margin)',
    orientation: 'portrait',
    mode: 'margin',
    marginMm: DEFAULT_MARGIN_MM,
    builtIn: true,
  },
  {
    id: 'area-landscape-full',
    label: 'Landscape (full sheet)',
    orientation: 'landscape',
    mode: 'margin',
    marginMm: 0,
    builtIn: true,
  },
  {
    id: 'area-portrait-full',
    label: 'Portrait (full sheet)',
    orientation: 'portrait',
    mode: 'margin',
    marginMm: 0,
    builtIn: true,
  },
]

const DRAW_AREA_PRESETS_STORAGE_KEY = 'muralDrawAreaPresets'

function isDrawAreaPreset(value: unknown): value is DrawAreaPreset {
  if (typeof value !== 'object' || value === null) return false
  const d = value as Record<string, unknown>
  if (
    typeof d.id !== 'string' ||
    d.id.trim().length === 0 ||
    typeof d.label !== 'string' ||
    d.label.trim().length === 0 ||
    (d.orientation !== 'landscape' && d.orientation !== 'portrait') ||
    (d.mode !== 'margin' && d.mode !== 'custom') ||
    typeof d.marginMm !== 'number' ||
    !Number.isFinite(d.marginMm) ||
    d.marginMm < 0 ||
    d.marginMm > 1000
  ) {
    return false
  }
  if (d.mode === 'custom') {
    if (typeof d.drawArea !== 'object' || d.drawArea === null) return false
    const a = d.drawArea as Record<string, unknown>
    if (
      typeof a.widthMm !== 'number' ||
      !Number.isFinite(a.widthMm) ||
      a.widthMm < 10 ||
      typeof a.heightMm !== 'number' ||
      !Number.isFinite(a.heightMm) ||
      a.heightMm < 10
    ) {
      return false
    }
  }
  return true
}

export function loadDrawAreaPresets(): DrawAreaPreset[] {
  try {
    const raw = localStorage.getItem(DRAW_AREA_PRESETS_STORAGE_KEY)
    if (!raw) return DEFAULT_DRAW_AREA_PRESETS.map((p) => ({ ...p }))
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      const valid = parsed.filter(isDrawAreaPreset)
      if (valid.length > 0) return valid
    }
  } catch {
    // Fall back to defaults on corrupt or unavailable storage.
  }
  return DEFAULT_DRAW_AREA_PRESETS.map((p) => ({ ...p }))
}

export function saveDrawAreaPresets(presets: DrawAreaPreset[]): void {
  try {
    localStorage.setItem(DRAW_AREA_PRESETS_STORAGE_KEY, JSON.stringify(presets))
  } catch {
    // Ignore storage errors
  }
}

export function createDrawAreaPreset(input: {
  label: string
  orientation: PaperOrientation
  mode: 'margin' | 'custom'
  marginMm: number
  drawArea?: PaperDrawArea | null
  paperPresetId?: string | null
  unit: PaperUnit
}): DrawAreaPreset {
  const id = `area-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const orientLabel = input.orientation === 'landscape' ? 'Landscape' : 'Portrait'
  const fallbackLabel =
    input.mode === 'custom' && input.drawArea
      ? `${orientLabel} (${formatDimensions(input.drawArea.widthMm, input.drawArea.heightMm, input.unit)})`
      : input.marginMm <= 0
        ? `${orientLabel} (full sheet)`
        : `${orientLabel} (${formatMeasurement(input.marginMm, input.unit)} margin)`
  return {
    id,
    label: input.label.trim() || fallbackLabel,
    orientation: input.orientation,
    mode: input.mode,
    marginMm: cleanDecimal(Math.max(0, input.marginMm)),
    drawArea: input.mode === 'custom' && input.drawArea ? { ...input.drawArea } : null,
    paperPresetId: input.paperPresetId ?? null,
  }
}

/** Applies a DrawAreaPreset onto a base PaperConfig, orienting the sheet and clamping the draw region. */
export function applyDrawAreaPreset(basePaper: PaperConfig, areaPreset: DrawAreaPreset): PaperConfig {
  const isLandscape = areaPreset.orientation === 'landscape'
  const w = isLandscape ? Math.max(basePaper.widthMm, basePaper.heightMm) : Math.min(basePaper.widthMm, basePaper.heightMm)
  const h = isLandscape ? Math.min(basePaper.widthMm, basePaper.heightMm) : Math.max(basePaper.widthMm, basePaper.heightMm)
  const maxSafeMargin = Math.max(0, Math.min(w, h) / 2 - 5)
  const marginMm = areaPreset.mode === 'margin' ? cleanDecimal(Math.min(areaPreset.marginMm, maxSafeMargin)) : 0
  return clampPaperDrawArea({
    ...basePaper,
    widthMm: cleanDecimal(w),
    heightMm: cleanDecimal(h),
    marginMm,
    drawArea: areaPreset.mode === 'custom' && areaPreset.drawArea ? { ...areaPreset.drawArea } : null,
  })
}

/** Filters drawing area presets applicable to the given paper sheet (universal + matching/fitting custom ones). */
export function drawAreaPresetsForPaper(presets: DrawAreaPreset[], basePaper: PaperConfig): DrawAreaPreset[] {
  const maxW = Math.max(basePaper.widthMm, basePaper.heightMm)
  const minH = Math.min(basePaper.widthMm, basePaper.heightMm)
  return presets.filter((p) => {
    if (!p.paperPresetId) {
      if (p.mode === 'custom' && p.drawArea) {
        const sheetW = p.orientation === 'landscape' ? maxW : minH
        const sheetH = p.orientation === 'landscape' ? minH : maxW
        return p.drawArea.widthMm <= sheetW + 0.5 && p.drawArea.heightMm <= sheetH + 0.5
      }
      return true
    }
    return basePaper.presetId === p.paperPresetId
  })
}

export const DEFAULT_PAPER: PaperConfig = {
  widthMm: Math.round(22 * MM_PER_INCH * 10) / 10,
  heightMm: Math.round(28 * MM_PER_INCH * 10) / 10,
  marginMm: DEFAULT_MARGIN_MM,
  topOffsetMm: 0,
  presetId: 'poster-22x28',
}

export interface PaperPoint {
  x: number
  y: number
}

export interface PaperLayout {
  paper: PaperConfig
  topDistance: number
  safeWidth: number
  minSafeX: number
  minSafeY: number
  /** Paper rectangle in Mural's safe-zone coordinates [mm] */
  paperLeft: number
  paperTop: number
  paperWidth: number
  paperHeight: number
  /** Printable canvas rectangle (inset by margin or custom drawArea, clamped to [0, safeWidth]) in safe-zone coords [mm] */
  canvasLeft: number
  canvasTop: number
  canvasWidth: number
  canvasHeight: number
  /** True when the printable canvas is strictly smaller than the paper sheet on at least one edge */
  hasInsetCanvas: boolean
  /** Inset from each physical paper edge to the printable canvas [mm] */
  canvasInsetLeftMm: number
  canvasInsetRightMm: number
  canvasInsetTopMm: number
  canvasInsetBottomMm: number
  /** Tape-measure placement from the nails [mm] */
  wallLeftFromLeftNailMm: number
  wallRightFromRightNailMm: number
  wallTopBelowNailsMm: number
  /** Diagonal distance from each nail straight to the corresponding top corner of the paper [mm] */
  wallDiagonalToTopCornerMm: number
  /** True when the entire paper width sits within Mural's safe drawing width */
  fitsSafeWidth: boolean
  /** Paper outer corners (clamped to safe width so the bot can safely visit them) */
  paperCorners: Record<DrawingCorner, PaperPoint>
  /** Printable canvas corners (inside margin) */
  canvasCorners: Record<DrawingCorner, PaperPoint>
  /** Center of the printable canvas in safe-zone coords */
  canvasCenter: PaperPoint
}

export function isPaperDrawArea(value: unknown, paperWidthMm: number, paperHeightMm: number): value is PaperDrawArea {
  if (typeof value !== 'object' || value === null) return false
  const d = value as Record<string, unknown>
  if (
    typeof d.widthMm !== 'number' ||
    !Number.isFinite(d.widthMm) ||
    d.widthMm < 10 ||
    d.widthMm > paperWidthMm + 0.5
  ) {
    return false
  }
  if (
    typeof d.heightMm !== 'number' ||
    !Number.isFinite(d.heightMm) ||
    d.heightMm < 10 ||
    d.heightMm > paperHeightMm + 0.5
  ) {
    return false
  }
  if (
    d.offsetXMm !== undefined &&
    (typeof d.offsetXMm !== 'number' || !Number.isFinite(d.offsetXMm) || d.offsetXMm < 0 || d.offsetXMm > paperWidthMm)
  ) {
    return false
  }
  if (
    d.offsetYMm !== undefined &&
    (typeof d.offsetYMm !== 'number' || !Number.isFinite(d.offsetYMm) || d.offsetYMm < 0 || d.offsetYMm > paperHeightMm)
  ) {
    return false
  }
  return true
}

export function isPaperConfig(value: unknown): value is PaperConfig {
  if (typeof value !== 'object' || value === null) return false
  const p = value as Record<string, unknown>
  if (
    typeof p.widthMm !== 'number' ||
    !Number.isFinite(p.widthMm) ||
    p.widthMm < 50 ||
    p.widthMm > 5000 ||
    typeof p.heightMm !== 'number' ||
    !Number.isFinite(p.heightMm) ||
    p.heightMm < 50 ||
    p.heightMm > 5000 ||
    typeof p.marginMm !== 'number' ||
    !Number.isFinite(p.marginMm) ||
    p.marginMm < 0 ||
    p.marginMm * 2 >= Math.min(p.widthMm, p.heightMm) ||
    typeof p.topOffsetMm !== 'number' ||
    !Number.isFinite(p.topOffsetMm) ||
    p.topOffsetMm < 0 ||
    p.topOffsetMm > 2000 ||
    (p.presetId !== undefined && typeof p.presetId !== 'string')
  ) {
    return false
  }
  if (p.drawArea !== undefined && p.drawArea !== null && !isPaperDrawArea(p.drawArea, p.widthMm, p.heightMm)) {
    return false
  }
  return true
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

export function clonePaperConfig(paper: PaperConfig): PaperConfig {
  return {
    ...paper,
    ...(paper.drawArea ? { drawArea: { ...paper.drawArea } } : {}),
  }
}

/** Clamps a paper config's custom drawArea (and margin) so it always fits inside widthMm × heightMm. */
export function clampPaperDrawArea(paper: PaperConfig): PaperConfig {
  const maxMargin = Math.max(0, Math.min(paper.widthMm, paper.heightMm) / 2 - 5)
  const marginMm = clamp(paper.marginMm, 0, maxMargin)
  if (!paper.drawArea) {
    return marginMm === paper.marginMm ? paper : { ...paper, marginMm }
  }
  const minDim = Math.min(10, paper.widthMm, paper.heightMm)
  const widthMm = cleanDecimal(clamp(paper.drawArea.widthMm, minDim, paper.widthMm))
  const heightMm = cleanDecimal(clamp(paper.drawArea.heightMm, minDim, paper.heightMm))
  const maxX = Math.max(0, paper.widthMm - widthMm)
  const maxY = Math.max(0, paper.heightMm - heightMm)
  const drawArea: PaperDrawArea = {
    widthMm,
    heightMm,
    ...(paper.drawArea.offsetXMm !== undefined
      ? { offsetXMm: cleanDecimal(clamp(paper.drawArea.offsetXMm, 0, maxX)) }
      : {}),
    ...(paper.drawArea.offsetYMm !== undefined
      ? { offsetYMm: cleanDecimal(clamp(paper.drawArea.offsetYMm, 0, maxY)) }
      : {}),
  }
  return { ...paper, marginMm, drawArea }
}

/**
 * Sets a sheet to landscape or portrait orientation. When the sheet actually rotates 90°,
 * any custom drawArea rotates with it so proportions and fit are preserved.
 */
export function orientPaperConfig(paper: PaperConfig, landscape: boolean): PaperConfig {
  const isSquare = Math.abs(paper.widthMm - paper.heightMm) < 0.01
  const currentlyLandscape = paper.widthMm > paper.heightMm
  if (isSquare || currentlyLandscape === landscape) {
    return clampPaperDrawArea(clonePaperConfig(paper))
  }
  const short = Math.min(paper.widthMm, paper.heightMm)
  const long = Math.max(paper.widthMm, paper.heightMm)
  const nextDrawArea: PaperDrawArea | null | undefined = paper.drawArea
    ? {
        widthMm: paper.drawArea.heightMm,
        heightMm: paper.drawArea.widthMm,
        ...(paper.drawArea.offsetYMm !== undefined ? { offsetXMm: paper.drawArea.offsetYMm } : {}),
        ...(paper.drawArea.offsetXMm !== undefined ? { offsetYMm: paper.drawArea.offsetXMm } : {}),
      }
    : paper.drawArea
  return clampPaperDrawArea({
    ...paper,
    widthMm: landscape ? long : short,
    heightMm: landscape ? short : long,
    drawArea: nextDrawArea,
  })
}

/** Resolves the drawing box relative to the paper sheet's top-left corner [mm]. */
export function resolvePaperDrawBox(paper: PaperConfig): ResolvedDrawBox {
  if (paper.drawArea) {
    const minW = Math.min(10, paper.widthMm)
    const minH = Math.min(10, paper.heightMm)
    const width = Math.max(1, clamp(paper.drawArea.widthMm, minW, paper.widthMm))
    const height = Math.max(1, clamp(paper.drawArea.heightMm, minH, paper.heightMm))
    const maxX = Math.max(0, paper.widthMm - width)
    const maxY = Math.max(0, paper.heightMm - height)
    const insetLeft =
      paper.drawArea.offsetXMm !== undefined ? clamp(paper.drawArea.offsetXMm, 0, maxX) : maxX / 2
    const insetTop =
      paper.drawArea.offsetYMm !== undefined ? clamp(paper.drawArea.offsetYMm, 0, maxY) : maxY / 2
    const insetRight = Math.max(0, paper.widthMm - width - insetLeft)
    const insetBottom = Math.max(0, paper.heightMm - height - insetTop)
    return {
      insetLeft,
      insetTop,
      insetRight,
      insetBottom,
      width,
      height,
      isCustomArea: true,
      isCustomOffset: paper.drawArea.offsetXMm !== undefined || paper.drawArea.offsetYMm !== undefined,
    }
  }

  const maxMargin = Math.max(0, Math.min(paper.widthMm, paper.heightMm) / 2 - 5)
  const margin = clamp(paper.marginMm, 0, maxMargin)
  return {
    insetLeft: margin,
    insetTop: margin,
    insetRight: margin,
    insetBottom: margin,
    width: Math.max(1, paper.widthMm - 2 * margin),
    height: Math.max(1, paper.heightMm - 2 * margin),
    isCustomArea: false,
    isCustomOffset: false,
  }
}

/**
 * Computes exact wall placement instructions and Mural safe-zone coordinates for a sheet of paper
 * centered horizontally between the two nails, starting at minSafeY + topOffsetMm below the nails.
 */
export function computePaperLayout(
  paper: PaperConfig,
  topDistance: number,
  safeWidth: number,
  safeXFraction = 0.2,
  safeYFraction = 0.25,
): PaperLayout {
  const minSafeX = safeXFraction * topDistance
  const minSafeY = safeYFraction * topDistance

  const paperLeft = (safeWidth - paper.widthMm) / 2
  const paperTop = Math.max(0, paper.topOffsetMm)
  const paperRight = paperLeft + paper.widthMm
  const paperBottom = paperTop + paper.heightMm

  const box = resolvePaperDrawBox(paper)

  const canvasLeft = clamp(paperLeft + box.insetLeft, 0, safeWidth)
  const canvasRight = clamp(paperLeft + box.insetLeft + box.width, canvasLeft, safeWidth)
  const canvasTop = paperTop + box.insetTop
  const canvasBottom = Math.max(canvasTop, paperTop + box.insetTop + box.height)
  const canvasWidth = Math.max(1, canvasRight - canvasLeft)
  const canvasHeight = Math.max(1, canvasBottom - canvasTop)
  const canvasInsetLeftMm = Math.max(0, canvasLeft - paperLeft)
  const canvasInsetRightMm = Math.max(0, paperRight - canvasRight)
  const canvasInsetTopMm = Math.max(0, canvasTop - paperTop)
  const canvasInsetBottomMm = Math.max(0, paperBottom - canvasBottom)
  const hasInsetCanvas =
    canvasInsetLeftMm > 0.25 ||
    canvasInsetRightMm > 0.25 ||
    canvasInsetTopMm > 0.25 ||
    canvasInsetBottomMm > 0.25

  const clampedPaperLeft = clamp(paperLeft, 0, safeWidth)
  const clampedPaperRight = clamp(paperRight, 0, safeWidth)

  const wallLeftFromLeftNailMm = (topDistance - paper.widthMm) / 2
  const wallRightFromRightNailMm = wallLeftFromLeftNailMm
  const wallTopBelowNailsMm = minSafeY + paperTop
  const wallDiagonalToTopCornerMm = Math.hypot(wallLeftFromLeftNailMm, wallTopBelowNailsMm)

  return {
    paper,
    topDistance,
    safeWidth,
    minSafeX,
    minSafeY,
    paperLeft,
    paperTop,
    paperWidth: paper.widthMm,
    paperHeight: paper.heightMm,
    canvasLeft,
    canvasTop,
    canvasWidth,
    canvasHeight,
    hasInsetCanvas,
    canvasInsetLeftMm,
    canvasInsetRightMm,
    canvasInsetTopMm,
    canvasInsetBottomMm,
    wallLeftFromLeftNailMm,
    wallRightFromRightNailMm,
    wallTopBelowNailsMm,
    wallDiagonalToTopCornerMm,
    fitsSafeWidth: paper.widthMm <= safeWidth + 0.5,
    paperCorners: {
      tl: { x: clampedPaperLeft, y: paperTop },
      tr: { x: clampedPaperRight, y: paperTop },
      bl: { x: clampedPaperLeft, y: paperBottom },
      br: { x: clampedPaperRight, y: paperBottom },
    },
    canvasCorners: {
      tl: { x: canvasLeft, y: canvasTop },
      tr: { x: canvasRight, y: canvasTop },
      bl: { x: canvasLeft, y: canvasBottom },
      br: { x: canvasRight, y: canvasBottom },
    },
    canvasCenter: {
      x: (canvasLeft + canvasRight) / 2,
      y: (canvasTop + canvasBottom) / 2,
    },
  }
}

/**
 * Formats a measurement in both imperial and metric, leading with `unit`,
 * e.g. `12" (304.8 mm)`, `304.8 mm (12")`, or `30.48 cm (12")`.
 */
export function formatDual(mm: number, unit: PaperUnit = 'in'): string {
  return `${formatMeasurement(mm, unit)} (${formatMeasurement(mm, secondaryUnitFor(unit))})`
}

/** Formats a width × height pair in the requested unit (or auto-detects imperial vs mm when omitted). */
export function formatDimensions(widthMm: number, heightMm: number, unit?: PaperUnit): string {
  if (unit === 'in') {
    return `${fmtTrimmed(widthMm / MM_PER_INCH, 2)}" × ${fmtTrimmed(heightMm / MM_PER_INCH, 2)}"`
  }
  if (unit === 'cm') {
    return `${fmtTrimmed(widthMm / 10, 2)} × ${fmtTrimmed(heightMm / 10, 2)} cm`
  }
  if (unit === 'mm') {
    return `${fmtTrimmed(widthMm, 2)} × ${fmtTrimmed(heightMm, 2)} mm`
  }
  const inW = widthMm / MM_PER_INCH
  const inH = heightMm / MM_PER_INCH
  const looksImperial =
    Math.abs(inW - Math.round(inW * 2) / 2) < 0.05 && Math.abs(inH - Math.round(inH * 2) / 2) < 0.05
  if (looksImperial) {
    return `${fmtTrimmed(inW, 2)}" × ${fmtTrimmed(inH, 2)}"`
  }
  return `${fmtTrimmed(widthMm, 2)} × ${fmtTrimmed(heightMm, 2)} mm`
}

/** Short label for a paper config, e.g. `22" × 28"`, `558.8 × 711.2 mm`, or `55.88 × 71.12 cm`. */
export function formatPaperSize(paper: PaperConfig, unit?: PaperUnit): string {
  return formatDimensions(paper.widthMm, paper.heightMm, unit)
}

/** Label for a paper sheet that also calls out an active custom draw area, e.g. `18" × 22" (draw 12" × 16")`. */
export function formatPaperSummary(paper: PaperConfig, unit?: PaperUnit): string {
  const sheet = formatPaperSize(paper, unit)
  if (!paper.drawArea) return sheet
  const box = resolvePaperDrawBox(paper)
  return `${sheet} (draw ${formatDimensions(box.width, box.height, unit)})`
}

/**
 * Computes an initial AffineTransform that fits an artwork of aspect `naturalW × naturalH`
 * cleanly inside a fixed `canvasW × canvasH` box without overflowing the bottom, centered
 * horizontally and vertically.
 */
export function fitTransformToCanvas(
  naturalW: number,
  naturalH: number,
  canvasW: number,
  canvasH: number,
): AffineTransform {
  if (naturalW <= 0 || naturalH <= 0 || canvasW <= 0 || canvasH <= 0) {
    return [1, 0, 0, 1, 0, 0]
  }
  // At scale 1, the artwork fills canvasW and has height baseH = (canvasW / naturalW) * naturalH.
  const baseH = (canvasW / naturalW) * naturalH
  if (baseH <= canvasH) {
    // Already fits vertically — center vertically inside canvasH (in fractions of baseH).
    const offsetY = (canvasH - baseH) / 2 / baseH
    return [1, 0, 0, 1, 0, offsetY]
  }
  // Too tall at full width — shrink to fit canvasH and center horizontally.
  const scale = canvasH / baseH
  const offsetX = (1 - scale) / 2
  return [scale, 0, 0, scale, offsetX, 0]
}

/**
 * Liang–Barsky clip of a line segment against [0, maxX] × [0, maxY].
 * Returns the clipped endpoints, or null if the segment lies entirely outside.
 */
function clipSegmentToBox(
  a: PaperPoint,
  b: PaperPoint,
  maxX: number,
  maxY: number,
): [PaperPoint, PaperPoint] | null {
  const eps = 1e-6
  const dx = b.x - a.x
  const dy = b.y - a.y
  let t0 = 0
  let t1 = 1

  const edges: [number, number][] = [
    [-dx, a.x + eps],
    [dx, maxX + eps - a.x],
    [-dy, a.y + eps],
    [dy, maxY + eps - a.y],
  ]

  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return null
    } else {
      const t = q / p
      if (p < 0) {
        if (t > t1) return null
        if (t > t0) t0 = t
      } else {
        if (t < t0) return null
        if (t < t1) t1 = t
      }
    }
  }

  const at = (t: number): PaperPoint => {
    const x = t === 0 ? a.x : t === 1 ? b.x : a.x + t * dx
    const y = t === 0 ? a.y : t === 1 ? b.y : a.y + t * dy
    return { x: clamp(x, 0, maxX), y: clamp(y, 0, maxY) }
  }
  return [at(t0), at(t1)]
}

function fmtCoord(v: number): string {
  const rounded = Math.round(v * 10) / 10
  return Object.is(rounded, -0) ? '0' : String(rounded)
}

/**
 * Clips every pen-down segment strictly to [0, canvasWidth] × [0, canvasHeight] and translates all
 * drawing coordinates by (+canvasLeft, +canvasTop) into Mural's safe-zone coordinate frame.
 * Guarantees no pen-down stroke can ever leave the paper's printable area.
 */
export function applyPaperCanvasToCommands(commandsText: string, layout: PaperLayout): string {
  const lines = commandsText.split('\n')
  const { canvasLeft, canvasTop, canvasWidth, canvasHeight } = layout

  const body: string[] = []
  let penDown = false
  let prevLocal: PaperPoint | null = null
  let penDownAt: PaperPoint | null = null
  let totalDistance = 0
  let lastGlobal: PaperPoint | null = null

  const pushPoint = (local: PaperPoint) => {
    const gx = clamp(local.x + canvasLeft, canvasLeft, canvasLeft + canvasWidth)
    const gy = clamp(local.y + canvasTop, canvasTop, canvasTop + canvasHeight)
    const pt = { x: Math.round(gx * 10) / 10, y: Math.round(gy * 10) / 10 }
    if (lastGlobal) {
      totalDistance += Math.hypot(pt.x - lastGlobal.x, pt.y - lastGlobal.y)
    }
    if (!lastGlobal || pt.x !== lastGlobal.x || pt.y !== lastGlobal.y) {
      body.push(`${fmtCoord(pt.x)} ${fmtCoord(pt.y)}`)
      lastGlobal = pt
    }
  }

  const pushCurve = (c1Local: PaperPoint, c2Local: PaperPoint, endLocal: PaperPoint) => {
    const mapPt = (p: PaperPoint): PaperPoint => ({
      x: Math.round(clamp(p.x + canvasLeft, canvasLeft, canvasLeft + canvasWidth) * 10) / 10,
      y: Math.round(clamp(p.y + canvasTop, canvasTop, canvasTop + canvasHeight) * 10) / 10,
    })
    const gc1 = mapPt(c1Local)
    const gc2 = mapPt(c2Local)
    const gend = mapPt(endLocal)
    const startPt = lastGlobal ?? gend
    totalDistance += cubicArcLength(startPt, gc1, gc2, gend)
    body.push(
      `c ${fmtCoord(gc1.x)} ${fmtCoord(gc1.y)} ${fmtCoord(gc2.x)} ${fmtCoord(gc2.y)} ${fmtCoord(gend.x)} ${fmtCoord(gend.y)}`,
    )
    lastGlobal = gend
  }

  const ensurePenUp = () => {
    if (penDownAt !== null) {
      body.push('p0')
      penDownAt = null
    }
  }

  const pushClippedLine = (a: PaperPoint, b: PaperPoint) => {
    const clipped = clipSegmentToBox(a, b, canvasWidth, canvasHeight)
    if (!clipped) {
      ensurePenUp()
      return
    }
    const [start, end] = clipped
    if (penDownAt === null) {
      pushPoint(start)
      body.push('p1')
      pushPoint(end)
      penDownAt = end
    } else {
      const gap = Math.hypot(start.x - penDownAt.x, start.y - penDownAt.y)
      if (gap > 0.5) {
        body.push('p0')
        pushPoint(start)
        body.push('p1')
      } else if (start.x !== penDownAt.x || start.y !== penDownAt.y) {
        pushPoint(start)
      }
      pushPoint(end)
      penDownAt = end
    }
  }

  const insideCanvas = (p: PaperPoint) =>
    p.x >= -1e-6 && p.x <= canvasWidth + 1e-6 && p.y >= -1e-6 && p.y <= canvasHeight + 1e-6

  body.push('p0')

  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('d') || line.startsWith('h')) continue
    if (line === 'p0') {
      penDown = false
      ensurePenUp()
      continue
    }
    if (line === 'p1') {
      penDown = true
      continue
    }
    if (line.startsWith('c ')) {
      const curve = parseCurveCommand(line)
      if (!curve) continue
      if (!penDown || prevLocal === null) {
        prevLocal = curve.end
        continue
      }
      const p0 = prevLocal
      prevLocal = curve.end
      if (insideCanvas(p0) && insideCanvas(curve.c1) && insideCanvas(curve.c2) && insideCanvas(curve.end)) {
        if (penDownAt === null) {
          pushPoint(p0)
          body.push('p1')
        } else {
          const gap = Math.hypot(p0.x - penDownAt.x, p0.y - penDownAt.y)
          if (gap > 0.5) {
            body.push('p0')
            pushPoint(p0)
            body.push('p1')
          } else if (p0.x !== penDownAt.x || p0.y !== penDownAt.y) {
            pushPoint(p0)
          }
        }
        pushCurve(curve.c1, curve.c2, curve.end)
        penDownAt = curve.end
      } else {
        let cur = p0
        for (const pt of flattenCubicAdaptive(p0, curve.c1, curve.c2, curve.end, 0.15)) {
          pushClippedLine(cur, pt)
          cur = pt
        }
      }
      continue
    }
    const parts = line.split(/\s+/)
    if (parts.length !== 2) continue
    const x = parseFloat(parts[0])
    const y = parseFloat(parts[1])
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const nextLocal = { x, y }

    if (!penDown) {
      prevLocal = nextLocal
      continue
    }

    if (prevLocal === null) {
      prevLocal = nextLocal
      continue
    }

    const from = prevLocal
    prevLocal = nextLocal
    pushClippedLine(from, nextLocal)
  }

  ensurePenUp()

  const headerHeight = +(canvasTop + canvasHeight).toFixed(1)
  return [`d${totalDistance.toFixed(1)}`, `h${headerHeight}`, ...body].join('\n')
}

export const DEFAULT_REGISTRATION_MARK_MM = 25

/**
 * Generates a standalone Mural command file that draws 4 inward corner L-brackets and
 * 4 inward side center T-marks clockwise around the outer perimeter of the configured
 * paper sheet (clamped to [0, safeWidth] and y >= 0).
 * Users can print these directly onto the wall (or painter's tape) before hanging the paper.
 */
export function generateRegistrationMarksCommands(
  layout: PaperLayout,
  markLengthMm = DEFAULT_REGISTRATION_MARK_MM,
): string {
  const minX = layout.paperCorners.tl.x
  const maxX = layout.paperCorners.tr.x
  const minY = layout.paperCorners.tl.y
  const maxY = layout.paperCorners.bl.y

  const spanX = Math.max(0, maxX - minX)
  const spanY = Math.max(0, maxY - minY)
  const maxArm = Math.min(spanX, spanY) / 4
  const arm = clamp(markLengthMm, Math.min(5, maxArm), maxArm)
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2
  const barHalf = arm * 0.5
  const stem = arm * 0.6

  const strokes: PaperPoint[][] = [
    // 1. Top-left corner L-bracket
    [{ x: minX, y: minY + arm }, { x: minX, y: minY }, { x: minX + arm, y: minY }],
    // 2. Top center T-mark (edge bar + inward stem)
    [{ x: midX - barHalf, y: minY }, { x: midX + barHalf, y: minY }],
    [{ x: midX, y: minY + stem }, { x: midX, y: minY }],
    // 3. Top-right corner L-bracket
    [{ x: maxX - arm, y: minY }, { x: maxX, y: minY }, { x: maxX, y: minY + arm }],
    // 4. Right center T-mark
    [{ x: maxX, y: midY - barHalf }, { x: maxX, y: midY + barHalf }],
    [{ x: maxX - stem, y: midY }, { x: maxX, y: midY }],
    // 5. Bottom-right corner L-bracket
    [{ x: maxX, y: maxY - arm }, { x: maxX, y: maxY }, { x: maxX - arm, y: maxY }],
    // 6. Bottom center T-mark
    [{ x: midX + barHalf, y: maxY }, { x: midX - barHalf, y: maxY }],
    [{ x: midX, y: maxY - stem }, { x: midX, y: maxY }],
    // 7. Bottom-left corner L-bracket
    [{ x: minX + arm, y: maxY }, { x: minX, y: maxY }, { x: minX, y: maxY - arm }],
    // 8. Left center T-mark
    [{ x: minX, y: midY + barHalf }, { x: minX, y: midY - barHalf }],
    [{ x: minX + stem, y: midY }, { x: minX, y: midY }],
  ]

  const body: string[] = ['p0']
  let totalDistance = 0
  let last: PaperPoint | null = null

  const pushPoint = (raw: PaperPoint) => {
    const pt = { x: Math.round(raw.x * 10) / 10, y: Math.round(raw.y * 10) / 10 }
    if (last) {
      totalDistance += Math.hypot(pt.x - last.x, pt.y - last.y)
    }
    if (!last || pt.x !== last.x || pt.y !== last.y) {
      body.push(`${fmtCoord(pt.x)} ${fmtCoord(pt.y)}`)
      last = pt
    }
  }

  for (const stroke of strokes) {
    if (stroke.length < 2) continue
    pushPoint(stroke[0])
    body.push('p1')
    for (let i = 1; i < stroke.length; i++) {
      pushPoint(stroke[i])
    }
    body.push('p0')
  }

  const headerHeight = +maxY.toFixed(1)
  return [`d${totalDistance.toFixed(1)}`, `h${headerHeight}`, ...body].join('\n')
}

export interface PaperKinematicsSummary {
  /** Recommended pin spacing [mm] (rounded to 10 mm) where belt load, corner tension, and tilt stay in the sweet spot */
  optimalTopDistance: number
  /** Extra vertical drop below minSafeY [mm] that keeps top-edge belt load <= 0.85 at the current topDistance */
  optimalTopOffsetMm: number
  /** Worst-case belt load across the printable canvas (fraction of bot weight) at the current topOffsetMm */
  maxLoad: number
  /** Minimum belt load at the bottom corners (fraction of bot weight) */
  minLoad: number
  /** Maximum bot tilt angle across the printable canvas [deg] */
  maxTiltDeg: number
  /** True when maxLoad <= 0.86, minLoad >= 0.35, maxTiltDeg <= 31 deg, and paper fits safeWidth */
  isOptimalZone: boolean
}

/** Converges Mural's kinematic tilt solver at wall frame point (fx, fy) [mm]. */
function solveAtFramePoint(topDistance: number, fx: number, fy: number) {
  const g = makeGeometry(topDistance)
  const x = fx - g.offsetX
  const y = fy - g.offsetY
  const first = beltLengths(g, x, y, 0)
  return beltLengths(g, x, y, first.gamma)
}

/** Smallest frameY (>= minSafeY) where peak belt load across horizontal span [fxLeft, fxRight]
 *  stays at or below targetLoad (default 0.85, the firmware's LoadLimit pull speed cap). */
function optimalDrawTopFrameYMm(
  topDistance: number,
  fxLeft: number,
  fxRight: number,
  safeYFraction = 0.25,
  targetLoad = 0.85,
): number {
  const minSafeY = topDistance * safeYFraction
  const maxDrop = Math.max(minSafeY, topDistance * 1.1)
  const clampedLeft = clamp(fxLeft, 60, topDistance - 60)
  const clampedRight = clamp(fxRight, clampedLeft, topDistance - 60)

  const maxLoadAtY = (fy: number) => {
    let worst = 0
    for (let i = 0; i <= 8; i++) {
      const fx = clampedLeft + ((clampedRight - clampedLeft) * i) / 8
      const s = solveAtFramePoint(topDistance, fx, fy)
      worst = Math.max(worst, s.leftLoad, s.rightLoad)
    }
    return worst
  }

  if (maxLoadAtY(minSafeY) <= targetLoad) return Math.ceil(minSafeY)
  if (maxLoadAtY(maxDrop) > targetLoad) return Math.ceil(maxDrop)

  let lo = minSafeY
  let hi = maxDrop
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2
    if (maxLoadAtY(mid) > targetLoad) lo = mid
    else hi = mid
  }
  return Math.ceil(hi)
}

/** Extra vertical drop below minSafeY (`paper.topOffsetMm`) [mm] that keeps peak belt load across
 *  the printable top edge at or below targetLoad (0.85) for the given pin spacing. */
export function optimalTopOffsetMm(
  paper: PaperConfig,
  topDistance: number,
  safeXFraction = 0.2,
  safeYFraction = 0.25,
  targetLoad = 0.85,
): number {
  const minSafeX = topDistance * safeXFraction
  const minSafeY = topDistance * safeYFraction
  const box = resolvePaperDrawBox(paper)
  const paperLeftFrameX = (topDistance - paper.widthMm) / 2
  const drawLeftFrameX = clamp(paperLeftFrameX + box.insetLeft, minSafeX, topDistance - minSafeX)
  const drawRightFrameX = clamp(paperLeftFrameX + box.insetLeft + box.width, drawLeftFrameX, topDistance - minSafeX)

  const drawTopFrameY = optimalDrawTopFrameYMm(topDistance, drawLeftFrameX, drawRightFrameX, safeYFraction, targetLoad)
  const paperTopFrameY = Math.max(minSafeY, drawTopFrameY - box.insetTop)
  return Math.max(0, Math.ceil(paperTopFrameY - minSafeY))
}

/** Smallest pin distance (rounded to 10 mm) where the full paper fits inside safeWidth, peak belt
 *  load stays <= 0.85 with optimalTopOffsetMm, bottom-corner load >= 0.36, and max tilt <= 30 deg. */
export function optimalPinDistance(
  paper: PaperConfig,
  safeXFraction = 0.2,
  safeYFraction = 0.25,
): number {
  const box = resolvePaperDrawBox(paper)
  const drawH = Math.max(10, box.height)
  const safeSpan = 1 - 2 * safeXFraction
  const minD = Math.max(600, Math.ceil(paper.widthMm / safeSpan / 10) * 10)
  const maxD = Math.max(4000, Math.ceil((paper.widthMm * 4) / 10) * 10)

  for (let d = minD; d <= maxD; d += 10) {
    const paperLeftFrameX = (d - paper.widthMm) / 2
    const drawLeftX = paperLeftFrameX + box.insetLeft
    const drawRightX = drawLeftX + box.width
    const drawTopY = optimalDrawTopFrameYMm(d, drawLeftX, drawRightX, safeYFraction, 0.85)
    const botY = drawTopY + drawH
    const leftCorner = solveAtFramePoint(d, drawLeftX, botY)
    const rightCorner = solveAtFramePoint(d, drawRightX, botY)
    const minLoad = Math.min(leftCorner.leftLoad, leftCorner.rightLoad, rightCorner.leftLoad, rightCorner.rightLoad)
    const tiltDeg = Math.max((Math.abs(leftCorner.gamma) * 180) / Math.PI, (Math.abs(rightCorner.gamma) * 180) / Math.PI)
    if (minLoad >= 0.36 && tiltDeg <= 30.0) {
      return d
    }
  }
  return minD
}

/** Evaluates belt load, minimum corner tension, max tilt, and optimal pin distance / top drop for a
 *  paper sheet at the given pin spacing and current `paper.topOffsetMm`. */
export function evaluatePaperKinematics(
  paper: PaperConfig,
  topDistance: number,
  safeXFraction = 0.2,
  safeYFraction = 0.25,
): PaperKinematicsSummary {
  const safeWidth = topDistance * (1 - 2 * safeXFraction)
  const layout = computePaperLayout(paper, topDistance, safeWidth, safeXFraction, safeYFraction)
  const fxLeft = layout.minSafeX + layout.canvasLeft
  const fxRight = fxLeft + layout.canvasWidth
  const fxMid = (fxLeft + fxRight) / 2
  const fyTop = layout.minSafeY + layout.canvasTop
  const fyBot = fyTop + layout.canvasHeight

  let maxLoad = 0
  let minLoad = Infinity
  let maxTiltDeg = 0
  for (const fy of [fyTop, (fyTop + fyBot) / 2, fyBot]) {
    for (const fx of [fxLeft, fxMid, fxRight]) {
      const s = solveAtFramePoint(topDistance, fx, fy)
      maxLoad = Math.max(maxLoad, s.leftLoad, s.rightLoad)
      minLoad = Math.min(minLoad, s.leftLoad, s.rightLoad)
      maxTiltDeg = Math.max(maxTiltDeg, (Math.abs(s.gamma) * 180) / Math.PI)
    }
  }

  return {
    optimalTopDistance: optimalPinDistance(paper, safeXFraction, safeYFraction),
    optimalTopOffsetMm: optimalTopOffsetMm(paper, topDistance, safeXFraction, safeYFraction),
    maxLoad,
    minLoad,
    maxTiltDeg,
    isOptimalZone: layout.fitsSafeWidth && maxLoad <= 0.86 && minLoad >= 0.35 && maxTiltDeg <= 31.0,
  }
}
