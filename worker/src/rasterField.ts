import { linearToSrgb, srgbToLinear } from './penModel';
import { gaussianBlurInPlace } from './commandRasterizer';

export type RasterFieldOpts = {
    brightness: number;
    contrast: number;
    blackPoint: number;
    whitePoint: number;
    gamma: number;
    /** Optional unsharp local-detail boost in perceptual lightness (0..0.6). */
    detailBoost?: number;
};

export type RasterField = {
    /** Working-grid width in px */
    gridW: number;
    /** Working-grid height in px */
    gridH: number;
    /** Darkness (0=white, 1=black) per working-grid pixel, row-major */
    grid: Float32Array;
    pxPerMmX: number;
    pxPerMmY: number;
    /** Area-averaged darkness over a square footprint (mm) centered at (xMm, yMm) */
    darknessAt(xMm: number, yMm: number, footprintMm: number): number;
    /** As darknessAt, but of the source image before brightness, contrast, levels and gamma */
    sourceDarknessAt(xMm: number, yMm: number, footprintMm: number): number;
    /** Average alpha (0-255) of the working-grid pixel containing (xMm, yMm) */
    alphaAt(xMm: number, yMm: number): number;
    /** Area-averaged darkness over an arbitrary mm rectangle */
    averageDarkness(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number): number;
};

/**
 * Unmodified linear-light source representation of an image, cached across optimizer evaluations
 * so scoring always compares against the original image (never a tone-modified copy).
 */
export interface LinearSourceField {
    widthMm: number;
    heightMm: number;
    gridW: number;
    gridH: number;
    pxPerMmX: number;
    pxPerMmY: number;
    /** Native input image resolution (pixels per mm) for exact full-res alpha seam checks. */
    nativePxPerMmX: number;
    nativePxPerMmY: number;
    /** Linear reflectance [0..1] composited over white, row-major */
    sourceReflectance: Float32Array;
    /** Linear RGB channels [0..1] composited over white, row-major */
    sourceR: Float32Array;
    sourceG: Float32Array;
    sourceB: Float32Array;
    /** Average alpha [0..255], row-major */
    alphaGrid: Float32Array;
    /** Fraction of opaque pixels that are nearly pure white (reflectance >= 0.88) */
    whiteFraction: number;
    /** Mean linear darkness (1 - reflectance) over opaque pixels */
    meanDarkness: number;
    /** Smart percentile black/white points in 0..100 slider units */
    suggestedBlackPoint: number;
    suggestedWhitePoint: number;
    /** Candidate scanline angles in degrees (from Sobel structure tensor + 0/45/-45) */
    candidateAnglesDeg: number[];
    /** True if any raw source pixel or downsampled alpha grid cell has alpha < 128. */
    hasTransparency: boolean;
    /** Exact area-averaged unmodified linear reflectance over [x0Mm, x1Mm] x [y0Mm, y1Mm] */
    sampleSourceReflectance(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number): number;
    /** Exact area-averaged unmodified linear RGB over [x0Mm, x1Mm] x [y0Mm, y1Mm] */
    sampleSourceRgb(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number): [number, number, number];
    /** Unmodified linear reflectance over a centered square footprint [mm] */
    sourceReflectanceAt(xMm: number, yMm: number, footprintMm: number): number;
    /** Alpha [0..255] at (xMm, yMm) */
    alphaAt(xMm: number, yMm: number): number;
}

/**
 * Scanline-aligned rotated linear-reflectance field with O(1) exact summed-area table queries.
 * In (u, v) coordinates:
 *   x = u * cos(angle) - v * sin(angle)
 *   y = u * sin(angle) + v * cos(angle)
 * so every scanline is strictly horizontal (constant v) and any half-band [u0,u1] x [v0,v1]
 * integrates the exact rotated image patch with zero axis-aligned box distortion.
 */
export interface RotatedTargetField {
    angleRad: number;
    cosA: number;
    sinA: number;
    uMin: number;
    uMax: number;
    vMin: number;
    vMax: number;
    /** Exact area-averaged post-tone linear reflectance in rotated (u, v) mm box */
    meanReflectanceUV(u0: number, v0: number, u1: number, v1: number): number;
    /** Exact area-averaged alpha (0..255) in rotated (u, v) mm box */
    meanAlphaUV(u0: number, v0: number, u1: number, v1: number): number;
    /** Exact area-averaged unmodified source reflectance in rotated (u, v) mm box */
    meanSourceReflectanceUV(u0: number, v0: number, u1: number, v1: number): number;
}

// Cap the working grid so summed-area tables stay small and fast for large photos.
const MAX_FIELD_DIM = 1600;
const MAX_ROTATED_DIM = 1200;

function buildSummedArea(values: Float32Array, w: number, h: number): Float64Array {
    const table = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
        let rowSum = 0;
        const rowOff = y * w;
        const tCur = (y + 1) * (w + 1);
        const tPrev = y * (w + 1);
        for (let x = 0; x < w; x++) {
            rowSum += values[rowOff + x];
            table[tCur + x + 1] = table[tPrev + x + 1] + rowSum;
        }
    }
    return table;
}

function querySummedArea(
    table: Float64Array,
    w: number,
    h: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
): number {
    const px0 = Math.max(0, Math.min(w - 1, Math.floor(x0)));
    const py0 = Math.max(0, Math.min(h - 1, Math.floor(y0)));
    const px1 = Math.max(px0 + 1, Math.min(w, Math.ceil(x1)));
    const py1 = Math.max(py0 + 1, Math.min(h, Math.ceil(y1)));
    const area = (px1 - px0) * (py1 - py0);
    const s = table[py1 * (w + 1) + px1]
            - table[py0 * (w + 1) + px1]
            - table[py1 * (w + 1) + px0]
            + table[py0 * (w + 1) + px0];
    return s / area;
}

/**
 * Builds the unmodified linear-reflectance source field and image analytics (histogram,
 * white fraction, dominant Sobel orientations). Computed once per image/optimize session.
 */
export function createLinearSourceField(
    imageData: ImageData,
    widthMm: number,
    heightMm: number,
): LinearSourceField {
    const { data, width: srcW, height: srcH } = imageData;
    const scale = Math.min(1, MAX_FIELD_DIM / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const reflSum = new Float64Array(w * h);
    const rSum = new Float64Array(w * h);
    const gSum = new Float64Array(w * h);
    const bSum = new Float64Array(w * h);
    const alphaSum = new Float64Array(w * h);
    const count = new Uint32Array(w * h);

    // Precompute sRGB byte -> linear reflectance LUT.
    const byteToLin = new Float32Array(256);
    for (let i = 0; i < 256; i++) byteToLin[i] = srgbToLinear(i / 255);

    const histogram = new Uint32Array(256);
    let opaqueCount = 0;
    let whiteCount = 0;
    let darkSumTotal = 0;
    let hasRawTransparency = false;

    for (let sy = 0; sy < srcH; sy++) {
        const by = Math.min(h - 1, Math.floor((sy * h) / srcH));
        for (let sx = 0; sx < srcW; sx++) {
            const bx = Math.min(w - 1, Math.floor((sx * w) / srcW));
            const i = (sy * srcW + sx) * 4;
            const alphaByte = data[i + 3];
            const a = alphaByte / 255;
            const linR = byteToLin[data[i]] * a + (1 - a);
            const linG = byteToLin[data[i + 1]] * a + (1 - a);
            const linB = byteToLin[data[i + 2]] * a + (1 - a);
            // Rec.709 linear luminance composited over white in linear light.
            const refl = 0.2126 * linR + 0.7152 * linG + 0.0722 * linB;
            const bi = by * w + bx;
            reflSum[bi] += refl;
            rSum[bi] += linR;
            gSum[bi] += linG;
            bSum[bi] += linB;
            alphaSum[bi] += alphaByte;
            count[bi]++;

            if (alphaByte >= 128) {
                const srgbLuma = Math.round(linearToSrgb(refl) * 255);
                histogram[srgbLuma]++;
                opaqueCount++;
                if (refl >= 0.88) whiteCount++;
                darkSumTotal += 1 - refl;
            } else {
                hasRawTransparency = true;
            }
        }
    }

    const sourceReflectance = new Float32Array(w * h);
    const sourceR = new Float32Array(w * h);
    const sourceG = new Float32Array(w * h);
    const sourceB = new Float32Array(w * h);
    const alphaGrid = new Float32Array(w * h);
    let hasTransparency = hasRawTransparency;
    for (let i = 0; i < w * h; i++) {
        if (count[i] > 0) {
            const invC = 1 / count[i];
            sourceReflectance[i] = reflSum[i] * invC;
            sourceR[i] = rSum[i] * invC;
            sourceG[i] = gSum[i] * invC;
            sourceB[i] = bSum[i] * invC;
            alphaGrid[i] = alphaSum[i] * invC;
        } else {
            sourceReflectance[i] = 1;
            sourceR[i] = 1;
            sourceG[i] = 1;
            sourceB[i] = 1;
            alphaGrid[i] = 0;
        }
        if (alphaGrid[i] < 128) hasTransparency = true;
    }

    // Preserve native-resolution alpha ONLY when transparent pixels exist so thin cutouts
    // (e.g. a 0.6 mm seam on an 1800 mm wall) are never erased by downsampling to MAX_FIELD_DIM.
    let nativeAlpha: Uint8Array | null = null;
    if (hasRawTransparency) {
        nativeAlpha = new Uint8Array(srcW * srcH);
        for (let i = 0; i < srcW * srcH; i++) {
            nativeAlpha[i] = data[i * 4 + 3];
        }
    }

    const sat = buildSummedArea(sourceReflectance, w, h);
    let satR: Float64Array | null = null;
    let satG: Float64Array | null = null;
    let satB: Float64Array | null = null;
    const ensureRgbSats = () => {
        if (!satR) {
            satR = buildSummedArea(sourceR, w, h);
            satG = buildSummedArea(sourceG, w, h);
            satB = buildSummedArea(sourceB, w, h);
        }
    };
    const pxPerMmX = w / widthMm;
    const pxPerMmY = h / heightMm;
    const nativePxPerMmX = srcW / widthMm;
    const nativePxPerMmY = srcH / heightMm;

    // Percentile levels (0.5% tails) for smart initialization.
    let suggestedBlackPoint = 0;
    let suggestedWhitePoint = 100;
    if (opaqueCount > 0) {
        const tail = opaqueCount * 0.005;
        let low = 0;
        for (let s = histogram[0]; s < tail && low < 255; s += histogram[++low]);
        let high = 255;
        for (let s = histogram[255]; s < tail && high > 0; s += histogram[--high]);
        suggestedBlackPoint = Math.min(85, Math.floor(((low / 255) * 100) / 5) * 5);
        suggestedWhitePoint = Math.max(suggestedBlackPoint + 10, Math.min(100, Math.ceil(((high / 255) * 100) / 5) * 5));
    }

    // Sobel structure tensor on a quick downsampled lightness grid to suggest strong scanline angles.
    const candidateAnglesDeg = computeCandidateAngles(sourceReflectance, w, h);

    return {
        widthMm,
        heightMm,
        gridW: w,
        gridH: h,
        pxPerMmX,
        pxPerMmY,
        nativePxPerMmX,
        nativePxPerMmY,
        sourceReflectance,
        sourceR,
        sourceG,
        sourceB,
        alphaGrid,
        whiteFraction: opaqueCount > 0 ? whiteCount / opaqueCount : 1,
        meanDarkness: opaqueCount > 0 ? darkSumTotal / opaqueCount : 0,
        suggestedBlackPoint,
        suggestedWhitePoint,
        candidateAnglesDeg,
        hasTransparency,
        sampleSourceReflectance(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number): number {
            return querySummedArea(sat, w, h, x0Mm * pxPerMmX, y0Mm * pxPerMmY, x1Mm * pxPerMmX, y1Mm * pxPerMmY);
        },
        sampleSourceRgb(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number): [number, number, number] {
            ensureRgbSats();
            const gx0 = x0Mm * pxPerMmX;
            const gy0 = y0Mm * pxPerMmY;
            const gx1 = x1Mm * pxPerMmX;
            const gy1 = y1Mm * pxPerMmY;
            return [
                querySummedArea(satR!, w, h, gx0, gy0, gx1, gy1),
                querySummedArea(satG!, w, h, gx0, gy0, gx1, gy1),
                querySummedArea(satB!, w, h, gx0, gy0, gx1, gy1),
            ];
        },
        sourceReflectanceAt(xMm: number, yMm: number, footprintMm: number): number {
            const half = footprintMm * 0.5;
            return querySummedArea(
                sat,
                w,
                h,
                (xMm - half) * pxPerMmX,
                (yMm - half) * pxPerMmY,
                (xMm + half) * pxPerMmX,
                (yMm + half) * pxPerMmY,
            );
        },
        alphaAt(xMm: number, yMm: number): number {
            if (nativeAlpha) {
                const px = Math.max(0, Math.min(srcW - 1, Math.floor(xMm * nativePxPerMmX)));
                const py = Math.max(0, Math.min(srcH - 1, Math.floor(yMm * nativePxPerMmY)));
                return nativeAlpha[py * srcW + px];
            }
            const px = Math.max(0, Math.min(w - 1, Math.floor(xMm * pxPerMmX)));
            const py = Math.max(0, Math.min(h - 1, Math.floor(yMm * pxPerMmY)));
            return alphaGrid[py * w + px];
        },
    };
}

/** Finds dominant edge/gradient orientation using a Sobel structure tensor, snapped to 15° steps. */
function computeCandidateAngles(sourceReflectance: Float32Array, w: number, h: number): number[] {
    const stride = Math.max(1, Math.floor(Math.max(w, h) / 160));
    let jxx = 0;
    let jyy = 0;
    let jxy = 0;
    for (let y = stride; y < h - stride; y += stride) {
        for (let x = stride; x < w - stride; x += stride) {
            const tl = linearToSrgb(sourceReflectance[(y - stride) * w + (x - stride)]);
            const tc = linearToSrgb(sourceReflectance[(y - stride) * w + x]);
            const tr = linearToSrgb(sourceReflectance[(y - stride) * w + (x + stride)]);
            const ml = linearToSrgb(sourceReflectance[y * w + (x - stride)]);
            const mr = linearToSrgb(sourceReflectance[y * w + (x + stride)]);
            const bl = linearToSrgb(sourceReflectance[(y + stride) * w + (x - stride)]);
            const bc = linearToSrgb(sourceReflectance[(y + stride) * w + x]);
            const br = linearToSrgb(sourceReflectance[(y + stride) * w + (x + stride)]);
            const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
            const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
            jxx += gx * gx;
            jyy += gy * gy;
            jxy += gx * gy;
        }
    }
    // Dominant gradient angle (where image changes fastest — running scanlines along this direction
    // gives finer resolution along the high-frequency axis).
    const gradRad = 0.5 * Math.atan2(2 * jxy, jxx - jyy);
    const snap15 = (deg: number) => {
        let a = Math.round(deg / 15) * 15;
        while (a > 90) a -= 180;
        while (a <= -90) a += 180;
        return a === -90 ? 90 : a;
    };
    const domGrad = snap15((gradRad * 180) / Math.PI);
    const domEdge = snap15(domGrad + 90);

    const out: number[] = [0];
    for (const a of [domGrad, 45, -45, domEdge]) {
        if (!out.includes(a)) out.push(a);
    }
    return out.slice(0, 4);
}

/**
 * Applies brightness, contrast, black/white levels, gamma, and optional unsharp detail boost
 * to a LinearSourceField, then resamples into a scanline-aligned rotated (u, v) summed-area table.
 */
export function createRotatedTargetField(
    source: LinearSourceField,
    tone: RasterFieldOpts,
    angleDeg: number,
    detailSigmaMm = 3.0,
): RotatedTargetField {
    const { gridW: w, gridH: h, sourceReflectance, alphaGrid, widthMm, heightMm, pxPerMmX, pxPerMmY } = source;
    const { brightness, contrast, blackPoint, whitePoint, gamma, detailBoost = 0 } = tone;

    // 1. Apply tone adjustments in perceptual lightness (matching user expectations of sliders)
    //    and convert cleanly back to linear reflectance.
    const lightness = new Float32Array(w * h);
    const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));
    const hasLevels = blackPoint > 0 || whitePoint < 1;
    const hasTone = brightness !== 0 || contrast !== 0 || hasLevels || gamma !== 1;

    for (let i = 0; i < w * h; i++) {
        let l = linearToSrgb(sourceReflectance[i]);
        if (hasTone) {
            let luma = l * 255 + brightness * (128 / 100);
            if (contrast !== 0) luma = contrastFactor * (luma - 127.5) + 127.5;
            let t = Math.max(0, Math.min(255, luma)) / 255;
            t = whitePoint > blackPoint
                ? (Math.max(blackPoint, Math.min(whitePoint, t)) - blackPoint) / (whitePoint - blackPoint)
                : 0.5;
            let dark = 1 - t;
            if (gamma !== 1) dark = Math.pow(Math.max(0, Math.min(1, dark)), gamma);
            l = 1 - dark;
        }
        lightness[i] = l;
    }

    // 2. Optional local-detail unsharp mask in perceptual lightness to preserve features through
    //    coarse scanlines.
    if (detailBoost > 0.005) {
        const blurred = lightness.slice();
        const sigmaPx = Math.max(0.5, detailSigmaMm * Math.min(pxPerMmX, pxPerMmY));
        gaussianBlurInPlace(blurred, w, h, sigmaPx);
        for (let i = 0; i < w * h; i++) {
            const boosted = lightness[i] + detailBoost * (lightness[i] - blurred[i]);
            lightness[i] = Math.max(0, Math.min(1, boosted));
        }
    }

    const targetReflectance = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        targetReflectance[i] = srgbToLinear(lightness[i]);
    }

    // 3. Fast path for exact 0° horizontal scanlines (no resampling needed).
    const angleRad = (angleDeg * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    if (Math.abs(angleDeg) < 1e-6) {
        const targetSat = buildSummedArea(targetReflectance, w, h);
        const sourceSat = buildSummedArea(sourceReflectance, w, h);
        const alphaSat = buildSummedArea(alphaGrid, w, h);
        return {
            angleRad: 0,
            cosA: 1,
            sinA: 0,
            uMin: 0,
            uMax: widthMm,
            vMin: 0,
            vMax: heightMm,
            meanReflectanceUV: (u0, v0, u1, v1) =>
                querySummedArea(targetSat, w, h, u0 * pxPerMmX, v0 * pxPerMmY, u1 * pxPerMmX, v1 * pxPerMmY),
            meanAlphaUV: (u0, v0, u1, v1) =>
                querySummedArea(alphaSat, w, h, u0 * pxPerMmX, v0 * pxPerMmY, u1 * pxPerMmX, v1 * pxPerMmY),
            meanSourceReflectanceUV: (u0, v0, u1, v1) =>
                querySummedArea(sourceSat, w, h, u0 * pxPerMmX, v0 * pxPerMmY, u1 * pxPerMmX, v1 * pxPerMmY),
        };
    }

    // 4. General rotated scanlines: resample into (u, v) frame with bilinear interpolation so
    //    half-band queries remain exact O(1) SAT lookups.
    const corners: [number, number][] = [
        [0, 0],
        [widthMm, 0],
        [widthMm, heightMm],
        [0, heightMm],
    ];
    let uMin = Infinity;
    let uMax = -Infinity;
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const [cx, cy] of corners) {
        const u = cx * cosA + cy * sinA;
        const v = -cx * sinA + cy * cosA;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
    }

    const spanU = Math.max(1e-3, uMax - uMin);
    const spanV = Math.max(1e-3, vMax - vMin);
    const nativePpm = Math.min(pxPerMmX, pxPerMmY);
    const rotPpm = Math.min(nativePpm, MAX_ROTATED_DIM / Math.max(spanU, spanV));
    const rw = Math.max(2, Math.round(spanU * rotPpm));
    const rh = Math.max(2, Math.round(spanV * rotPpm));

    const rotTarget = new Float32Array(rw * rh);
    const rotSource = new Float32Array(rw * rh);
    const rotAlpha = new Float32Array(rw * rh);

    const du = spanU / rw;
    const dv = spanV / rh;

    for (let iv = 0; iv < rh; iv++) {
        const v = vMin + (iv + 0.5) * dv;
        const baseX = -v * sinA;
        const baseY = v * cosA;
        const rowOff = iv * rw;
        for (let iu = 0; iu < rw; iu++) {
            const u = uMin + (iu + 0.5) * du;
            const xMm = baseX + u * cosA;
            const yMm = baseY + u * sinA;
            if (xMm < 0 || xMm > widthMm || yMm < 0 || yMm > heightMm) {
                rotTarget[rowOff + iu] = 1;
                rotSource[rowOff + iu] = 1;
                rotAlpha[rowOff + iu] = 0;
                continue;
            }
            const fx = xMm * pxPerMmX - 0.5;
            const fy = yMm * pxPerMmY - 0.5;
            const x0 = Math.max(0, Math.min(w - 1, Math.floor(fx)));
            const y0 = Math.max(0, Math.min(h - 1, Math.floor(fy)));
            const x1 = Math.min(w - 1, x0 + 1);
            const y1 = Math.min(h - 1, y0 + 1);
            const tx = Math.max(0, Math.min(1, fx - x0));
            const ty = Math.max(0, Math.min(1, fy - y0));

            const i00 = y0 * w + x0;
            const i10 = y0 * w + x1;
            const i01 = y1 * w + x0;
            const i11 = y1 * w + x1;

            const w00 = (1 - tx) * (1 - ty);
            const w10 = tx * (1 - ty);
            const w01 = (1 - tx) * ty;
            const w11 = tx * ty;

            rotTarget[rowOff + iu] =
                targetReflectance[i00] * w00 +
                targetReflectance[i10] * w10 +
                targetReflectance[i01] * w01 +
                targetReflectance[i11] * w11;
            rotSource[rowOff + iu] =
                sourceReflectance[i00] * w00 +
                sourceReflectance[i10] * w10 +
                sourceReflectance[i01] * w01 +
                sourceReflectance[i11] * w11;
            rotAlpha[rowOff + iu] =
                alphaGrid[i00] * w00 +
                alphaGrid[i10] * w10 +
                alphaGrid[i01] * w01 +
                alphaGrid[i11] * w11;
        }
    }

    const targetSat = buildSummedArea(rotTarget, rw, rh);
    const sourceSat = buildSummedArea(rotSource, rw, rh);
    const alphaSat = buildSummedArea(rotAlpha, rw, rh);
    const rPpmU = rw / spanU;
    const rPpmV = rh / spanV;

    return {
        angleRad,
        cosA,
        sinA,
        uMin,
        uMax,
        vMin,
        vMax,
        meanReflectanceUV: (u0, v0, u1, v1) =>
            querySummedArea(targetSat, rw, rh, (u0 - uMin) * rPpmU, (v0 - vMin) * rPpmV, (u1 - uMin) * rPpmU, (v1 - vMin) * rPpmV),
        meanAlphaUV: (u0, v0, u1, v1) =>
            querySummedArea(alphaSat, rw, rh, (u0 - uMin) * rPpmU, (v0 - vMin) * rPpmV, (u1 - uMin) * rPpmU, (v1 - vMin) * rPpmV),
        meanSourceReflectanceUV: (u0, v0, u1, v1) =>
            querySummedArea(sourceSat, rw, rh, (u0 - uMin) * rPpmU, (v0 - vMin) * rPpmV, (u1 - uMin) * rPpmU, (v1 - vMin) * rPpmV),
    };
}

/**
 * Legacy RasterField used by spiral, hatch, edges, and contours renderers.
 * Precomputes a darkness field from an image with a summed-area table for O(1) area queries.
 */
export function createRasterField(
    imageData: ImageData,
    widthMm: number,
    heightMm: number,
    opts: RasterFieldOpts,
): RasterField {
    const { data, width: srcW, height: srcH } = imageData;
    const { brightness, contrast, blackPoint, whitePoint, gamma } = opts;

    const scale = Math.min(1, MAX_FIELD_DIM / Math.max(srcW, srcH));
    const w = Math.max(1, Math.round(srcW * scale));
    const h = Math.max(1, Math.round(srcH * scale));

    const darkSum = new Float64Array(w * h);
    const sourceSum = new Float64Array(w * h);
    const alphaSum = new Float64Array(w * h);
    const count = new Uint32Array(w * h);

    const contrastFactor = (259 * (contrast + 255)) / (255 * (259 - contrast));

    for (let sy = 0; sy < srcH; sy++) {
        const by = Math.min(h - 1, Math.floor((sy * h) / srcH));
        for (let sx = 0; sx < srcW; sx++) {
            const bx = Math.min(w - 1, Math.floor((sx * w) / srcW));
            const i = (sy * srcW + sx) * 4;
            const a = data[i + 3] / 255;
            // Composite against white so transparent areas read as white (not black).
            let luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            luma = luma * a + 255 * (1 - a);
            const bi = by * w + bx;
            sourceSum[bi] += 1 - luma / 255;
            luma += brightness * (128 / 100);
            if (contrast !== 0) luma = contrastFactor * (luma - 127.5) + 127.5;
            let t = Math.max(0, Math.min(255, luma)) / 255;
            t = whitePoint > blackPoint
                ? (Math.max(blackPoint, Math.min(whitePoint, t)) - blackPoint) / (whitePoint - blackPoint)
                : 0.5;
            let darkness = 1 - t;
            if (gamma !== 1) darkness = Math.pow(darkness, gamma);
            darkSum[bi] += darkness;
            alphaSum[bi] += data[i + 3];
            count[bi]++;
        }
    }

    const grid = new Float32Array(w * h);
    const sourceGrid = new Float32Array(w * h);
    const alphaGrid = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        if (count[i] > 0) {
            grid[i] = darkSum[i] / count[i];
            sourceGrid[i] = sourceSum[i] / count[i];
            alphaGrid[i] = alphaSum[i] / count[i];
        }
    }

    const sat = buildSummedArea(grid, w, h);
    const sourceSat = buildSummedArea(sourceGrid, w, h);

    const pxPerMmX = w / widthMm;
    const pxPerMmY = h / heightMm;

    function averageDarkness(x0Mm: number, y0Mm: number, x1Mm: number, y1Mm: number, table = sat): number {
        return querySummedArea(table, w, h, x0Mm * pxPerMmX, y0Mm * pxPerMmY, x1Mm * pxPerMmX, y1Mm * pxPerMmY);
    }

    return {
        gridW: w,
        gridH: h,
        grid,
        pxPerMmX,
        pxPerMmY,
        averageDarkness: (x0Mm, y0Mm, x1Mm, y1Mm) => averageDarkness(x0Mm, y0Mm, x1Mm, y1Mm),
        darknessAt(xMm: number, yMm: number, footprintMm: number): number {
            const half = footprintMm / 2;
            return averageDarkness(xMm - half, yMm - half, xMm + half, yMm + half);
        },
        sourceDarknessAt(xMm: number, yMm: number, footprintMm: number): number {
            const half = footprintMm / 2;
            return averageDarkness(xMm - half, yMm - half, xMm + half, yMm + half, sourceSat);
        },
        alphaAt(xMm: number, yMm: number): number {
            const px = Math.max(0, Math.min(w - 1, Math.floor(xMm * pxPerMmX)));
            const py = Math.max(0, Math.min(h - 1, Math.floor(yMm * pxPerMmY)));
            return alphaGrid[py * w + px];
        },
    };
}
