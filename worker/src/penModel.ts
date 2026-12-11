// Unified physical model of the drawing pen and surface.
// Used identically by coverage LUTs, zig-zag planning, command preview rasterization, and scoring
// so what you plan, what you score, and what you see in the preview all obey the same ink physics.

export type PenStyle = 'fine' | 'ballpoint' | 'marker' | 'chisel';
export type SurfaceAbsorbency = 'smooth' | 'paper' | 'wall';

export interface PenSpec {
    style: PenStyle;
    /** Nominal tip width [mm]. For chisel tips, this is the broad (major) nib width. */
    tipWidthMm: number;
    /** Chisel only: narrow (minor) nib thickness [mm]. */
    minorWidthMm?: number;
    /** Chisel only: mounted nib angle in degrees (0 = horizontal broad edge). */
    nibAngleDeg?: number;
    /** Surface absorbency: controls ink wicking/bleed and dwell pooling. */
    surface: SurfaceAbsorbency;
}

export interface PenPhysics {
    spec: PenSpec;
    style: PenStyle;
    /** Core tip width before bleed [mm] (major width for chisel). */
    coreWidthMm: number;
    /** Minor tip width before bleed [mm] (equals coreWidthMm for round tips). */
    minorCoreWidthMm: number;
    /** Chisel nib angle [rad]. */
    nibAngleRad: number;
    /** True when tip width depends on stroke direction (chisel). */
    anisotropic: boolean;
    /** Radial ink wicking beyond core edge [mm]. Effective width = core + 2 * bleed. */
    bleedMm: number;
    /** Soft feathered edge transition width [mm]. */
    edgeSoftnessMm: number;
    /** Extra radial ink spread at pen-down landings (p1) and sharp reversals [mm]. */
    dwellPoolMm: number;
    /** Relative ink dose added by a full landing or 180-degree reversal. */
    dwellDose: number;
    /** Single-pass optical opacity alpha in (0, 1] in linear reflectance space. */
    singlePassOpacity: number;
    /** Linear reflectance of fully saturated ink (matte black ~0.025-0.045, never 0.0). */
    inkReflectance: number;
    /** Safe accumulated pass limit before paper soaking / pilling / bleed-through penalty. */
    maxPasses: number;
    /** Physical minimum zig-zag half-wave [mm] before pooling and soaking dominate. */
    minHalfWaveMm: number;
    /** Minimum white run length [mm] worth paying a servo lift and touchdown dot. */
    minLiftGapMm: number;
    /** Representative effective stroke width [mm] (average for chisel, exact for round). */
    effectiveWidthMm: number;
    /** Effective stroke width [mm] when moving along angle `strokeAngleRad`. */
    strokeWidthAtAngle(strokeAngleRad: number): number;
    /** Core (pre-bleed) stroke width [mm] when moving along angle `strokeAngleRad`. */
    coreWidthAtAngle(strokeAngleRad: number): number;
    /** Linear reflectance of `dose` accumulated passes over a background of linear reflectance `bgReflectance`. */
    reflectanceForDose(dose: number, bgReflectance?: number): number;
    /** Half-wave [mm] at which adjacent legs of amplitude s/2 just close the white gap. */
    fillHalfWaveMm(spacingMm: number, strokeAngleRad?: number): number;
}

export const SURFACE_BLEED_SCALE: Record<SurfaceAbsorbency, number> = {
    smooth: 0.5,
    paper: 1.0,
    wall: 1.45,
};

export const DEFAULT_BG_REFLECTANCE = 0.94; // Matte white paper/wall in linear reflectance

/** sRGB value (0..1) of a linear reflectance (0..1). Close to perceptual lightness. */
export function linearToSrgb(reflectance: number): number {
    const r = Math.max(0, Math.min(1, reflectance));
    return r <= 0.0031308 ? 12.92 * r : 1.055 * Math.pow(r, 1 / 2.4) - 0.055;
}

/** Linear reflectance (0..1) of an sRGB value (0..1). */
export function srgbToLinear(srgb: number): number {
    const l = Math.max(0, Math.min(1, srgb));
    return l <= 0.04045 ? l / 12.92 : Math.pow((l + 0.055) / 1.055, 2.4);
}

/** Parse a CSS hex color (#rgb or #rrggbb) into linear RGB [0..1], defaulting to matte white. */
export function parseBgLinearRgb(color?: string | null): [number, number, number] {
    if (!color) return [DEFAULT_BG_REFLECTANCE, DEFAULT_BG_REFLECTANCE, DEFAULT_BG_REFLECTANCE];
    const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return [DEFAULT_BG_REFLECTANCE, DEFAULT_BG_REFLECTANCE, DEFAULT_BG_REFLECTANCE];
    let hex = m[1];
    if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    const r = srgbToLinear(parseInt(hex.slice(0, 2), 16) / 255);
    const g = srgbToLinear(parseInt(hex.slice(2, 4), 16) / 255);
    const b = srgbToLinear(parseInt(hex.slice(4, 6), 16) / 255);
    return [r, g, b];
}

export function inferPenStyle(tipWidthMm: number): PenStyle {
    return tipWidthMm >= 1.0 ? 'marker' : 'fine';
}

export function normalizePenSpec(input?: Partial<PenSpec> | null, fallbackWidthMm = 1.5): PenSpec {
    const rawW = input?.tipWidthMm ?? fallbackWidthMm;
    const tipWidthMm = Number.isFinite(rawW) ? Math.max(0.2, Math.min(5.0, Math.round(rawW * 10) / 10)) : 1.5;
    const style: PenStyle =
        input?.style === 'fine' || input?.style === 'ballpoint' || input?.style === 'marker' || input?.style === 'chisel'
            ? input.style
            : inferPenStyle(tipWidthMm);
    const surface: SurfaceAbsorbency =
        input?.surface === 'smooth' || input?.surface === 'paper' || input?.surface === 'wall'
            ? input.surface
            : 'paper';
    if (style === 'chisel') {
        const defaultMinor = Math.min(tipWidthMm, Math.max(Math.min(0.3, tipWidthMm), Math.round(tipWidthMm * 0.32 * 10) / 10));
        const rawMinor = input?.minorWidthMm ?? defaultMinor;
        const minAllowed = Math.min(0.3, tipWidthMm);
        const minorWidthMm = Number.isFinite(rawMinor)
            ? Math.max(minAllowed, Math.min(tipWidthMm, Math.round(rawMinor * 10) / 10))
            : defaultMinor;
        const rawAngle = input?.nibAngleDeg ?? 35;
        const nibAngleDeg = Number.isFinite(rawAngle) ? Math.max(-90, Math.min(90, Math.round(rawAngle))) : 35;
        return { style, tipWidthMm, minorWidthMm, nibAngleDeg, surface };
    }
    return { style, tipWidthMm, surface };
}

/** Builds physical ink/tip parameters from a PenSpec. */
export function resolvePenPhysics(input?: Partial<PenSpec> | null, fallbackWidthMm = 1.5): PenPhysics {
    const spec = normalizePenSpec(input, fallbackWidthMm);
    const w = spec.tipWidthMm;
    const ks = SURFACE_BLEED_SCALE[spec.surface];

    let coreWidthMm = w;
    let minorCoreWidthMm = w;
    let nibAngleRad = 0;
    let anisotropic = false;
    let bleedMm: number;
    let edgeSoftnessMm: number;
    let dwellPoolMm: number;
    let dwellDose: number;
    let singlePassOpacity: number;
    let inkReflectance: number;
    let maxPasses: number;

    switch (spec.style) {
        case 'fine':
            bleedMm = ks * (0.015 + 0.025 * w);
            edgeSoftnessMm = 0.035 + 0.015 * w;
            dwellPoolMm = ks * (0.025 + 0.025 * w);
            dwellDose = 0.22;
            // Real black pigment fineliner: single pass ~#242424 (linear ~0.018), darkens on overlap to ~#161616.
            singlePassOpacity = 0.982;
            inkReflectance = 0.014;
            maxPasses = 4.0;
            break;
        case 'ballpoint':
            bleedMm = ks * (0.008 + 0.012 * w);
            edgeSoftnessMm = 0.025 + 0.01 * w;
            dwellPoolMm = 0.015 * ks;
            dwellDose = 0.12;
            // Real ballpoint/gel: slightly lighter single pass ~#383838 (linear ~0.040), builds up on overlap.
            singlePassOpacity = 0.955;
            inkReflectance = 0.020;
            maxPasses = 4.5;
            break;
        case 'marker':
            bleedMm = ks * (0.08 + 0.09 * w);
            edgeSoftnessMm = 0.08 + 0.055 * w;
            dwellPoolMm = ks * (0.14 + 0.12 * w);
            dwellDose = 0.55;
            // Real black felt marker (Sharpie/Posca): rich ~#1d1d1d single pass (linear ~0.013), deep ~#111 on overlap.
            singlePassOpacity = 0.987;
            inkReflectance = 0.010;
            maxPasses = 2.6;
            break;
        case 'chisel':
            anisotropic = true;
            minorCoreWidthMm = spec.minorWidthMm ?? Math.max(0.6, w * 0.32);
            nibAngleRad = ((spec.nibAngleDeg ?? 35) * Math.PI) / 180;
            bleedMm = ks * (0.09 + 0.07 * minorCoreWidthMm);
            edgeSoftnessMm = 0.09 + 0.045 * minorCoreWidthMm;
            dwellPoolMm = ks * (0.15 + 0.1 * minorCoreWidthMm);
            dwellDose = 0.60;
            singlePassOpacity = 0.988;
            inkReflectance = 0.010;
            maxPasses = 2.4;
            break;
    }

    const coreWidthAtAngle = (strokeAngleRad: number): number => {
        if (!anisotropic) return coreWidthMm;
        const delta = strokeAngleRad - nibAngleRad;
        // Elliptical chisel nib: swept width perpendicular to travel varies smoothly and stays
        // strictly bounded within [minorCoreWidthMm, coreWidthMm].
        return Math.hypot(coreWidthMm * Math.sin(delta), minorCoreWidthMm * Math.cos(delta));
    };

    const strokeWidthAtAngle = (strokeAngleRad: number): number =>
        coreWidthAtAngle(strokeAngleRad) + 2 * bleedMm;

    // Average swept width over all angles: Ramanujan elliptical mean for chisel (<0.4% error,
    // exact when minor === core), exact for round tips.
    const effectiveWidthMm = anisotropic
        ? 0.5 * (
            3 * (coreWidthMm + minorCoreWidthMm)
            - Math.sqrt((3 * coreWidthMm + minorCoreWidthMm) * (coreWidthMm + 3 * minorCoreWidthMm))
        ) + 2 * bleedMm
        : coreWidthMm + 2 * bleedMm;

    const minHalfWaveMm =
        spec.style === 'fine'
            ? Math.max(0.32, 0.75 * effectiveWidthMm)
            : spec.style === 'ballpoint'
                ? Math.max(0.32, 0.72 * effectiveWidthMm)
                : spec.style === 'marker'
                    ? Math.max(0.85, 0.85 * effectiveWidthMm)
                    : Math.max(1.0, 0.85 * effectiveWidthMm);

    const minLiftGapMm =
        spec.style === 'fine' || spec.style === 'ballpoint'
            ? Math.max(3.5, 4.5 * effectiveWidthMm)
            : Math.max(6.0, 3.5 * effectiveWidthMm);

    const transmittancePerPass = 1 - singlePassOpacity;
    const reflectanceForDose = (dose: number, bgReflectance = DEFAULT_BG_REFLECTANCE): number => {
        if (dose <= 0) return bgReflectance;
        return inkReflectance + (bgReflectance - inkReflectance) * Math.pow(transmittancePerPass, dose);
    };

    const fillHalfWaveMm = (spacingMm: number, strokeAngleRad = Math.PI / 2): number => {
        const wEff = anisotropic ? strokeWidthAtAngle(strokeAngleRad) : effectiveWidthMm;
        const ratio = Math.min(0.97, wEff / Math.max(0.1, spacingMm));
        return wEff / Math.sqrt(Math.max(0.05, 1 - ratio * ratio));
    };

    return {
        spec,
        style: spec.style,
        coreWidthMm,
        minorCoreWidthMm,
        nibAngleRad,
        anisotropic,
        bleedMm,
        edgeSoftnessMm,
        dwellPoolMm,
        dwellDose,
        singlePassOpacity,
        inkReflectance,
        maxPasses,
        minHalfWaveMm,
        minLiftGapMm,
        effectiveWidthMm,
        strokeWidthAtAngle,
        coreWidthAtAngle,
        reflectanceForDose,
        fillHalfWaveMm,
    };
}
