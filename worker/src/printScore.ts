// Multi-scale perceptual quality scoring for Mural prints.
// Always compares the physically simulated print (rendered from the exact emitted commands
// using the unified PenPhysics model) against the UNMODIFIED source image in linear reflectance,
// so optimizing tone controls (gamma, contrast, black/white point, detail boost) can never
// game the objective.

import { LinearSourceField, RasterField } from './rasterField';
import { PenPhysics, linearToSrgb, resolvePenPhysics, srgbToLinear } from './penModel';
import { applyInkTransmittance, linearRgbLuminance, linearRgbToOklab, oklabDistSq } from './colorSpace';
import {
    areaResampleChannel,
    defaultViewingDistanceM,
    gaussianBlurInPlace,
    maxResampleChannel,
    parseCommandStrokes,
    rasterizeDoseGrid,
} from './commandRasterizer';

export type ScoreBounds = { left: number; top: number; right: number; bottom: number };

export type FeedbackIssue = 'tooDark' | 'tooLight' | 'harshLines' | 'moreDetail' | 'colorOff';

export interface OptimizeFeedback {
    /** Optional normalized [0..1] rectangle inside the drawing's bounds (omit for whole image). */
    region?: { x0: number; y0: number; x1: number; y1: number } | null;
    /** User-selected issues to address on the next optimization round. */
    issues: FeedbackIssue[];
}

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
    /** Optional far viewing-distance perceptual color ΔE error in OKLab (multi-color renders). */
    colorError?: number;
}

export interface CapturedPrintPreview {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
}

export interface EvaluatePrintScoreOptions {
    bounds: ScoreBounds;
    /** Viewing distance in meters (defaults to canvas-diagonal-scaled distance). */
    viewingDistanceM?: number;
    /** Maximum scoring grid dimension in pixels (smaller = faster during coarse optimization). */
    maxGridPx?: number;
    /** Maximum px/mm resolution for scoring grid. */
    maxPxPerMm?: number;
    /** Maximum preview thumbnail dimension in pixels when onPreview is provided (default 320). */
    previewMaxPx?: number;
    /** Optional callback receiving an RGBA thumbnail captured from the unblurred physical ink grid. */
    onPreview?: (preview: CapturedPrintPreview) => void;
    /** Optional user feedback region & issue constraints to prioritize during re-optimization. */
    feedback?: OptimizeFeedback | null;
}

interface ResolvedFeedback {
    active: boolean;
    hasRegion: boolean;
    fx0: number;
    fx1: number;
    fy0: number;
    fy1: number;
    tooDark: boolean;
    tooLight: boolean;
    harshLines: boolean;
    moreDetail: boolean;
    colorOff: boolean;
    issueCount: number;
}

function resolveFeedback(
    feedback: OptimizeFeedback | null | undefined,
    ix0: number,
    ix1: number,
    iy0: number,
    iy1: number,
    includeColor: boolean,
): ResolvedFeedback {
    const empty: ResolvedFeedback = {
        active: false,
        hasRegion: false,
        fx0: ix0,
        fx1: ix1,
        fy0: iy0,
        fy1: iy1,
        tooDark: false,
        tooLight: false,
        harshLines: false,
        moreDetail: false,
        colorOff: false,
        issueCount: 0,
    };
    if (!feedback) return empty;
    const issues = new Set(feedback.issues ?? []);
    const tooDark = issues.has('tooDark');
    const tooLight = !tooDark && issues.has('tooLight');
    const harshLines = issues.has('harshLines');
    const moreDetail = issues.has('moreDetail');
    const colorOff = includeColor && issues.has('colorOff');
    const issueCount =
        (tooDark ? 1 : 0) +
        (tooLight ? 1 : 0) +
        (harshLines ? 1 : 0) +
        (moreDetail ? 1 : 0) +
        (colorOff ? 1 : 0);

    let hasRegion = false;
    let fx0 = ix0;
    let fx1 = ix1;
    let fy0 = iy0;
    let fy1 = iy1;
    if (feedback.region) {
        const r = feedback.region;
        const rx0 = Math.max(0, Math.min(1, Math.min(r.x0, r.x1)));
        const rx1 = Math.max(0, Math.min(1, Math.max(r.x0, r.x1)));
        const ry0 = Math.max(0, Math.min(1, Math.min(r.y0, r.y1)));
        const ry1 = Math.max(0, Math.min(1, Math.max(r.y0, r.y1)));
        if (rx1 - rx0 >= 0.02 && ry1 - ry0 >= 0.02) {
            const bw = ix1 - ix0;
            const bh = iy1 - iy0;
            fx0 = Math.max(ix0, Math.floor(ix0 + rx0 * bw));
            fx1 = Math.min(ix1, Math.ceil(ix0 + rx1 * bw));
            fy0 = Math.max(iy0, Math.floor(iy0 + ry0 * bh));
            fy1 = Math.min(iy1, Math.ceil(iy0 + ry1 * bh));
            if (fx1 > fx0 && fy1 > fy0) hasRegion = true;
        }
    }

    const active = hasRegion || issueCount > 0;
    if (!active) return empty;
    return { active, hasRegion, fx0, fx1, fy0, fy1, tooDark, tooLight, harshLines, moreDetail, colorOff, issueCount };
}

function cropChannel(src: Float32Array, w: number, x0: number, y0: number, cw: number, ch: number): Float32Array {
    if (x0 === 0 && y0 === 0 && cw === w && ch * w === src.length) return src;
    const out = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++) {
        const srcOff = (y0 + y) * w + x0;
        out.set(src.subarray(srcOff, srcOff + cw), y * cw);
    }
    return out;
}

function resolvePreviewCrop(
    w: number,
    h: number,
    pxPerMm: number,
    bounds: ScoreBounds,
    maxPx: number,
): { x0: number; y0: number; cw: number; ch: number; pw: number; ph: number } {
    const padPx = Math.max(2, Math.round(Math.min(w, h) * 0.015));
    let x0 = Math.max(0, Math.floor(bounds.left * pxPerMm) - padPx);
    let y0 = Math.max(0, Math.floor(bounds.top * pxPerMm) - padPx);
    let x1 = Math.min(w, Math.ceil(bounds.right * pxPerMm) + padPx);
    let y1 = Math.min(h, Math.ceil(bounds.bottom * pxPerMm) + padPx);
    if (x1 - x0 < 8 || y1 - y0 < 8) {
        x0 = 0;
        y0 = 0;
        x1 = w;
        y1 = h;
    }
    const cw = Math.max(1, x1 - x0);
    const ch = Math.max(1, y1 - y0);
    const scale = Math.min(1, maxPx / Math.max(cw, ch, 1));
    const pw = Math.max(1, Math.round(cw * scale));
    const ph = Math.max(1, Math.round(ch * scale));
    return { x0, y0, cw, ch, pw, ph };
}

function captureMonoPreview(
    printRefl: Float32Array,
    w: number,
    h: number,
    pxPerMm: number,
    physics: PenPhysics,
    bounds: ScoreBounds,
    maxPx: number,
): CapturedPrintPreview {
    const { x0, y0, cw, ch, pw, ph } = resolvePreviewCrop(w, h, pxPerMm, bounds, maxPx);
    const cropped = cropChannel(printRefl, w, x0, y0, cw, ch);
    const sampled = cw === pw && ch === ph ? cropped : areaResampleChannel(cropped, cw, ch, pw, ph);
    const rgba = new Uint8ClampedArray(pw * ph * 4);
    const inkRefl = physics.inkReflectance;
    const denom = Math.max(1e-6, 1 - inkRefl);
    const [inkR, inkG, inkB] = physics.inkRgb;
    const inkType = physics.inkType;
    for (let i = 0; i < sampled.length; i++) {
        const trans = Math.max(0, Math.min(1, (sampled[i] - inkRefl) / denom));
        const lr = applyInkTransmittance(1, inkR, trans, inkType);
        const lg = applyInkTransmittance(1, inkG, trans, inkType);
        const lb = applyInkTransmittance(1, inkB, trans, inkType);
        const o = i * 4;
        rgba[o] = Math.round(linearToSrgb(lr) * 255);
        rgba[o + 1] = Math.round(linearToSrgb(lg) * 255);
        rgba[o + 2] = Math.round(linearToSrgb(lb) * 255);
        rgba[o + 3] = 255;
    }
    return { width: pw, height: ph, rgba };
}

function captureRgbPreview(
    rChan: Float32Array,
    gChan: Float32Array,
    bChan: Float32Array,
    w: number,
    h: number,
    pxPerMm: number,
    bounds: ScoreBounds,
    maxPx: number,
): CapturedPrintPreview {
    const { x0, y0, cw, ch, pw, ph } = resolvePreviewCrop(w, h, pxPerMm, bounds, maxPx);
    const cr = cropChannel(rChan, w, x0, y0, cw, ch);
    const cg = cropChannel(gChan, w, x0, y0, cw, ch);
    const cb = cropChannel(bChan, w, x0, y0, cw, ch);
    const sr = cw === pw && ch === ph ? cr : areaResampleChannel(cr, cw, ch, pw, ph);
    const sg = cw === pw && ch === ph ? cg : areaResampleChannel(cg, cw, ch, pw, ph);
    const sb = cw === pw && ch === ph ? cb : areaResampleChannel(cb, cw, ch, pw, ph);
    const rgba = new Uint8ClampedArray(pw * ph * 4);
    for (let i = 0; i < sr.length; i++) {
        const o = i * 4;
        rgba[o] = Math.round(linearToSrgb(sr[i]) * 255);
        rgba[o + 1] = Math.round(linearToSrgb(sg[i]) * 255);
        rgba[o + 2] = Math.round(linearToSrgb(sb[i]) * 255);
        rgba[o + 3] = 255;
    }
    return { width: pw, height: ph, rgba };
}

function computeViewingSigmas(
    widthMm: number,
    heightMm: number,
    bounds: ScoreBounds,
    viewingDistanceM?: number,
): { sigmaNearMm: number; sigmaFarMm: number } {
    const bw = bounds.right - bounds.left;
    const bh = bounds.bottom - bounds.top;
    const drawW = bw > 1 ? bw : widthMm;
    const drawH = bh > 1 ? bh : heightMm;
    const diagMm = Math.hypot(drawW, drawH);
    const distM = viewingDistanceM ?? defaultViewingDistanceM(drawW, drawH);
    const sizeFactor = Math.max(0.48, Math.min(1.0, diagMm / 650));
    const sigmaNearMm = Math.max(
        0.42,
        Math.min(2.2, Math.max(0.75 * sizeFactor, Math.min(0.45 * distM, 0.0018 * diagMm + 0.55 * sizeFactor))),
    );
    const sigmaFarMm = Math.max(
        0.95,
        Math.min(5.5, Math.max(1.8 * sizeFactor, Math.min(1.15 * distM, 0.0042 * diagMm + 1.2 * sizeFactor))),
    );
    return { sigmaNearMm, sigmaFarMm };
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

    if (options.onPreview) {
        options.onPreview(
            captureMonoPreview(printNear, w, h, pxPerMm, physics, options.bounds, options.previewMaxPx ?? 320),
        );
    }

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

    // 3. Scale near & far eye filters to viewing distance / physical drawing size.
    const { sigmaNearMm, sigmaFarMm } = computeViewingSigmas(
        widthMm,
        heightMm,
        options.bounds,
        options.viewingDistanceM,
    );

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
    const fb = resolveFeedback(options.feedback, ix0, ix1, iy0, iy1, false);

    let sumFar = 0;
    let sumNear = 0;
    let sumSsim = 0;
    let sumStripe = 0;
    let smoothWeight = 0;
    let sumHighlight = 0;
    let highlightCount = 0;
    let sumSoak = 0;
    let inkedCount = 0;
    let weightSum = 0;
    let focusPenaltySum = 0;
    let focusCount = 0;

    for (let iy = iy0; iy < iy1; iy++) {
        const row = iy * w;
        const rowInFocus = fb.active && iy >= fb.fy0 && iy < fb.fy1;
        for (let ix = ix0; ix < ix1; ix++) {
            const i = row + ix;
            const inFocus = rowInFocus && ix >= fb.fx0 && ix < fb.fx1;
            const wPx = fb.hasRegion && inFocus ? 4.0 : 1.0;

            const dFar = lPrintFar[i] - lSrcFar[i];
            const dNear = lPrintNear[i] - lSrcNear[i];
            sumFar += wPx * dFar * dFar;
            sumNear += wPx * dNear * dNear;

            const mp = muP[i];
            const ms = muS[i];
            const varP = Math.max(0, p2[i] - mp * mp);
            const varS = Math.max(0, s2[i] - ms * ms);
            const covPS = ps[i] - mp * ms;
            const ssimVal = Math.max(
                -1,
                Math.min(1, ((2 * mp * ms + C1) * (2 * covPS + C2)) / ((mp * mp + ms * ms + C1) * (varP + varS + C2))),
            );
            sumSsim += wPx * ssimVal;

            // Smooth-region excess variance at near scale catches visible scanline banding & sawtooth noise.
            const varPNear = Math.max(0, p2Near[i] - muPNear[i] * muPNear[i]);
            const varSNear = Math.max(0, s2Near[i] - muSNear[i] * muSNear[i]);
            if (varSNear < 0.004) {
                sumStripe += wPx * Math.max(0, varPNear - varSNear);
                smoothWeight += wPx;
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

            if (inFocus && fb.issueCount > 0) {
                let p = 0;
                if (fb.tooDark) {
                    p += Math.max(0, lSrcFar[i] - lPrintFar[i]) * 2.4 + Math.max(0, pVal - 0.85) * 0.30;
                }
                if (fb.tooLight) {
                    p += Math.max(0, lPrintFar[i] - lSrcFar[i]) * 2.4;
                }
                if (fb.harshLines && varSNear < 0.015) {
                    p += Math.sqrt(Math.max(0, varPNear - varSNear)) * 4.0;
                }
                if (fb.moreDetail) {
                    p += Math.max(0, 1 - ssimVal) * 1.4;
                }
                focusPenaltySum += p;
                focusCount++;
            }

            weightSum += wPx;
        }
    }

    if (weightSum === 0) {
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

    const toneFar = Math.sqrt(sumFar / weightSum);
    const toneNear = Math.sqrt(sumNear / weightSum);
    const ssimErr = Math.max(0, Math.min(1, 1 - sumSsim / weightSum));
    const stripe = smoothWeight > 0 ? Math.min(1, Math.sqrt(sumStripe / smoothWeight) * 2.5) : 0;
    const highlight = highlightCount > 0 ? Math.sqrt(sumHighlight / highlightCount) : 0;
    const soak = inkedCount > 0 ? Math.min(1, Math.sqrt(sumSoak / inkedCount)) : 0;
    const feedbackErr =
        focusCount > 0 && fb.issueCount > 0
            ? Math.min(1, focusPenaltySum / (focusCount * fb.issueCount))
            : 0;

    const toneCombined = 0.6 * toneFar + 0.4 * toneNear;
    const total = Math.min(
        1,
        0.42 * toneCombined +
        0.30 * ssimErr +
        0.13 * stripe +
        0.08 * highlight +
        0.07 * soak +
        0.28 * feedbackErr,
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

export interface MultiLayerScoreInput {
    commands: string[];
    physics: PenPhysics;
}

/**
 * Evaluates multi-pen / color perceptual quality by compositing all passes in linear RGB
 * and scoring far/near OKLab color fidelity, luminance SSIM, highlights, and combined soaking.
 */
export function evaluateMultiLayerPrintScore(
    layers: MultiLayerScoreInput[],
    source: LinearSourceField,
    options: EvaluatePrintScoreOptions,
): PrintScoreBreakdown {
    const { widthMm, heightMm } = source;
    const maxGridPx = options.maxGridPx ?? 640;
    const maxPxPerMm = options.maxPxPerMm ?? 2.0;
    const maxDim = Math.max(widthMm, heightMm, 1);
    const pxPerMm = Math.min(maxPxPerMm, maxGridPx / maxDim);
    const w = Math.max(1, Math.round(widthMm * pxPerMm));
    const h = Math.max(1, Math.round(heightMm * pxPerMm));

    if (layers.length === 0) {
        return { total: 1, toneFar: 1, toneNear: 1, ssim: 1, stripe: 0, highlight: 0, soak: 0, maxDose: 0, soakFraction: 0, colorError: 1 };
    }

    const finestWidth = layers.reduce((m, l) => Math.min(m, l.physics.effectiveWidthMm), 5.0);
    const desiredRasterPpm = Math.min(2.0, 2.2 / Math.max(0.35, finestWidth));
    const maxRasterDim = maxGridPx >= 560 ? 2000 : 1200;
    const rasterPxPerMm = Math.max(pxPerMm, Math.min(desiredRasterPpm, maxRasterDim / maxDim));

    let rw = 0;
    let rh = 0;
    let rBuf: Float32Array | null = null;
    let gBuf: Float32Array | null = null;
    let bBuf: Float32Array | null = null;
    let pBuf: Float32Array | null = null;
    let soakLimit = 4.0;

    for (const layer of layers) {
        const parsed = parseCommandStrokes(layer.commands);
        const grid = rasterizeDoseGrid(parsed, widthMm, heightMm, rasterPxPerMm, layer.physics);
        if (rBuf === null || gBuf === null || bBuf === null || pBuf === null) {
            rw = grid.width;
            rh = grid.height;
            const rn = rw * rh;
            rBuf = new Float32Array(rn);
            gBuf = new Float32Array(rn);
            bBuf = new Float32Array(rn);
            rBuf.fill(1);
            gBuf.fill(1);
            bBuf.fill(1);
            pBuf = new Float32Array(rn);
            soakLimit = layer.physics.maxPasses;
        } else {
            soakLimit = Math.min(soakLimit, layer.physics.maxPasses);
        }

        const log1ma = Math.log(Math.max(1e-6, 1 - layer.physics.singlePassOpacity));
        const [inkR, inkG, inkB] = layer.physics.inkRgb;
        const inkType = layer.physics.inkType;
        const rn = rw * rh;
        for (let i = 0; i < rn; i++) {
            const p = grid.physicalPasses[i];
            if (p > 0) pBuf[i] += p;
            const d = grid.dose[i];
            if (d <= 0) continue;
            const t = Math.exp(log1ma * d);
            rBuf[i] = applyInkTransmittance(rBuf[i], inkR, t, inkType);
            gBuf[i] = applyInkTransmittance(gBuf[i], inkG, t, inkType);
            bBuf[i] = applyInkTransmittance(bBuf[i], inkB, t, inkType);
        }
    }

    const multiSoakLimit = Math.max(soakLimit, 3.2);
    let maxDose = 0;
    let inkedRaw = 0;
    let soakedRaw = 0;
    for (let i = 0; i < pBuf!.length; i++) {
        const p = pBuf![i];
        if (p > maxDose) maxDose = p;
        if (p >= 0.2) {
            inkedRaw++;
            if (p > multiSoakLimit) soakedRaw++;
        }
    }
    const soakFraction = inkedRaw > 0 ? soakedRaw / inkedRaw : 0;

    const printRNear = areaResampleChannel(rBuf!, rw, rh, w, h);
    const printGNear = areaResampleChannel(gBuf!, rw, rh, w, h);
    const printBNear = areaResampleChannel(bBuf!, rw, rh, w, h);
    const physicalPasses = maxResampleChannel(pBuf!, rw, rh, w, h);

    if (options.onPreview) {
        options.onPreview(
            captureRgbPreview(
                printRNear,
                printGNear,
                printBNear,
                w,
                h,
                pxPerMm,
                options.bounds,
                options.previewMaxPx ?? 320,
            ),
        );
    }

    const srcRNear = new Float32Array(w * h);
    const srcGNear = new Float32Array(w * h);
    const srcBNear = new Float32Array(w * h);
    const cellMm = 1 / pxPerMm;
    for (let iy = 0; iy < h; iy++) {
        const y0 = iy * cellMm;
        const y1 = y0 + cellMm;
        const row = iy * w;
        for (let ix = 0; ix < w; ix++) {
            const x0 = ix * cellMm;
            const [sr, sg, sb] = source.sampleSourceRgb(x0, y0, x0 + cellMm, y1);
            srcRNear[row + ix] = sr;
            srcGNear[row + ix] = sg;
            srcBNear[row + ix] = sb;
        }
    }

    const { sigmaNearMm, sigmaFarMm } = computeViewingSigmas(
        widthMm,
        heightMm,
        options.bounds,
        options.viewingDistanceM,
    );

    const printRFar = printRNear.slice();
    const printGFar = printGNear.slice();
    const printBFar = printBNear.slice();
    const srcRFar = srcRNear.slice();
    const srcGFar = srcGNear.slice();
    const srcBFar = srcBNear.slice();

    gaussianBlurInPlace(printRNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(printGNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(printBNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(srcRNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(srcGNear, w, h, sigmaNearMm * pxPerMm);
    gaussianBlurInPlace(srcBNear, w, h, sigmaNearMm * pxPerMm);

    gaussianBlurInPlace(printRFar, w, h, sigmaFarMm * pxPerMm);
    gaussianBlurInPlace(printGFar, w, h, sigmaFarMm * pxPerMm);
    gaussianBlurInPlace(printBFar, w, h, sigmaFarMm * pxPerMm);
    gaussianBlurInPlace(srcRFar, w, h, sigmaFarMm * pxPerMm);
    gaussianBlurInPlace(srcGFar, w, h, sigmaFarMm * pxPerMm);
    gaussianBlurInPlace(srcBFar, w, h, sigmaFarMm * pxPerMm);

    const n = w * h;
    const lPrintNear = new Float32Array(n);
    const lSrcNear = new Float32Array(n);
    const lPrintFar = new Float32Array(n);
    const lSrcFar = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        lPrintNear[i] = linearToSrgb(linearRgbLuminance(printRNear[i], printGNear[i], printBNear[i]));
        lSrcNear[i] = linearToSrgb(linearRgbLuminance(srcRNear[i], srcGNear[i], srcBNear[i]));
        lPrintFar[i] = linearToSrgb(linearRgbLuminance(printRFar[i], printGFar[i], printBFar[i]));
        lSrcFar[i] = linearToSrgb(linearRgbLuminance(srcRFar[i], srcGFar[i], srcBFar[i]));
    }

    const ssimSigmaPx = Math.max(1.5, sigmaFarMm * 1.6 * pxPerMm);
    const muP = lPrintFar.slice();
    const muS = lSrcFar.slice();
    const p2 = new Float32Array(n);
    const s2 = new Float32Array(n);
    const ps = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        p2[i] = lPrintFar[i] * lPrintFar[i];
        s2[i] = lSrcFar[i] * lSrcFar[i];
        ps[i] = lPrintFar[i] * lSrcFar[i];
    }
    gaussianBlurInPlace(muP, w, h, ssimSigmaPx);
    gaussianBlurInPlace(muS, w, h, ssimSigmaPx);
    gaussianBlurInPlace(p2, w, h, ssimSigmaPx);
    gaussianBlurInPlace(s2, w, h, ssimSigmaPx);
    gaussianBlurInPlace(ps, w, h, ssimSigmaPx);

    // Near-scale luminance variance catches coarse dark-pen striping / clumping on smooth midtones (e.g. skin).
    const nearSigmaPx = Math.max(1.2, sigmaNearMm * 2.0 * pxPerMm);
    const muPNear = lPrintNear.slice();
    const muSNear = lSrcNear.slice();
    const p2Near = new Float32Array(n);
    const s2Near = new Float32Array(n);
    for (let i = 0; i < n; i++) {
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
    const fb = resolveFeedback(options.feedback, ix0, ix1, iy0, iy1, true);

    let sumFar = 0;
    let sumNear = 0;
    let sumColorFar = 0;
    let sumSsim = 0;
    let sumStripe = 0;
    let smoothWeight = 0;
    let sumHighlight = 0;
    let highlightCount = 0;
    let sumSoak = 0;
    let inkedCount = 0;
    let weightSum = 0;
    let focusPenaltySum = 0;
    let focusCount = 0;

    for (let iy = iy0; iy < iy1; iy++) {
        const row = iy * w;
        const rowInFocus = fb.active && iy >= fb.fy0 && iy < fb.fy1;
        for (let ix = ix0; ix < ix1; ix++) {
            const i = row + ix;
            const inFocus = rowInFocus && ix >= fb.fx0 && ix < fb.fx1;
            const wPx = fb.hasRegion && inFocus ? 4.0 : 1.0;

            const [pLF, pAF, pBF] = linearRgbToOklab(printRFar[i], printGFar[i], printBFar[i]);
            const [sLF, sAF, sBF] = linearRgbToOklab(srcRFar[i], srcGFar[i], srcBFar[i]);
            const [pLN, pAN, pBN] = linearRgbToOklab(printRNear[i], printGNear[i], printBNear[i]);
            const [sLN, sAN, sBN] = linearRgbToOklab(srcRNear[i], srcGNear[i], srcBNear[i]);

            const deFarSq = oklabDistSq(pLF, pAF, pBF, sLF, sAF, sBF);
            const deNearSq = oklabDistSq(pLN, pAN, pBN, sLN, sAN, sBN);
            const dL = lPrintFar[i] - lSrcFar[i];
            sumFar += wPx * dL * dL;
            sumNear += wPx * deNearSq;
            sumColorFar += wPx * deFarSq;

            const mp = muP[i];
            const ms = muS[i];
            const varP = Math.max(0, p2[i] - mp * mp);
            const varS = Math.max(0, s2[i] - ms * ms);
            const covPS = ps[i] - mp * ms;
            const ssimVal = Math.max(
                -1,
                Math.min(1, ((2 * mp * ms + C1) * (2 * covPS + C2)) / ((mp * mp + ms * ms + C1) * (varP + varS + C2))),
            );
            sumSsim += wPx * ssimVal;

            const varPNear = Math.max(0, p2Near[i] - muPNear[i] * muPNear[i]);
            const varSNear = Math.max(0, s2Near[i] - muSNear[i] * muSNear[i]);
            if (varSNear < 0.0045) {
                sumStripe += wPx * Math.max(0, varPNear - varSNear);
                smoothWeight += wPx;
            }

            if (sLF > 0.94 && Math.hypot(sAF, sBF) < 0.025) {
                sumHighlight += deFarSq;
                highlightCount++;
            }

            const pVal = physicalPasses[i];
            if (pVal >= 0.2) {
                inkedCount++;
                if (pVal > multiSoakLimit) {
                    const excess = (pVal - multiSoakLimit) / Math.max(0.5, multiSoakLimit);
                    sumSoak += Math.min(1, excess * excess);
                }
            }

            if (inFocus && fb.issueCount > 0) {
                let p = 0;
                if (fb.tooDark) {
                    p += Math.max(0, lSrcFar[i] - lPrintFar[i]) * 2.4 + Math.max(0, pVal - 0.85) * 0.30;
                }
                if (fb.tooLight) {
                    p += Math.max(0, lPrintFar[i] - lSrcFar[i]) * 2.4;
                }
                if (fb.harshLines && varSNear < 0.015) {
                    p += Math.sqrt(Math.max(0, varPNear - varSNear)) * 4.0;
                }
                if (fb.moreDetail) {
                    p += Math.max(0, 1 - ssimVal) * 1.4;
                }
                if (fb.colorOff) {
                    p += Math.hypot(pAF - sAF, pBF - sBF) * 2.8;
                }
                focusPenaltySum += p;
                focusCount++;
            }

            weightSum += wPx;
        }
    }

    if (weightSum === 0) {
        return { total: 0, toneFar: 0, toneNear: 0, ssim: 0, stripe: 0, highlight: 0, soak: 0, maxDose, soakFraction, colorError: 0 };
    }

    const toneFar = Math.min(1, Math.sqrt(sumFar / weightSum));
    const colorError = Math.min(1, Math.sqrt(sumColorFar / weightSum));
    const toneNear = Math.min(1, Math.sqrt(sumNear / weightSum));
    const ssimErr = Math.max(0, Math.min(1, 1 - sumSsim / weightSum));
    const stripe = smoothWeight > 0 ? Math.min(1, Math.sqrt(sumStripe / smoothWeight) * 3.0) : 0;
    const highlight = highlightCount > 0 ? Math.min(1, Math.sqrt(sumHighlight / highlightCount)) : 0;
    const soak = inkedCount > 0 ? Math.min(1, Math.sqrt(sumSoak / inkedCount)) : 0;
    const feedbackErr =
        focusCount > 0 && fb.issueCount > 0
            ? Math.min(1, focusPenaltySum / (focusCount * fb.issueCount))
            : 0;

    const total = Math.min(
        1,
        0.38 * (0.65 * colorError + 0.35 * toneNear) +
        0.32 * ssimErr +
        0.11 * toneFar +
        0.08 * stripe +
        0.05 * highlight +
        0.06 * soak +
        0.28 * feedbackErr,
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
        colorError,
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
