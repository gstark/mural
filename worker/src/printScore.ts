// How far a print is from its image, as a person sees both from across a room. The print is drawn
// here with the width of the pen, then the eye filter blurs the print and the image, and the
// lightness of the two is compared. A coarse zig-zag keeps visible lines after the blur and scores
// worse than a fine one with the same tones.

import { RasterField } from './rasterField';
import { lightnessOf, reflectanceOf } from './inkCoverage';

// The eye filter: a Gaussian that halves the contrast of a 5 mm pattern seen from 3 m (10 cycles
// for each degree).
const EYE_SIGMA_MM = 1.0;
const MAX_PX_PER_MM = 2;
const MAX_GRID_PX = 1400;

export type ScoreBounds = { left: number; top: number; right: number; bottom: number };

/** Draws the pen-down lines of the commands into a grid of ink coverage (0..1). */
export function rasterizePrint(commands: string[], gridW: number, gridH: number, pxPerMm: number, penWidthMm: number): Float32Array {
    const ink = new Float32Array(gridW * gridH);
    const r = (penWidthMm / 2) * pxPerMm;
    let penDown = false;
    let x0 = NaN, y0 = NaN;
    for (const line of commands) {
        const c = line[0];
        if (c === 'd' || c === 'h' || line.length === 0) continue;
        if (c === 'p') { penDown = line[1] === '1'; continue; }
        const space = line.indexOf(' ');
        const x1 = parseFloat(line.slice(0, space)) * pxPerMm;
        const y1 = parseFloat(line.slice(space + 1)) * pxPerMm;
        if (penDown && !Number.isNaN(x0)) {
            const dx = x1 - x0, dy = y1 - y0;
            const len2 = dx * dx + dy * dy;
            const ixMin = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1));
            const ixMax = Math.min(gridW - 1, Math.ceil(Math.max(x0, x1) + r + 1));
            const iyMin = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1));
            const iyMax = Math.min(gridH - 1, Math.ceil(Math.max(y0, y1) + r + 1));
            for (let iy = iyMin; iy <= iyMax; iy++) {
                const py = iy + 0.5 - y0;
                for (let ix = ixMin; ix <= ixMax; ix++) {
                    const px = ix + 0.5 - x0;
                    const t = len2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
                    const cover = 0.5 + r - Math.hypot(px - t * dx, py - t * dy);
                    if (cover > 0) {
                        const i = iy * gridW + ix;
                        if (cover > ink[i]) ink[i] = Math.min(1, cover);
                    }
                }
            }
        }
        x0 = x1;
        y0 = y1;
    }
    return ink;
}

/** One pass of a box blur of `2 * radius + 1` cells along x or y. The edge cells repeat. */
function boxBlur(src: Float32Array, dst: Float32Array, w: number, h: number, radius: number, alongX: boolean) {
    const lines = alongX ? h : w;
    const n = alongX ? w : h;
    const stride = alongX ? 1 : w;
    const size = 2 * radius + 1;
    for (let l = 0; l < lines; l++) {
        const base = alongX ? l * w : l;
        let sum = 0;
        for (let k = -radius; k <= radius; k++) sum += src[base + Math.max(0, Math.min(n - 1, k)) * stride];
        for (let i = 0; i < n; i++) {
            dst[base + i * stride] = sum / size;
            sum += src[base + Math.min(n - 1, i + radius + 1) * stride] - src[base + Math.max(0, i - radius) * stride];
        }
    }
}

/** A Gaussian blur in place, as three box blurs along each axis. */
export function gaussianBlur(data: Float32Array, w: number, h: number, sigmaPx: number) {
    // Three boxes of radius r have the variance r (r + 1): take the nearest r.
    const radius = Math.max(1, Math.round((Math.sqrt(1 + 4 * sigmaPx * sigmaPx) - 1) / 2));
    const tmp = new Float32Array(data.length);
    for (let pass = 0; pass < 3; pass++) {
        boxBlur(data, tmp, w, h, radius, true);
        boxBlur(tmp, data, w, h, radius, false);
    }
}

/**
 * The tone error of a print: the root mean square difference in lightness (0..1) between the
 * print and the image, both seen through the eye filter, inside `bounds` [mm]. 0 is a perfect
 * print. A white wall for a black image, or the reverse, is 1.
 */
export function printToneError(
    commands: string[], field: RasterField, widthMm: number, heightMm: number, penWidthMm: number, bounds: ScoreBounds,
): number {
    const pxPerMm = Math.min(MAX_PX_PER_MM, MAX_GRID_PX / Math.max(widthMm, heightMm));
    const w = Math.max(1, Math.ceil(widthMm * pxPerMm));
    const h = Math.max(1, Math.ceil(heightMm * pxPerMm));

    // Light adds up in linear reflectance, so both pictures are blurred there.
    const print = rasterizePrint(commands, w, h, pxPerMm, penWidthMm);
    for (let i = 0; i < print.length; i++) print[i] = 1 - print[i];
    const toReflectance = new Float32Array(1025);
    const toLightness = new Float32Array(1025);
    for (let i = 0; i <= 1024; i++) {
        toReflectance[i] = reflectanceOf(i / 1024);
        toLightness[i] = lightnessOf(i / 1024);
    }
    const image = new Float32Array(w * h);
    const cell = 1 / pxPerMm;
    for (let iy = 0; iy < h; iy++) {
        for (let ix = 0; ix < w; ix++) {
            const darkness = field.darknessAt((ix + 0.5) * cell, (iy + 0.5) * cell, cell);
            image[iy * w + ix] = toReflectance[Math.round((1 - darkness) * 1024)];
        }
    }
    gaussianBlur(print, w, h, EYE_SIGMA_MM * pxPerMm);
    gaussianBlur(image, w, h, EYE_SIGMA_MM * pxPerMm);

    const ix0 = Math.max(0, Math.floor(bounds.left * pxPerMm)), ix1 = Math.min(w, Math.ceil(bounds.right * pxPerMm));
    const iy0 = Math.max(0, Math.floor(bounds.top * pxPerMm)), iy1 = Math.min(h, Math.ceil(bounds.bottom * pxPerMm));
    let sum = 0, count = 0;
    for (let iy = iy0; iy < iy1; iy++) {
        for (let ix = ix0; ix < ix1; ix++) {
            const i = iy * w + ix;
            const d = toLightness[Math.round(Math.max(0, Math.min(1, print[i])) * 1024)]
                    - toLightness[Math.round(Math.max(0, Math.min(1, image[i])) * 1024)];
            sum += d * d;
            count++;
        }
    }
    return count > 0 ? Math.sqrt(sum / count) : 0;
}
