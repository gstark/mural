// Perceptual color math (sRGB <-> Linear RGB <-> OKLab) and physical RGB ink compositing.
// Pure TypeScript with zero dependencies, shared by Copperplate Color planning, InkSim RGB preview,
// and perceptual color print scoring so all three obey identical color and ink physics.

export type InkType = 'translucent' | 'opaque';

export const DEFAULT_INK_COLOR = '#181818';

/** sRGB value (0..1) of a linear reflectance (0..1). */
export function linearToSrgb(reflectance: number): number {
    const r = Math.max(0, Math.min(1, reflectance));
    return r <= 0.0031308 ? 12.92 * r : 1.055 * Math.pow(r, 1 / 2.4) - 0.055;
}

/** Linear reflectance (0..1) of an sRGB value (0..1). */
export function srgbToLinear(srgb: number): number {
    const l = Math.max(0, Math.min(1, srgb));
    return l <= 0.04045 ? l / 12.92 : Math.pow((l + 0.055) / 1.055, 2.4);
}

/** Normalizes a CSS hex color (#rgb or #rrggbb) to lowercase #rrggbb, falling back if invalid. */
export function normalizeHexColor(input?: string | null, fallback = DEFAULT_INK_COLOR): string {
    if (typeof input !== 'string') return fallback;
    const m = input.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return fallback;
    let hex = m[1].toLowerCase();
    if (hex.length === 3) {
        hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    return `#${hex}`;
}

/** Parses a CSS hex color (#rgb or #rrggbb) into linear RGB [0..1]. */
export function parseHexToLinearRgb(
    color?: string | null,
    fallback: [number, number, number] = [0.01, 0.01, 0.01],
): [number, number, number] {
    if (!color) return [fallback[0], fallback[1], fallback[2]];
    const m = color.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!m) return [fallback[0], fallback[1], fallback[2]];
    let hex = m[1];
    if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    const r = srgbToLinear(parseInt(hex.slice(0, 2), 16) / 255);
    const g = srgbToLinear(parseInt(hex.slice(2, 4), 16) / 255);
    const b = srgbToLinear(parseInt(hex.slice(4, 6), 16) / 255);
    return [r, g, b];
}

/** Rec.709 linear luminance of a linear RGB triple. */
export function linearRgbLuminance(r: number, g: number, b: number): number {
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Converts linear sRGB (0..1) to Björn Ottosson's OKLab (L in 0..1, a/b roughly -0.4..0.4).
 * Fast, perceptually uniform, and hue-linear for blue/violet/skin/foliage ink matching.
 */
export function linearRgbToOklab(r: number, g: number, b: number): [number, number, number] {
    const lr = Math.max(0, r);
    const lg = Math.max(0, g);
    const lb = Math.max(0, b);
    const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
    const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
    const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

    const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
    return [L, A, B];
}

/** Converts OKLab back to clamped linear sRGB (0..1). */
export function oklabToLinearRgb(L: number, a: number, b: number): [number, number, number] {
    const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
    const s_ = L - 0.0894841775 * a - 1.2914855480 * b;

    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const s = s_ * s_ * s_;

    const r = Math.max(0, Math.min(1, +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s));
    const g = Math.max(0, Math.min(1, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s));
    const bl = Math.max(0, Math.min(1, -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s));
    return [r, g, bl];
}

/** Squared perceptual distance in OKLab. */
export function oklabDistSq(
    L1: number,
    a1: number,
    b1: number,
    L2: number,
    a2: number,
    b2: number,
): number {
    const dL = L1 - L2;
    const da = a1 - a2;
    const db = b1 - b2;
    return dL * dL + da * da + db * db;
}

/**
 * Applies `dose` passes of an ink with linear reflectance `ink` and transmittance `t = (1 - alpha)^dose`
 * onto a single linear-light background channel `bg`.
 *
 * - Translucent (fineliners, dye markers, ballpoint): bounded Beer-Lambert subtractive glaze
 *   `bg * (ink + (1 - ink) * t)`. Stacking the same pen saturates cleanly at `ink` (yellow stays
 *   yellow instead of turning black), while stacking different translucent pens mixes subtractively
 *   (yellow + cyan -> green, magenta + yellow -> red/orange).
 * - Opaque (acrylic/paint markers): alpha-over coverage `ink + (bg - ink) * t`.
 */
export function applyInkTransmittance(
    bg: number,
    ink: number,
    transmittance: number,
    inkType: InkType,
): number {
    if (transmittance >= 1) return bg;
    if (inkType === 'opaque') {
        return ink + (bg - ink) * transmittance;
    }
    return bg * (ink + (1 - ink) * transmittance);
}

/**
 * Convenience wrapper applying `dose` passes using `logOneMinusAlpha = ln(1 - alpha)`.
 */
export function applyInkDose(
    bg: number,
    ink: number,
    logOneMinusAlpha: number,
    dose: number,
    inkType: InkType,
): number {
    if (dose <= 0) return bg;
    const t = Math.exp(logOneMinusAlpha * dose);
    return applyInkTransmittance(bg, ink, t, inkType);
}
