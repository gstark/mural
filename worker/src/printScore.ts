// Multi-scale perceptual quality scoring for Mural prints.
// Always compares the physically simulated print (rendered from the exact emitted commands
// using the unified PenPhysics model) against the UNMODIFIED source image in linear reflectance,
// so optimizing tone controls (gamma, contrast, black/white point, detail boost) can never
// game the objective.

import { LinearSourceField, RasterField } from './rasterField';
import { PenPhysics, linearToSrgb, resolvePenPhysics, srgbToLinear } from './penModel';
import {
    areaResampleChannel,
    defaultViewingDistanceM,
    gaussianBlurInPlace,
    maxResampleChannel,
    parseCommandStrokes,
    rasterizeDoseGrid,
} from './commandRasterizer';

export type ScoreBounds = { left: number; top: number; right: number; bottom: number };

export interface PrintScoreBreakdown {
    /** Weighted composite perceptual error in [0, 1] (lower is better). */
    total: number;
    /** Far viewing-distance lightness RMSE (overall tonal accuracy). */
    toneFar: number;
    /** Near viewing-distance lightness RMSE (local tonal accuracy). */
    toneNear: number;
    /** Near-scale structural dissimilarity (1 - mean SSIM; rewards crisp edges & facial structure). */
    ssim: number;
    /** Halftone carrier / scanline striping visibility in smooth source regions. */
    stripe: number;
    /** Highlight cleanliness error in bright source regions (L > 0.92). */
    highlight: number;
    /** Paper soaking / over-inking penalty where dose exceeds pen maxPasses. */
    soak: number;
    /** Peak accumulated ink passes anywhere on the canvas. */
    maxDose: number;
    /** Fraction of inked pixels exceeding pen maxPasses. */
    soakFraction: number;
}

export interface EvaluatePrintScoreOptions {
    bounds: ScoreBounds;
    /** Viewing distance in meters (defaults to canvas-diagonal-scaled distance). */
    viewingDistanceM?: number;
    /** Maximum scoring grid dimension in pixels (smaller = faster during coarse optimization). */
    maxGridPx?: number;
    /** Maximum px/mm resolution for scoring grid. */
    maxPxPerMm?: number;
}

/**
 * Evaluates the multi-scale perceptual quality of a command stream against the UNMODIFIED
 * linear-light source field using the unified PenPhysics model.
 */
export function evaluatePrintScore(
    commands: string[],
    source: LinearSourceField,
    physics: PenPhysics,
    options: EvaluatePrintScoreOptions,
): PrintScoreBreakdown {
    const { widthMm, heightMm } = source;
    const maxGridPx = options.maxGridPx ?? 720;
    const maxPxPerMm = options.maxPxPerMm ?? 2.0;
    const maxDim = Math.max(widthMm, heightMm, 1);
    const pxPerMm = Math.min(maxPxPerMm, maxGridPx / maxDim);
    const w = Math.max(1, Math.round(widthMm * pxPerMm));
    const h = Math.max(1, Math.round(heightMm * pxPerMm));

    // Resolve wide markers at ~1.25-1.5 px/mm before linear-light downsampling so dense
    // overlapping zig-zag legs on large 1.5-2.0 m walls match the periodic LUT accurately.
    const desiredRasterPpm = Math.min(1.5, 2.5 / Math.max(0.5, physics.effectiveWidthMm));
    const maxRasterDim = maxGridPx >= 560 ? 2500 : 1200;
    const rasterPxPerMm = Math.max(pxPerMm, Math.min(desiredRasterPpm, maxRasterDim / maxDim));

    const parsed = parseCommandStrokes(commands);
    const doseGrid = rasterizeDoseGrid(parsed, widthMm, heightMm, rasterPxPerMm, physics);
    const { width: rw, height: rh, dose: rDose, physicalPasses: rPasses, maxDose, soakFraction } = doseGrid;

    // 1. Physical print linear reflectance computed at rasterPxPerMm, then area-downsampled in linear light.
    const rawPrintRefl = new Float32Array(rw * rh);
    const logOneMinusAlpha = Math.log(Math.max(1e-6, 1 - physics.singlePassOpacity));
    const inkR = physics.inkReflectance;
    for (let i = 0; i < rDose.length; i++) {
        const d = rDose[i];
        const trans = d <= 0 ? 1 : Math.exp(logOneMinusAlpha * d);
        rawPrintRefl[i] = inkR + (1 - inkR) * trans;
    }
    const printNear = areaResampleChannel(rawPrintRefl, rw, rh, w, h);
    const physicalPasses = maxResampleChannel(rPasses, rw, rh, w, h);

    // 2. Unmodified source linear reflectance sampled on the exact same grid.
    const srcNear = new Float32Array(w * h);
    const cellMm = 1 / pxPerMm;
    for (let iy = 0; iy < h; iy++) {
        const y0 = iy * cellMm;
        const y1 = y0 + cellMm;
        const row = iy * w;
        for (let ix = 0; ix < w; ix++) {
            const x0 = ix * cellMm;
            srcNear[row + ix] = source.sampleSourceReflectance(x0, y0, x0 + cellMm, y1);
        }
    }

    // 3. Scale near & far eye filters to viewing distance / physical canvas size.
    const distM = options.viewingDistanceM ?? defaultViewingDistanceM(widthMm, heightMm);
    const diagMm = Math.hypot(widthMm, heightMm);
    const sigmaNearMm = Math.max(0.75, Math.min(2.2, 0.45 * distM, 0.0018 * diagMm + 0.55));
    const sigmaFarMm = Math.max(1.8, Math.min(5.5, 1.15 * distM, 0.0042 * diagMm + 1.2));

    const printFar = printNear.slice();
    const srcFar = srcNear.slice();

    gaussianBlurInPlace(printNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(srcNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(printFar, w, h, sigmaFarMm * pxPerMm);
    gaussianBlurInPlace(srcFar, w, h, sigmaFarMm * pxPerMm);

    // Fast reflectance -> perceptual lightness LUT.
    const toL = new Float32Array(2049);
    for (let i = 0; i <= 2048; i++) toL[i] = linearToSrgb(i / 2048);
    const reflToL = (r: number) => toL[Math.max(0, Math.min(2048, Math.round(r * 2048)))];

    const lPrintNear = new Float32Array(w * h);
    const lSrcNear = new Float32Array(w * h);
    const lPrintFar = new Float32Array(w * h);
    const lSrcFar = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        lPrintNear[i] = reflToL(printNear[i]);
        lSrcNear[i] = reflToL(srcNear[i]);
        lPrintFar[i] = reflToL(printFar[i]);
        lSrcFar[i] = reflToL(srcFar[i]);
    }

    // 4. Local means, variances, and covariances:
    //    - SSIM runs on the viewing-distance fused image (lPrintFar vs lSrcFar) so halftone structure
    //      is judged on preserved image structure & edges rather than raw individual ink strokes.
    //    - Striping visibility runs on the near image (lPrintNear vs lSrcNear) to catch visible scanlines.
    const ssimSigmaPx = Math.max(1.5, sigmaFarMm * 1.6 * pxPerMm);
    const muP = lPrintFar.slice();
    const muS = lSrcFar.slice();
    const p2 = new Float32Array(w * h);
    const s2 = new Float32Array(w * h);
    const ps = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const pv = lPrintFar[i];
        const sv = lSrcFar[i];
        p2[i] = pv * pv;
        s2[i] = sv * sv;
        ps[i] = pv * sv;
    }
    gaussianBlurInPlace(muP, w, h, ssimSigmaPx);
    gaussianBlurInPlace(muS, w, h, ssimSigmaPx);
    gaussianBlurInPlace(p2, w, h, ssimSigmaPx);
    gaussianBlurInPlace(s2, w, h, ssimSigmaPx);
    gaussianBlurInPlace(ps, w, h, ssimSigmaPx);

    // Near-scale local variance for carrier/striping detection in smooth regions.
    const nearSigmaPx = Math.max(1.2, sigmaNearMm * 2.0 * pxPerMm);
    const muPNear = lPrintNear.slice();
    const muSNear = lSrcNear.slice();
    const p2Near = new Float32Array(w * h);
    const s2Near = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        p2Near[i] = lPrintNear[i] * lPrintNear[i];
        s2Near[i] = lSrcNear[i] * lSrcNear[i];
    }
    gaussianBlurInPlace(muPNear, w, h, nearSigmaPx);
    gaussianBlurInPlace(muSNear, w, h, nearSigmaPx);
    gaussianBlurInPlace(p2Near, w, h, nearSigmaPx);
    gaussianBlurInPlace(s2Near, w, h, nearSigmaPx);

    const { bounds } = options;
    const ix0 = Math.max(0, Math.floor(bounds.left * pxPerMm));
    const ix1 = Math.min(w, Math.ceil(bounds.right * pxPerMm));
    const iy0 = Math.max(0, Math.floor(bounds.top * pxPerMm));
    const iy1 = Math.min(h, Math.ceil(bounds.bottom * pxPerMm));

    const C1 = 0.01 * 0.01;
    const C2 = 0.03 * 0.03;
    const soakLimit = physics.maxPasses;

    let sumFar = 0;
    let sumNear = 0;
    let sumSsim = 0;
    let sumStripe = 0;
    let smoothCount = 0;
    let sumHighlight = 0;
    let highlightCount = 0;
    let sumSoak = 0;
    let inkedCount = 0;
    let count = 0;

    for (let iy = iy0; iy < iy1; iy++) {
        const row = iy * w;
        for (let ix = ix0; ix < ix1; ix++) {
            const i = row + ix;
            const dFar = lPrintFar[i] - lSrcFar[i];
            const dNear = lPrintNear[i] - lSrcNear[i];
            sumFar += dFar * dFar;
            sumNear += dNear * dNear;

            const mp = muP[i];
            const ms = muS[i];
            const varP = Math.max(0, p2[i] - mp * mp);
            const varS = Math.max(0, s2[i] - ms * ms);
            const covPS = ps[i] - mp * ms;
            const ssimVal = ((2 * mp * ms + C1) * (2 * covPS + C2))
                / ((mp * mp + ms * ms + C1) * (varP + varS + C2));
            sumSsim += Math.max(-1, Math.min(1, ssimVal));

            // Smooth-region excess variance at near scale catches visible scanline banding & sawtooth noise.
            const varPNear = Math.max(0, p2Near[i] - muPNear[i] * muPNear[i]);
            const varSNear = Math.max(0, s2Near[i] - muSNear[i] * muSNear[i]);
            if (varSNear < 0.004) {
                sumStripe += Math.max(0, varPNear - varSNear);
                smoothCount++;
            }

            if (lSrcFar[i] > 0.92) {
                sumHighlight += dFar * dFar;
                highlightCount++;
            }

            const pVal = physicalPasses[i];
            if (pVal >= 0.2) {
                inkedCount++;
                if (pVal > soakLimit) {
                    const excess = (pVal - soakLimit) / Math.max(0.5, soakLimit);
                    sumSoak += Math.min(1, excess * excess);
                }
            }
            count++;
        }
    }

    if (count === 0) {
        return {
            total: 0,
            toneFar: 0,
            toneNear: 0,
            ssim: 0,
            stripe: 0,
            highlight: 0,
            soak: 0,
            maxDose,
            soakFraction,
        };
    }

    const toneFar = Math.sqrt(sumFar / count);
    const toneNear = Math.sqrt(sumNear / count);
    const ssimErr = Math.max(0, Math.min(1, 1 - sumSsim / count));
    const stripe = smoothCount > 0 ? Math.min(1, Math.sqrt(sumStripe / smoothCount) * 2.5) : 0;
    const highlight = highlightCount > 0 ? Math.sqrt(sumHighlight / highlightCount) : 0;
    const soak = inkedCount > 0 ? Math.min(1, Math.sqrt(sumSoak / inkedCount)) : 0;

    const toneCombined = 0.6 * toneFar + 0.4 * toneNear;
    const total = Math.min(
        1,
        0.42 * toneCombined +
        0.30 * ssimErr +
        0.13 * stripe +
        0.08 * highlight +
        0.07 * soak,
    );

    return {
        total,
        toneFar,
        toneNear,
        ssim: ssimErr,
        stripe,
        highlight,
        soak,
        maxDose,
        soakFraction,
    };
}

// ---------------------------------------------------------------------------
// Legacy compatibility exports (retained for printScore.test.ts)
// ---------------------------------------------------------------------------

const EYE_SIGMA_MM = 1.0;
const MAX_PX_PER_MM = 2;
const MAX_GRID_PX = 1400;

/** Draws the pen-down lines of the commands into a grid of ink coverage (0..1). */
export function rasterizePrint(commands: string[], gridW: number, gridH: number, pxPerMm: number, penWidthMm: number): Float32Array {
    const ink = new Float32Array(gridW * gridH);
    const r = (penWidthMm / 2) * pxPerMm;
    let penDown = false;
    let x0 = NaN;
    let y0 = NaN;
    for (const line of commands) {
        const c = line[0];
        if (c === 'd' || c === 'h' || line.length === 0) continue;
        if (c === 'p') { penDown = line[1] === '1'; continue; }
        const space = line.indexOf(' ');
        const x1 = parseFloat(line.slice(0, space)) * pxPerMm;
        const y1 = parseFloat(line.slice(space + 1)) * pxPerMm;
        if (penDown && !Number.isNaN(x0)) {
            const dx = x1 - x0;
            const dy = y1 - y0;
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

export function gaussianBlur(data: Float32Array, w: number, h: number, sigmaPx: number) {
    gaussianBlurInPlace(data, w, h, sigmaPx);
}

/**
 * Legacy single-scale tone error against a RasterField (retained for existing tests).
 */
export function printToneError(
    commands: string[],
    field: RasterField,
    widthMm: number,
    heightMm: number,
    penWidthMm: number,
    bounds: ScoreBounds,
): number {
    const pxPerMm = Math.min(MAX_PX_PER_MM, MAX_GRID_PX / Math.max(widthMm, heightMm));
    const physics = resolvePenPhysics(null, penWidthMm);
    const parsed = parseCommandStrokes(commands);
    const doseGrid = rasterizeDoseGrid(parsed, widthMm, heightMm, pxPerMm, physics);
    const { width: w, height: h, dose } = doseGrid;
    const print = new Float32Array(w * h);
    const logOneMinusAlpha = Math.log(Math.max(1e-6, 1 - physics.singlePassOpacity));
    for (let i = 0; i < w * h; i++) {
        const d = dose[i];
        const trans = d <= 0 ? 1 : Math.exp(logOneMinusAlpha * d);
        print[i] = physics.inkReflectance + (1 - physics.inkReflectance) * trans;
    }

    const toReflectance = new Float32Array(1025);
    const toLightness = new Float32Array(1025);
    for (let i = 0; i <= 1024; i++) {
        toReflectance[i] = srgbToLinear(i / 1024);
        toLightness[i] = linearToSrgb(i / 1024);
    }
    const image = new Float32Array(w * h);
    const cell = 1 / pxPerMm;
    for (let iy = 0; iy < h; iy++) {
        for (let ix = 0; ix < w; ix++) {
            const darkness = field.darknessAt((ix + 0.5) * cell, (iy + 0.5) * cell, cell);
            image[iy * w + ix] = toReflectance[Math.round((1 - darkness) * 1024)];
        }
    }
    gaussianBlurInPlace(print, w, h, EYE_SIGMA_MM * pxPerMm);
    gaussianBlurInPlace(image, w, h, EYE_SIGMA_MM * pxPerMm);

    const ix0 = Math.max(0, Math.floor(bounds.left * pxPerMm));
    const ix1 = Math.min(w, Math.ceil(bounds.right * pxPerMm));
    const iy0 = Math.max(0, Math.floor(bounds.top * pxPerMm));
    const iy1 = Math.min(h, Math.ceil(bounds.bottom * pxPerMm));
    let sum = 0;
    let count = 0;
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
