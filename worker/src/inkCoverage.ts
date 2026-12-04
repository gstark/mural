// The tone of a zig-zag print. A zig-zag is a halftone: from a distance the eye sees the part of the
// wall that the ink covers, not the lines. That part is not proportional to the height of the
// zig-zag. A flat line already puts down ink, and a tall zig-zag with a wide pen closes to a solid
// band. The curves here turn the darkness of the image into the zig-zag that prints that tone.

/** sRGB value (0..1) of a linear reflectance (0..1). The value is close to perceived lightness. */
export function lightnessOf(reflectance: number): number {
    const r = Math.max(0, Math.min(1, reflectance));
    return r <= 0.0031308 ? 12.92 * r : 1.055 * Math.pow(r, 1 / 2.4) - 0.055;
}

/** Linear reflectance (0..1) of an sRGB value (0..1). */
export function reflectanceOf(lightness: number): number {
    const l = Math.max(0, Math.min(1, lightness));
    return l <= 0.04045 ? l / 12.92 : Math.pow((l + 0.055) / 1.055, 2.4);
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// The coverage is counted on a grid of about this many cells.
const COVERAGE_CELLS = 12000;

/**
 * The part of the wall (0..1) that the ink covers, for parallel zig-zag lines that all have the
 * same shape: a peak each `halfWaveMm` along the line, `displacementMm` to each side of it, lines
 * `spacingMm` apart, drawn with a round pen of `penWidthMm`. Displacement 0 is a straight line.
 * The ink of a line can reach into the bands of its neighbours, and ink on ink counts once.
 */
export function zigZagCoverage(halfWaveMm: number, displacementMm: number, penWidthMm: number, spacingMm: number): number {
    const h = halfWaveMm, a = displacementMm, r = penWidthMm / 2, s = spacingMm;
    // One period along the line, one band across it.
    const cell = Math.max(penWidthMm / 12, Math.sqrt((2 * h * s) / COVERAGE_CELLS));
    const nx = Math.max(2, Math.round((2 * h) / cell));
    const ny = Math.max(2, Math.round(s / cell));
    const cx = (2 * h) / nx, cy = s / ny;
    const edge = Math.max(cx, cy);
    const lines = Math.ceil((a + r) / s) + 1;
    // A peak further than this many half waves cannot reach the cell.
    const reach = Math.ceil(r / h) + 1;
    let sum = 0;
    for (let iy = 0; iy < ny; iy++) {
        const y = -s / 2 + (iy + 0.5) * cy;
        for (let ix = 0; ix < nx; ix++) {
            const x = (ix + 0.5) * cx;
            const i0 = Math.floor(x / h);
            let best = Infinity;
            for (let k = -lines; k <= lines; k++) {
                for (let i = i0 - reach; i <= i0 + reach; i++) {
                    const ya = k * s + (i % 2 === 0 ? a : -a);
                    const d = distanceToSegment(x, y, i * h, ya, (i + 1) * h, 2 * k * s - ya);
                    if (d < best) best = d;
                }
            }
            // The edge of the ink covers a part of its cell.
            sum += Math.max(0, Math.min(1, 0.5 + (r - best) / edge));
        }
    }
    return sum / (nx * ny);
}

const CURVE_POINTS = 24;

/** x for a `target` y on a curve that rises with its index. */
function inverse(xs: number[], ys: number[], target: number): number {
    if (target <= ys[0]) return xs[0];
    for (let i = 1; i < ys.length; i++) {
        if (target <= ys[i]) {
            const span = ys[i] - ys[i - 1];
            return span > 0 ? xs[i - 1] + ((target - ys[i - 1]) / span) * (xs[i] - xs[i - 1]) : xs[i];
        }
    }
    return xs[xs.length - 1];
}

/** The ink coverage that prints `darkness`, when darkness 0 prints `lightest` and 1 prints
 *  `darkest` (both are coverages). Equal steps of darkness give equal steps of lightness. */
function coverageFor(darkness: number, lightest: number, darkest: number): number {
    const high = lightnessOf(1 - lightest);
    const low = lightnessOf(1 - darkest);
    const d = Math.max(0, Math.min(1, darkness));
    return 1 - reflectanceOf(high - d * (high - low));
}

/**
 * Amplitude modulation, with a peak each 1 mm. Returns the displacement [mm] that prints a
 * darkness (0..1): 0 for darkness 0, `amplitudeMm` for darkness 1.
 */
export function amplitudeCurve(amplitudeMm: number, penWidthMm: number, spacingMm: number): (darkness: number) => number {
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i <= CURVE_POINTS; i++) {
        const a = (amplitudeMm * i) / CURVE_POINTS;
        xs.push(a);
        ys.push(Math.max(zigZagCoverage(1, a, penWidthMm, spacingMm), i > 0 ? ys[i - 1] : 0));
    }
    return (darkness) => inverse(xs, ys, coverageFor(darkness, ys[0], ys[CURVE_POINTS]));
}

/**
 * Frequency modulation, with zig-zags of a fixed height. Returns the wavelength [mm] that prints a
 * darkness (0..1), from `maxWavelengthMm` down to `minWavelengthMm`. Infinity is a straight line:
 * the tone is nearer to it than to the longest zig-zag.
 */
export function wavelengthCurve(
    amplitudeMm: number, penWidthMm: number, spacingMm: number, minWavelengthMm: number, maxWavelengthMm: number,
): (darkness: number) => number {
    // From the longest wavelength to the shortest one on a log scale, so that the coverage rises.
    const xs: number[] = [], ys: number[] = [];
    for (let i = 0; i <= CURVE_POINTS; i++) {
        const wavelength = maxWavelengthMm * Math.pow(minWavelengthMm / maxWavelengthMm, i / CURVE_POINTS);
        xs.push(wavelength);
        ys.push(Math.max(zigZagCoverage(wavelength / 2, amplitudeMm, penWidthMm, spacingMm), i > 0 ? ys[i - 1] : 0));
    }
    const straight = zigZagCoverage(1, 0, penWidthMm, spacingMm);
    return (darkness) => {
        const target = coverageFor(darkness, straight, ys[CURVE_POINTS]);
        return target < (straight + ys[0]) / 2 ? Infinity : inverse(xs, ys, target);
    };
}
