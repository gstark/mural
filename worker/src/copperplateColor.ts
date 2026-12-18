// Multi-Pen Color & Mixed-Tip Copperplate Flow engine.
// Extends Mural's Copperplate Flow engraving pipeline to arbitrary pen kits combining multiple
// colors, tip sizes, and tip styles (fine, ballpoint, marker, chisel; translucent or opaque).
//
// Pipeline:
// 1. Sample unmodified linear RGB + alpha onto a physical mm working grid.
// 2. Apply luminance-preserving tone controls + saturation in perceptual OKLab space.
// 3. Compute multi-scale Di Zenzo color structure tensors (luminance + OKLab chroma edges)
//    so equiluminant color boundaries guide the engraving flow just like tonal edges.
// 4. Select & order pens (auto greedy OKLab + mixed-tip synergy, or all enabled kit pens),
//    ordered lightest/broadest -> darkest/finest (with opaque light highlights last).
// 5. Solve smooth multi-pen dose unmixing via a 17x17x17 OKLab-optimized trilinear LUT,
//    splitting same-color broad/fine pen groups by spatial salience & tone level.
// 6. Trace each pass sequentially into ONE shared LiveRgbInkCanvas (exact RGB Beer-Lambert /
//    opaque physics + shared paper-soak guard) with per-layer live OKLab residual seam filling,
//    join-aware travel optimization, and cubic Bezier curve fitting.

import {
    applyInkDose,
    linearRgbLuminance,
    linearRgbToOklab,
    linearToSrgb,
    oklabDistSq,
    oklabToLinearRgb,
    srgbToLinear,
} from './colorSpace';
import { LinearSourceField } from './rasterField';
import { PenPhysics, PenSpec, resolvePenPhysics } from './penModel';
import { gaussianBlurInPlace } from './commandRasterizer';
import { ScoreBounds } from './printScore';
import { commandByteSize } from './zigzagCore';
import { RenderLayer, RenderLayerRole } from './strokes';
import { cubicArcLength, fitStrokeToSegments } from './curveFit';
import {
    CopperplateFlowParams,
    FastSpatialGrid,
    Pt,
    approxPercentile,
    dilateMask3x3,
    drawingSizeScale,
    fmtCoord,
    orderStrokesOptimized,
    sampleVec,
    simplifyPolylineRdp,
    sobelGradients,
    traceStreamline,
} from './copperplateFlow';
import { updateStatusFn } from './types';

export const COPPERPLATE_COLOR_STEPS = [
    'Analyzing color & structure',
    'Selecting pens & layers',
    'Tracing engraving passes',
    'Optimizing paths',
    'Scoring color quality',
];

export interface MultiPenCopperplateParams extends CopperplateFlowParams {
    /** 'auto' picks the best subset up to maxPens; 'all' uses every provided pen. */
    penSelectionMode?: 'auto' | 'all';
    /** Max pens to select when penSelectionMode === 'auto' (default 4). */
    maxPens?: number;
    /** Color saturation multiplier in OKLab (0.5..1.6, default 1.05). */
    colorSaturation?: number;
}

export interface GeneratedMultiPenCopperplate {
    layers: RenderLayer[];
    /** Combined distance across all passes [mm]. */
    distance: number;
    /** Combined pen-down draw distance across all passes [mm]. */
    drawDistance: number;
    /** Combined pen lifts across all passes. */
    penLiftCount: number;
    /** Largest single-pass command byte count (each pass uploads independently). */
    maxLayerBytes: number;
    /** Total command bytes across all passes. */
    totalBytes: number;
    exceedsByteLimit: boolean;
}

// ---------------------------------------------------------------------------
// Live Physical RGB InkSim Canvas (shared across all passes)
// ---------------------------------------------------------------------------

class LiveRgbInkCanvas {
    readonly gw: number;
    readonly gh: number;
    readonly pxPerMm: number;
    readonly curR: Float32Array;
    readonly curG: Float32Array;
    readonly curB: Float32Array;
    readonly physicalPasses: Float32Array;
    private readonly scratchCov: Float32Array;
    private dirtyIdx: Int32Array;

    constructor(gw: number, gh: number, pxPerMm: number) {
        this.gw = gw;
        this.gh = gh;
        this.pxPerMm = pxPerMm;
        const n = gw * gh;
        this.curR = new Float32Array(n);
        this.curG = new Float32Array(n);
        this.curB = new Float32Array(n);
        this.curR.fill(1);
        this.curG.fill(1);
        this.curB.fill(1);
        this.physicalPasses = new Float32Array(n);
        this.scratchCov = new Float32Array(n);
        this.dirtyIdx = new Int32Array(4096);
    }

    addStroke(
        xs: Float32Array,
        ys: Float32Array,
        len: number,
        physics: PenPhysics,
        combinedPasses?: Float32Array,
        scaleShared = 1,
    ) {
        if (len < 2) return;
        const ppm = this.pxPerMm;
        const alpha = physics.singlePassOpacity;
        const log1ma = Math.log(Math.max(1e-6, 1 - alpha));
        const invLog1ma = 1 / log1ma;

        const maxCoreMm = physics.coreWidthMm;
        const maxHalfPx = (maxCoreMm * 0.5 + physics.bleedMm) * ppm;
        const featherPx = Math.max(1.1, (physics.edgeSoftnessMm + physics.bleedMm * 0.45) * ppm);
        const maxCorePx = Math.max(0, maxHalfPx - 0.5 * featherPx);
        const maxRPx = maxCorePx + featherPx;
        const invF = 1 / Math.max(1e-4, featherPx);
        const gw = this.gw;
        const gh = this.gh;
        const localCov = this.scratchCov;
        let dirty = this.dirtyIdx;
        let dirtyCount = 0;

        for (let k = 0; k < len - 1; k++) {
            const ax = xs[k] * ppm;
            const ay = ys[k] * ppm;
            const bx = xs[k + 1] * ppm;
            const by = ys[k + 1] * ppm;
            const dx = bx - ax;
            const dy = by - ay;
            const len2 = dx * dx + dy * dy;
            const invLen2 = len2 > 1e-6 ? 1 / len2 : 0;

            let segCorePx = maxCorePx;
            let segRPx = maxRPx;
            if (physics.anisotropic && len2 > 1e-6) {
                const segCoreMm = physics.coreWidthAtAngle(Math.atan2(dy, dx));
                const segHalfPx = (segCoreMm * 0.5 + physics.bleedMm) * ppm;
                segCorePx = Math.max(0, segHalfPx - 0.5 * featherPx);
                segRPx = segCorePx + featherPx;
            }
            const segRSq = segRPx * segRPx;
            const segCoreSq = segCorePx * segCorePx;

            const sx0 = Math.max(0, Math.floor((ax < bx ? ax : bx) - segRPx));
            const sx1 = Math.min(gw - 1, Math.ceil((ax > bx ? ax : bx) + segRPx));
            const sy0 = Math.max(0, Math.floor((ay < by ? ay : by) - segRPx));
            const sy1 = Math.min(gh - 1, Math.ceil((ay > by ? ay : by) + segRPx));
            if (sx1 < sx0 || sy1 < sy0) continue;

            for (let iy = sy0; iy <= sy1; iy++) {
                const pyRel = iy + 0.5 - ay;
                const gRow = iy * gw;
                for (let ix = sx0; ix <= sx1; ix++) {
                    const pxRel = ix + 0.5 - ax;
                    let t = invLen2 > 0 ? (pxRel * dx + pyRel * dy) * invLen2 : 0;
                    if (t < 0) t = 0;
                    else if (t > 1) t = 1;
                    const ex = pxRel - t * dx;
                    const ey = pyRel - t * dy;
                    const distSq = ex * ex + ey * ey;
                    if (distSq >= segRSq) continue;
                    let cov: number;
                    if (distSq <= segCoreSq) {
                        cov = 1;
                    } else {
                        const u = (Math.sqrt(distSq) - segCorePx) * invF;
                        cov = u >= 1 ? 0 : 1 - u * u * (3 - 2 * u);
                    }
                    const gi = gRow + ix;
                    const prev = localCov[gi];
                    if (cov > prev) {
                        if (prev === 0) {
                            if (dirtyCount >= dirty.length) {
                                const grown = new Int32Array(dirty.length * 2);
                                grown.set(dirty);
                                dirty = grown;
                                this.dirtyIdx = grown;
                            }
                            dirty[dirtyCount++] = gi;
                        }
                        localCov[gi] = cov;
                    }
                }
            }
        }

        const [inkR, inkG, inkB] = physics.inkRgb;
        const inkType = physics.inkType;
        const curR = this.curR;
        const curG = this.curG;
        const curB = this.curB;
        const passes = this.physicalPasses;

        for (let d = 0; d < dirtyCount; d++) {
            const gi = dirty[d];
            const c = localCov[gi];
            localCov[gi] = 0;
            const nextP = passes[gi] + c;
            passes[gi] = nextP;
            if (combinedPasses) {
                const s = nextP * scaleShared;
                if (s > combinedPasses[gi]) combinedPasses[gi] = s;
            }
            const optD = c >= 1 ? 1 : Math.log(Math.max(1e-6, 1 - alpha * c)) * invLog1ma;
            curR[gi] = applyInkDose(curR[gi], inkR, log1ma, optD, inkType);
            curG[gi] = applyInkDose(curG[gi], inkG, log1ma, optD, inkType);
            curB[gi] = applyInkDose(curB[gi], inkB, log1ma, optD, inkType);
        }
    }
}

// ---------------------------------------------------------------------------
// Di Zenzo Multi-Scale Color Structure Analysis
// ---------------------------------------------------------------------------

interface ColorAnalyzedFields {
    gw: number;
    gh: number;
    pxPerMm: number;
    targetR: Float32Array;
    targetG: Float32Array;
    targetB: Float32Array;
    targetL: Float32Array;
    targetA: Float32Array;
    targetBOk: Float32Array;
    /** Base double-angle tensor without fallback sweep prior (so each pass can stagger flat regions). */
    uBase: Float32Array;
    vBase: Float32Array;
    priorWeight: Float32Array;
    ridge: Float32Array;
    salience: Float32Array;
    brightHighlight: Uint8Array;
    opaqueMask: Uint8Array;
}

export interface ColorStructure {
    gw: number;
    gh: number;
    pxPerMm: number;
    rawR: Float32Array;
    rawG: Float32Array;
    rawB: Float32Array;
    rawLuma: Float32Array;
    blurFine: Float32Array;
    blurMed: Float32Array;
    uBase: Float32Array;
    vBase: Float32Array;
    priorWeight: Float32Array;
    ridge: Float32Array;
    salience: Float32Array;
    opaqueMask: Uint8Array;
}

export interface MultiPenGenerateOptions {
    /** Reusable Di Zenzo color structure analysis (same flowSmoothness & finestWidthMm). */
    precomputedStructure?: ColorStructure;
    /** Skip TSP travel optimization and cubic Bezier fitting during optimizer search. */
    fastDraft?: boolean;
    /** Optional cap on the internal working grid dimension (defaults to 1300). */
    maxGridPx?: number;
}

export function computeColorStructure(
    source: LinearSourceField,
    finestWidthMm: number,
    widthMm: number,
    heightMm: number,
    bounds: ScoreBounds,
    flowSmoothness: number,
    maxGridPx = 1300,
): ColorStructure {
    const sizeScale = drawingSizeScale(widthMm, heightMm, bounds);
    const maxDim = Math.max(widthMm, heightMm, 1);
    const fineBoost = sizeScale < 0.7 ? (finestWidthMm <= 0.6 ? 3.2 : 2.6) : (finestWidthMm <= 0.6 ? 2.2 : 2.0);
    const pxPerMm = Math.max(1.0, Math.min(fineBoost, maxGridPx / maxDim));
    const gw = Math.max(8, Math.round(widthMm * pxPerMm));
    const gh = Math.max(8, Math.round(heightMm * pxPerMm));
    const n = gw * gh;

    const rawR = new Float32Array(n);
    const rawG = new Float32Array(n);
    const rawB = new Float32Array(n);
    const rawLuma = new Float32Array(n);
    const rawOkA = new Float32Array(n);
    const rawOkB = new Float32Array(n);
    const opaqueMask = new Uint8Array(n);
    const cellMm = 1 / pxPerMm;

    const bLeft = bounds.left;
    const bRight = bounds.right;
    const bTop = bounds.top;
    const bBottom = bounds.bottom;

    for (let iy = 0; iy < gh; iy++) {
        const y0 = iy * cellMm;
        const y1 = y0 + cellMm;
        const yc = y0 + 0.5 * cellMm;
        const row = iy * gw;
        for (let ix = 0; ix < gw; ix++) {
            const x0 = ix * cellMm;
            const x1 = x0 + cellMm;
            const xc = x0 + 0.5 * cellMm;
            const inside = xc >= bLeft && xc <= bRight && yc >= bTop && yc <= bBottom;
            const alpha = inside ? source.alphaAt(xc, yc) : 0;
            const idx = row + ix;
            if (alpha < 128) {
                rawR[idx] = 1;
                rawG[idx] = 1;
                rawB[idx] = 1;
                rawLuma[idx] = 1;
                rawOkA[idx] = 0;
                rawOkB[idx] = 0;
                opaqueMask[idx] = 0;
            } else {
                const [r, g, b] = source.sampleSourceRgb(x0, y0, x1, y1);
                rawR[idx] = r;
                rawG[idx] = g;
                rawB[idx] = b;
                rawLuma[idx] = linearToSrgb(linearRgbLuminance(r, g, b));
                const [, a, okb] = linearRgbToOklab(r, g, b);
                rawOkA[idx] = a;
                rawOkB[idx] = okb;
                opaqueMask[idx] = 1;
            }
        }
    }

    // Multi-scale perceptual detail
    const blurFine = rawLuma.slice();
    gaussianBlurInPlace(blurFine, gw, gh, Math.max(0.65, 1.6 * sizeScale) * pxPerMm);
    const blurMed = rawLuma.slice();
    gaussianBlurInPlace(blurMed, gw, gh, Math.max(2.0, 5.5 * sizeScale) * pxPerMm);

    // Di Zenzo multi-scale color structure tensor (L + OKLab chroma a, b)
    const smoothScale = Math.max(0.5, Math.min(2.0, flowSmoothness));

    const lumaFine = rawLuma.slice();
    gaussianBlurInPlace(lumaFine, gw, gh, Math.max(0.55, 1.1 * sizeScale) * pxPerMm);
    const gFine = sobelGradients(lumaFine, gw, gh);

    const aFine = rawOkA.slice();
    const bFine = rawOkB.slice();
    gaussianBlurInPlace(aFine, gw, gh, Math.max(0.65, 1.4 * sizeScale) * pxPerMm);
    gaussianBlurInPlace(bFine, gw, gh, Math.max(0.65, 1.4 * sizeScale) * pxPerMm);
    const gAFine = sobelGradients(aFine, gw, gh);
    const gBFine = sobelGradients(bFine, gw, gh);

    const lumaBg = rawLuma.slice();
    gaussianBlurInPlace(lumaBg, gw, gh, Math.max(1.6, 3.8 * sizeScale) * smoothScale * pxPerMm);
    const gBg = sobelGradients(lumaBg, gw, gh);

    const aBg = rawOkA.slice();
    const bBg = rawOkB.slice();
    gaussianBlurInPlace(aBg, gw, gh, Math.max(1.8, 4.2 * sizeScale) * smoothScale * pxPerMm);
    gaussianBlurInPlace(bBg, gw, gh, Math.max(1.8, 4.2 * sizeScale) * smoothScale * pxPerMm);
    const gABg = sobelGradients(aBg, gw, gh);
    const gBBg = sobelGradients(bBg, gw, gh);

    const chromaW = 1.6; // Boosts OKLab chromatic gradients (range ~0.35) to match luminance edges
    const bgEnergy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const l2 = gBg.gx[i] * gBg.gx[i] + gBg.gy[i] * gBg.gy[i];
        const c2 = gABg.gx[i] * gABg.gx[i] + gABg.gy[i] * gABg.gy[i] + gBBg.gx[i] * gBBg.gx[i] + gBBg.gy[i] * gBBg.gy[i];
        bgEnergy[i] = Math.sqrt(l2 + chromaW * c2);
    }
    gaussianBlurInPlace(bgEnergy, gw, gh, Math.max(3.0, 8.0 * sizeScale) * pxPerMm);
    const p85Bg = Math.max(1e-5, approxPercentile(bgEnergy, 0.85));

    const jxx = new Float32Array(n);
    const jxy = new Float32Array(n);
    const jyy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const wSubj = Math.max(0, Math.min(1, Math.max(0, bgEnergy[i]) / (p85Bg * 0.55)));
        const gxL = wSubj * gFine.gx[i] + (1 - wSubj) * gBg.gx[i];
        const gyL = wSubj * gFine.gy[i] + (1 - wSubj) * gBg.gy[i];
        const gxA = wSubj * gAFine.gx[i] + (1 - wSubj) * gABg.gx[i];
        const gyA = wSubj * gAFine.gy[i] + (1 - wSubj) * gABg.gy[i];
        const gxB = wSubj * gBFine.gx[i] + (1 - wSubj) * gBBg.gx[i];
        const gyB = wSubj * gBFine.gy[i] + (1 - wSubj) * gBBg.gy[i];
        jxx[i] = gxL * gxL + chromaW * (gxA * gxA + gxB * gxB);
        jxy[i] = gxL * gyL + chromaW * (gxA * gyA + gxB * gyB);
        jyy[i] = gyL * gyL + chromaW * (gyA * gyA + gyB * gyB);
    }

    const uxx = jxx.slice();
    const uxy = jxy.slice();
    const uyy = jyy.slice();
    const sigUltra = Math.max(0.85, 2.0 * sizeScale) * smoothScale * pxPerMm;
    gaussianBlurInPlace(uxx, gw, gh, sigUltra);
    gaussianBlurInPlace(uxy, gw, gh, sigUltra);
    gaussianBlurInPlace(uyy, gw, gh, sigUltra);

    const mxx = jxx.slice();
    const mxy = jxy.slice();
    const myy = jyy.slice();
    const sigMed = Math.max(2.0, 5.2 * sizeScale) * smoothScale * pxPerMm;
    gaussianBlurInPlace(mxx, gw, gh, sigMed);
    gaussianBlurInPlace(mxy, gw, gh, sigMed);
    gaussianBlurInPlace(myy, gw, gh, sigMed);

    const bxx = jxx.slice();
    const bxy = jxy.slice();
    const byy = jyy.slice();
    const sigBroad = Math.max(7.5, 22.0 * sizeScale) * smoothScale * pxPerMm;
    gaussianBlurInPlace(bxx, gw, gh, sigBroad);
    gaussianBlurInPlace(bxy, gw, gh, sigBroad);
    gaussianBlurInPlace(byy, gw, gh, sigBroad);

    const lambda2 = new Float32Array(n);
    const mTraceArr = new Float32Array(n);
    const mEnergySqrt = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const ut = Math.max(0, uxx[i] + uyy[i]);
        const ud = uxx[i] - uyy[i];
        const um = Math.hypot(ud, 2 * uxy[i]);
        lambda2[i] = Math.max(0, 0.5 * (ut - um));

        const mt = Math.max(0, mxx[i] + myy[i]);
        mTraceArr[i] = mt;
        mEnergySqrt[i] = Math.sqrt(mt);
    }
    gaussianBlurInPlace(lambda2, gw, gh, Math.max(1.5, 4.0 * sizeScale) * pxPerMm);

    const p92Lambda2 = Math.max(1e-6, approxPercentile(lambda2, 0.92));
    const p90Energy = Math.max(1e-6, approxPercentile(mEnergySqrt, 0.90));
    const baseTrace = Math.max(1e-6, approxPercentile(mTraceArr, 0.65));

    const salience = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const lumaWeight = Math.min(1, Math.max(0.2, rawLuma[i] * 1.8));
        salience[i] = Math.max(0, Math.min(1, (Math.max(0, lambda2[i]) / p92Lambda2) * lumaWeight));
    }

    const uBase = new Float32Array(n);
    const vBase = new Float32Array(n);
    const priorWeight = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const md = mxx[i] - myy[i];
        const m2xy = 2 * mxy[i];
        const mt = mTraceArr[i] + 1e-6;
        const coherence = Math.min(1, Math.hypot(md, m2xy) / mt);
        const energy = Math.min(1, mEnergySqrt[i] / p90Energy);
        const sal = salience[i];

        const wUltra = Math.min(0.88, sal * 0.72 + energy * coherence * 0.28);
        const wMed = Math.min(1 - wUltra, (1 - wUltra) * energy * (0.35 + 0.65 * coherence));
        const wBroad = Math.max(0, 1 - wUltra - wMed);

        uBase[i] = wUltra * (uxx[i] - uyy[i]) + wMed * md + wBroad * (bxx[i] - byy[i]);
        vBase[i] = wUltra * (2 * uxy[i]) + wMed * m2xy + wBroad * (2 * bxy[i]);
        priorWeight[i] = baseTrace * (0.04 + 0.42 * (1 - energy) * (1 - sal));
    }

    // Dark crease / structural ridge detector (DoG on luminance)
    const blurNarrow = rawLuma.slice();
    gaussianBlurInPlace(blurNarrow, gw, gh, Math.max(0.45, 0.8 * sizeScale) * pxPerMm);
    const blurRidge = rawLuma.slice();
    gaussianBlurInPlace(blurRidge, gw, gh, Math.max(1.1, 2.6 * sizeScale) * pxPerMm);
    const ridge = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        ridge[i] = Math.max(0, Math.min(1, (blurRidge[i] - blurNarrow[i]) * 5.0));
    }

    return {
        gw, gh, pxPerMm,
        rawR, rawG, rawB, rawLuma, blurFine, blurMed,
        uBase, vBase, priorWeight, ridge, salience, opaqueMask,
    };
}

function analyzeColorFields(
    source: LinearSourceField,
    finestWidthMm: number,
    params: MultiPenCopperplateParams,
    options?: MultiPenGenerateOptions,
): ColorAnalyzedFields {
    const structure = options?.precomputedStructure ?? computeColorStructure(
        source,
        finestWidthMm,
        params.widthMm,
        params.heightMm,
        params.bounds,
        params.flowSmoothness,
        options?.maxGridPx ?? 1300,
    );
    const {
        gw, gh, pxPerMm,
        rawR, rawG, rawB, rawLuma, blurFine, blurMed,
        uBase, vBase, priorWeight, ridge, salience, opaqueMask,
    } = structure;
    const n = gw * gh;

    // Luminance-preserving tone mapping + OKLab saturation control
    const bp = Math.max(0, Math.min(0.95, params.blackPoint));
    const wp = Math.max(bp + 0.05, Math.min(1.0, params.whitePoint));
    const invSpan = 1 / (wp - bp);
    const brightOff = params.brightness / 255;
    const cVal = Math.max(-99, Math.min(100, params.contrast));
    const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
    const invGamma = 1 / Math.max(0.2, Math.min(4.0, params.gamma));
    const detailAmt = Math.max(0, Math.min(0.6, params.detailBoost));
    const satScale = Math.max(0.4, Math.min(1.8, params.colorSaturation ?? 1.05));

    const targetR = new Float32Array(n);
    const targetG = new Float32Array(n);
    const targetB = new Float32Array(n);
    const targetL = new Float32Array(n);
    const targetA = new Float32Array(n);
    const targetBOk = new Float32Array(n);
    const rawCatchlight = new Uint8Array(n);
    const boostedLuma = new Float32Array(n);

    for (let i = 0; i < n; i++) {
        if (!opaqueMask[i]) {
            targetR[i] = 1;
            targetG[i] = 1;
            targetB[i] = 1;
            targetL[i] = 1;
            targetA[i] = 0;
            targetBOk[i] = 0;
            boostedLuma[i] = 1;
            continue;
        }
        let l = rawLuma[i];
        if (brightOff !== 0 || cVal !== 0) {
            l = Math.max(0, Math.min(1, (l + brightOff - 0.5) * cFactor + 0.5));
        }
        l = Math.max(0, Math.min(1, (l - bp) * invSpan));
        const det = (rawLuma[i] - blurFine[i]) * 0.72 + (blurFine[i] - blurMed[i]) * 0.28;
        l = Math.max(0, Math.min(1, l + det * (detailAmt * (0.85 + 0.75 * salience[i]))));
        if (invGamma !== 1) {
            l = Math.pow(l, invGamma);
        }
        boostedLuma[i] = l;

        // Map tone-adjusted lightness onto the pixel's OKLab color while preserving hue.
        const [origL, origA, origB] = linearRgbToOklab(rawR[i], rawG[i], rawB[i]);
        const targetLinLuma = srgbToLinear(l);
        const origLinLuma = Math.max(1e-5, linearRgbLuminance(rawR[i], rawG[i], rawB[i]));
        // Smoothly map OKLab L using cube-root lightness scaling
        const mappedL = Math.max(0, Math.min(1, origL * Math.cbrt(targetLinLuma / origLinLuma)));
        // Taper chroma softly near pure white/black so highlights stay paper-clean
        const whiteTaper = mappedL > 0.92 ? Math.max(0, (1 - mappedL) / 0.08) : 1;
        const blackTaper = mappedL < 0.12 ? Math.max(0.25, mappedL / 0.12) : 1;
        const cScale = satScale * whiteTaper * blackTaper;
        const mA = origA * cScale;
        const mB = origB * cScale;
        const [tr, tg, tb] = oklabToLinearRgb(mappedL, mA, mB);
        targetR[i] = tr;
        targetG[i] = tg;
        targetB[i] = tb;
        const [finalL, finalA, finalB] = linearRgbToOklab(tr, tg, tb);
        targetL[i] = finalL;
        targetA[i] = finalA;
        targetBOk[i] = finalB;

        if (
            params.protectHighlights
            && rawLuma[i] > 0.60
            && (rawLuma[i] - blurFine[i]) > 0.095
            && blurMed[i] < 0.74
            && salience[i] > 0.18
        ) {
            rawCatchlight[i] = 1;
        }
    }

    const catchlight = params.protectHighlights ? dilateMask3x3(rawCatchlight, gw, gh) : rawCatchlight;
    const brightHighlight = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        // Protect pure near-white neutral highlights (chromatic light yellows stay drawable!)
        const chroma = Math.hypot(targetA[i], targetBOk[i]);
        if (!opaqueMask[i] || catchlight[i] || (boostedLuma[i] > 0.965 && chroma < 0.025)) {
            brightHighlight[i] = 1;
            if (catchlight[i]) {
                targetR[i] = 1;
                targetG[i] = 1;
                targetB[i] = 1;
                targetL[i] = 1;
                targetA[i] = 0;
                targetBOk[i] = 0;
            }
        }
    }

    return {
        gw,
        gh,
        pxPerMm,
        targetR,
        targetG,
        targetB,
        targetL,
        targetA,
        targetBOk,
        uBase,
        vBase,
        priorWeight,
        ridge,
        salience,
        brightHighlight,
        opaqueMask,
    };
}

function buildLayerFlowVectors(
    fields: ColorAnalyzedFields,
    angleDeg: number,
    flowSmoothness: number,
    sizeScale = 1,
): { tx: Float32Array; ty: Float32Array } {
    const { gw, gh, pxPerMm, uBase, vBase, priorWeight, salience } = fields;
    const n = gw * gh;
    const smoothScale = Math.max(0.5, Math.min(2.0, flowSmoothness));
    const priorAngle = (angleDeg * Math.PI) / 180;
    const cos2Prior = -Math.cos(2 * priorAngle);
    const sin2Prior = -Math.sin(2 * priorAngle);

    const uRaw = new Float32Array(n);
    const vRaw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const pw = priorWeight[i];
        uRaw[i] = uBase[i] + cos2Prior * pw;
        vRaw[i] = vBase[i] + sin2Prior * pw;
    }

    const uSmooth = uRaw.slice();
    const vSmooth = vRaw.slice();
    gaussianBlurInPlace(uSmooth, gw, gh, Math.max(1.0, 2.5 * sizeScale) * smoothScale * pxPerMm);
    gaussianBlurInPlace(vSmooth, gw, gh, Math.max(1.0, 2.5 * sizeScale) * smoothScale * pxPerMm);

    const uDetail = uRaw.slice();
    const vDetail = vRaw.slice();
    gaussianBlurInPlace(uDetail, gw, gh, Math.max(0.45, 0.85 * sizeScale) * pxPerMm);
    gaussianBlurInPlace(vDetail, gw, gh, Math.max(0.45, 0.85 * sizeScale) * pxPerMm);

    const tx = new Float32Array(n);
    const ty = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const sal = salience[i];
        const u = sal * uDetail[i] + (1 - sal) * uSmooth[i];
        const v = sal * vDetail[i] + (1 - sal) * vSmooth[i];
        const theta = 0.5 * Math.atan2(v, u) + Math.PI * 0.5;
        tx[i] = Math.cos(theta);
        ty[i] = Math.sin(theta);
    }
    return { tx, ty };
}

// ---------------------------------------------------------------------------
// Color Compositing & Fast OKLab Dose Unmixing (17x17x17 Trilinear LUT)
// ---------------------------------------------------------------------------

interface PenColorMeta {
    physics: PenPhysics;
    okL: number;
    okA: number;
    okB: number;
    chroma: number;
    log1ma: number;
    /** Linear RGB reflectance of 1 full stroke on white paper. */
    strokeRgb: [number, number, number];
}

function penColorMeta(physics: PenPhysics): PenColorMeta {
    const [okL, okA, okB] = linearRgbToOklab(physics.inkRgb[0], physics.inkRgb[1], physics.inkRgb[2]);
    const t1 = 1 - physics.singlePassOpacity;
    const strokeRgb: [number, number, number] = [
        physics.inkRgb[0] + (1 - physics.inkRgb[0]) * t1,
        physics.inkRgb[1] + (1 - physics.inkRgb[1]) * t1,
        physics.inkRgb[2] + (1 - physics.inkRgb[2]) * t1,
    ];
    return {
        physics,
        okL,
        okA,
        okB,
        chroma: Math.hypot(okA, okB),
        log1ma: Math.log(Math.max(1e-6, t1)),
        strokeRgb,
    };
}

/**
 * Demichel-Neugebauer areal line-coverage compositing in linear RGB.
 * `cov[k]` is the physical fraction of paper covered by pen `k`'s strokes (0 = none, 1 = solid
 * single-pass fill at spacing = w_eff, >1 = gentle overlap darkening up to 1.2).
 * Because engraved lines cover areal fraction `cov` rather than a uniform diluted dye film,
 * solving directly in areal coverage maps 1:1 to Jobard-Lefer spacing `d = w_eff / cov`.
 */
function applyArealCoverageChannel(
    bg: number,
    strokeR: number,
    inkR: number,
    cov: number,
    inkType: 'translucent' | 'opaque',
): number {
    if (cov <= 0) return bg;
    if (cov <= 1) {
        if (inkType === 'opaque') {
            return (1 - cov) * bg + cov * strokeR;
        }
        return bg * ((1 - cov) + cov * strokeR);
    }
    // Slight overlap above 1.0 deepens gently from single-pass strokeR toward saturated inkR
    const extra = Math.min(1, cov - 1);
    const effR = strokeR + (inkR - strokeR) * extra;
    return inkType === 'opaque' ? effR : bg * effR;
}

function compositePensRgb(
    pens: PenColorMeta[],
    coverages: Float32Array | number[],
): [number, number, number] {
    let r = 1;
    let g = 1;
    let b = 1;
    for (let k = 0; k < pens.length; k++) {
        const cov = coverages[k];
        if (cov <= 1e-4) continue;
        const p = pens[k];
        const [sr, sg, sb] = p.strokeRgb;
        const [ir, ig, ib] = p.physics.inkRgb;
        const inkType = p.physics.inkType;
        r = applyArealCoverageChannel(r, sr, ir, cov, inkType);
        g = applyArealCoverageChannel(g, sg, ig, cov, inkType);
        b = applyArealCoverageChannel(b, sb, ib, cov, inkType);
    }
    return [r, g, b];
}

const SOLVER_STEPS = [0.45, 0.24, 0.11, 0.05, 0.02];

/**
 * Solves non-negative per-pen optical doses [0..1.35] minimizing OKLab perceptual error
 * against target OKLab (tL, tA, tB) with gentle sparsity & paper-soak regularization.
 */
function solveSingleColorDoses(
    tL: number,
    tA: number,
    tB: number,
    pens: PenColorMeta[],
    outDoses: Float32Array,
): number {
    const K = pens.length;
    outDoses.fill(0);
    if (K === 0) return oklabDistSq(1, 0, 0, tL, tA, tB);

    const maxDose = 1.35;
    const evalCost = (): number => {
        const [cr, cg, cb] = compositePensRgb(pens, outDoses);
        const [cL, cA, cB] = linearRgbToOklab(cr, cg, cb);
        const dL = cL - tL;
        const dA = cA - tA;
        const dB = cB - tB;
        // Prioritize chroma fidelity so vibrant secondary hues (green, orange, purple) don't collapse to gray
        const colorErr = dL * dL + 1.45 * (dA * dA + dB * dB);
        let sumD = 0;
        let active = 0;
        for (let k = 0; k < K; k++) {
            const dk = outDoses[k];
            sumD += dk;
            if (dk > 0.02) active++;
        }
        const soakExcess = Math.max(0, sumD - 1.75);
        // Gentle sparsity + ink-economy prior breaks ties cleanly (prefers 1 direct pen over 3-ink mud)
        return colorErr + 0.0007 * sumD + 0.00025 * Math.max(0, active - 1) + 0.015 * soakExcess * soakExcess;
    };

    let bestCost = evalCost();
    let bestStartA = -1;
    let bestStartAD = 0;
    let bestStartB = -1;
    let bestStartBD = 0;

    // Single-pen warm starts
    for (let k = 0; k < K; k++) {
        for (const tryD of [0.35, 0.75, 1.1]) {
            outDoses[k] = tryD;
            const c = evalCost();
            if (c < bestCost) {
                bestCost = c;
                bestStartA = k;
                bestStartAD = tryD;
                bestStartB = -1;
                bestStartBD = 0;
            }
        }
        outDoses[k] = 0;
    }

    // Two-pen warm starts so subtractive secondaries (Cyan+Yellow=Green, Magenta+Yellow=Orange,
    // Cyan+Magenta=Violet) never get trapped in a single-pen neutral local minimum
    for (let i = 0; i < K; i++) {
        for (let j = i + 1; j < K; j++) {
            for (const dPair of [0.45, 0.85]) {
                outDoses[i] = dPair;
                outDoses[j] = dPair;
                const c = evalCost();
                if (c < bestCost) {
                    bestCost = c;
                    bestStartA = i;
                    bestStartAD = dPair;
                    bestStartB = j;
                    bestStartBD = dPair;
                }
            }
            outDoses[i] = 0;
            outDoses[j] = 0;
        }
    }

    if (bestStartA >= 0) outDoses[bestStartA] = bestStartAD;
    if (bestStartB >= 0) outDoses[bestStartB] = bestStartBD;

    // Coordinate descent over pen doses (2 full sweeps across decreasing step sizes)
    for (let sIdx = 0; sIdx < SOLVER_STEPS.length; sIdx++) {
        const step = SOLVER_STEPS[sIdx];
        for (let k = 0; k < K; k++) {
            const orig = outDoses[k];
            let bestVal = orig;
            const tryVal = (v: number) => {
                const clamped = Math.max(0, Math.min(maxDose, v));
                if (Math.abs(clamped - bestVal) < 1e-5) return;
                outDoses[k] = clamped;
                const c = evalCost();
                if (c < bestCost) {
                    bestCost = c;
                    bestVal = clamped;
                }
            };
            tryVal(orig + step);
            tryVal(orig - step);
            if (orig > 0 && orig <= step * 1.15) tryVal(0);
            outDoses[k] = bestVal;
        }
    }

    // Snap tiny noise doses to strict zero so highlights & unrelated hues stay crisp
    for (let k = 0; k < K; k++) {
        if (outDoses[k] < 0.03) outDoses[k] = 0;
    }

    const [fr, fg, fb] = compositePensRgb(pens, outDoses);
    const [fL, fA, fB] = linearRgbToOklab(fr, fg, fb);
    return oklabDistSq(fL, fA, fB, tL, tA, tB);
}

interface ColorGroup {
    representative: PenColorMeta;
    /** Member indices into the ordered selected pens array (broadest -> finest). */
    penIndices: number[];
}

/**
 * Groups selected pens with near-identical ink colors (e.g. 1.5 mm black marker + 0.3 mm black fine)
 * so color unmixing solves one clean channel per distinct color, then splits dose by tip scale.
 */
function groupPensByColor(orderedMetas: PenColorMeta[]): ColorGroup[] {
    const groups: ColorGroup[] = [];
    for (let i = 0; i < orderedMetas.length; i++) {
        const m = orderedMetas[i];
        let matched: ColorGroup | null = null;
        for (const g of groups) {
            if (g.representative.physics.inkType !== m.physics.inkType) continue;
            const d2 = oklabDistSq(g.representative.okL, g.representative.okA, g.representative.okB, m.okL, m.okA, m.okB);
            if (d2 < 0.055 * 0.055) {
                matched = g;
                break;
            }
        }
        if (matched) {
            matched.penIndices.push(i);
        } else {
            groups.push({ representative: m, penIndices: [i] });
        }
    }
    return groups;
}

const LUT_SIZE = 17;

/**
 * Precomputes a 17x17x17 sRGB -> per-group optical dose trilinear LUT (~15-25 ms).
 */
function buildColorSeparationLut(groups: ColorGroup[]): Float32Array {
    const G = groups.length;
    const reps = groups.map((g) => g.representative);
    const table = new Float32Array(LUT_SIZE * LUT_SIZE * LUT_SIZE * G);
    const tmpDoses = new Float32Array(G);
    const invMax = 1 / (LUT_SIZE - 1);

    for (let ir = 0; ir < LUT_SIZE; ir++) {
        const lr = srgbToLinear(ir * invMax);
        for (let ig = 0; ig < LUT_SIZE; ig++) {
            const lg = srgbToLinear(ig * invMax);
            for (let ib = 0; ib < LUT_SIZE; ib++) {
                const lb = srgbToLinear(ib * invMax);
                const [tL, tA, tB] = linearRgbToOklab(lr, lg, lb);
                solveSingleColorDoses(tL, tA, tB, reps, tmpDoses);
                const off = ((ir * LUT_SIZE + ig) * LUT_SIZE + ib) * G;
                for (let g = 0; g < G; g++) {
                    table[off + g] = tmpDoses[g];
                }
            }
        }
    }
    return table;
}

function lookupLutTrilinear(
    lut: Float32Array,
    G: number,
    sr: number,
    sg: number,
    sb: number,
    out: Float32Array,
) {
    const fx = Math.max(0, Math.min(LUT_SIZE - 1, sr * (LUT_SIZE - 1)));
    const fy = Math.max(0, Math.min(LUT_SIZE - 1, sg * (LUT_SIZE - 1)));
    const fz = Math.max(0, Math.min(LUT_SIZE - 1, sb * (LUT_SIZE - 1)));

    const x0 = Math.min(LUT_SIZE - 2, Math.floor(fx));
    const y0 = Math.min(LUT_SIZE - 2, Math.floor(fy));
    const z0 = Math.min(LUT_SIZE - 2, Math.floor(fz));
    const tx = fx - x0;
    const ty = fy - y0;
    const tz = fz - z0;

    const strideY = LUT_SIZE * G;
    const strideX = LUT_SIZE * strideY;
    const o000 = x0 * strideX + y0 * strideY + z0 * G;
    const o100 = o000 + strideX;
    const o010 = o000 + strideY;
    const o110 = o100 + strideY;
    const o001 = o000 + G;
    const o101 = o100 + G;
    const o011 = o010 + G;
    const o111 = o110 + G;

    const w000 = (1 - tx) * (1 - ty) * (1 - tz);
    const w100 = tx * (1 - ty) * (1 - tz);
    const w010 = (1 - tx) * ty * (1 - tz);
    const w110 = tx * ty * (1 - tz);
    const w001 = (1 - tx) * (1 - ty) * tz;
    const w101 = tx * (1 - ty) * tz;
    const w011 = (1 - tx) * ty * tz;
    const w111 = tx * ty * tz;

    for (let g = 0; g < G; g++) {
        out[g] =
            lut[o000 + g] * w000 +
            lut[o100 + g] * w100 +
            lut[o010 + g] * w010 +
            lut[o110 + g] * w110 +
            lut[o001 + g] * w001 +
            lut[o101 + g] * w101 +
            lut[o011 + g] * w011 +
            lut[o111 + g] * w111;
    }
}

// ---------------------------------------------------------------------------
// Pen Selection, Ordering & Role Assignment
// ---------------------------------------------------------------------------

interface PlannedPen {
    meta: PenColorMeta;
    role: RenderLayerRole;
    angleOffsetDeg: number;
}

function orderPensForDrawing(metas: PenColorMeta[]): PenColorMeta[] {
    return [...metas].sort((a, b) => {
        // Opaque near-white highlights (e.g. white paint pen) paint last over darker passes.
        // Colored/gray opaque markers (e.g. orange, yellow, gray acrylic) stay in lightness order
        // so darker fine-tip detail passes land cleanly on top when combining kits.
        const aOpaqueLight = a.physics.inkType === 'opaque' && a.okL > 0.88 && a.chroma < 0.06 ? 1 : 0;
        const bOpaqueLight = b.physics.inkType === 'opaque' && b.okL > 0.88 && b.chroma < 0.06 ? 1 : 0;
        if (aOpaqueLight !== bOpaqueLight) return aOpaqueLight - bOpaqueLight;

        // Otherwise lightest -> darkest so light tips never pick up dark ink from paper
        if (Math.abs(a.okL - b.okL) > 0.08) return b.okL - a.okL;

        // Within similar lightness, broadest -> finest so fine detail lands crisply on top
        if (Math.abs(a.physics.effectiveWidthMm - b.physics.effectiveWidthMm) > 0.08) {
            return b.physics.effectiveWidthMm - a.physics.effectiveWidthMm;
        }
        return b.chroma - a.chroma;
    });
}

function selectAndPlanPens(
    availableSpecs: PenSpec[],
    fields: ColorAnalyzedFields,
    mode: 'auto' | 'all',
    maxPens: number,
    drawDiagMm = 750,
): PlannedPen[] {
    const availableMetas = availableSpecs.map((s) => penColorMeta(resolvePenPhysics(s)));
    if (availableMetas.length === 0) return [];

    let chosenMetas: PenColorMeta[];
    if (mode === 'all' || availableMetas.length <= 1) {
        chosenMetas = orderPensForDrawing(availableMetas);
    } else {
        // Stratified sample of up to ~600 opaque pixels (emphasizing chromatic & salient regions)
        const { targetL, targetA, targetBOk, salience, opaqueMask, brightHighlight } = fields;
        const n = targetL.length;
        const sampleL: number[] = [];
        const sampleA: number[] = [];
        const sampleB: number[] = [];
        const sampleW: number[] = [];
        const stride = Math.max(1, Math.floor(n / 700));
        let meanSal = 0;
        let salCount = 0;
        for (let i = 0; i < n; i += stride) {
            if (!opaqueMask[i] || brightHighlight[i]) continue;
            const L = targetL[i];
            const A = targetA[i];
            const B = targetBOk[i];
            const chroma = Math.hypot(A, B);
            // Weight vibrant and salient pixels slightly higher so accents aren't dropped
            const w = 1 + 2.2 * chroma + 0.8 * salience[i];
            sampleL.push(L);
            sampleA.push(A);
            sampleB.push(B);
            sampleW.push(w);
            meanSal += salience[i];
            salCount++;
        }
        meanSal = salCount > 0 ? meanSal / salCount : 0;

        if (sampleL.length === 0) {
            chosenMetas = [orderPensForDrawing(availableMetas)[availableMetas.length - 1]];
        } else {
            const cap = Math.max(1, Math.min(maxPens, availableMetas.length));
            const pickedIndices: number[] = [];
            const used = new Uint8Array(availableMetas.length);
            const tmpDoses = new Float32Array(cap);

            // Baseline error of blank paper
            let totalW = 0;
            let prevErr = 0;
            for (let s = 0; s < sampleL.length; s++) {
                totalW += sampleW[s];
                prevErr += sampleW[s] * oklabDistSq(1, 0, 0, sampleL[s], sampleA[s], sampleB[s]);
            }
            prevErr /= Math.max(1e-6, totalW);

            for (let step = 0; step < cap; step++) {
                let bestIdx = -1;
                let bestScore = Infinity;
                let bestRawErr = prevErr;

                for (let ci = 0; ci < availableMetas.length; ci++) {
                    if (used[ci]) continue;
                    const trial = orderPensForDrawing([...pickedIndices.map((idx) => availableMetas[idx]), availableMetas[ci]]);
                    let errSum = 0;
                    for (let s = 0; s < sampleL.length; s++) {
                        errSum += sampleW[s] * solveSingleColorDoses(sampleL[s], sampleA[s], sampleB[s], trial, tmpDoses);
                    }
                    const meanErr = errSum / Math.max(1e-6, totalW);

                    // Mixed-tip synergy: reward pairing a fine detail pen with a broad wash pen
                    // when the image has strong salience and the candidate matches an existing tone
                    // at a much finer tip width.
                    let synergyBonus = 0;
                    const cand = availableMetas[ci];
                    if (pickedIndices.length > 0 && cand.physics.effectiveWidthMm <= 0.7) {
                        const hasFineDark = pickedIndices.some(
                            (idx) => availableMetas[idx].physics.effectiveWidthMm <= 0.7 && availableMetas[idx].okL < 0.4,
                        );
                        const hasBroadSimilar = pickedIndices.some((idx) => {
                            const p = availableMetas[idx];
                            return p.physics.effectiveWidthMm >= cand.physics.effectiveWidthMm * 1.7
                                && oklabDistSq(p.okL, p.okA, p.okB, cand.okL, cand.okA, cand.okB) < 0.08 * 0.08;
                        });
                        if (!hasFineDark && cand.okL < 0.35 && hasBroadSimilar) {
                            synergyBonus = 0.0025 * (0.4 + meanSal);
                        }
                    }

                    const score = meanErr - synergyBonus;
                    if (score < bestScore) {
                        bestScore = score;
                        bestRawErr = meanErr;
                        bestIdx = ci;
                    }
                }

                if (bestIdx < 0) break;
                const improvement = (prevErr - bestScore) / Math.max(1e-5, prevErr);
                // After picking at least 1 pen, stop if adding another pen barely helps (< 2.2%)
                if (step >= 1 && improvement < 0.022) break;

                used[bestIdx] = 1;
                pickedIndices.push(bestIdx);
                prevErr = bestRawErr;
            }

            chosenMetas = orderPensForDrawing(pickedIndices.map((idx) => availableMetas[idx]));
        }
    }

    // Assign descriptive roles & subtle anti-moiré fallback angle offsets
    let minWEff = Infinity;
    let maxWEff = 0;
    for (const m of chosenMetas) {
        if (m.physics.effectiveWidthMm < minWEff) minWEff = m.physics.effectiveWidthMm;
        if (m.physics.effectiveWidthMm > maxWEff) maxWEff = m.physics.effectiveWidthMm;
    }
    const hasMixedTips = maxWEff >= minWEff * 1.65;
    // Scale cross-layer fallback stagger down on smaller prints (fewer pen-widths across the canvas)
    // so dark passes follow the same contour flow as light passes instead of slashing across faces.
    const penResolution = drawDiagMm / Math.max(0.3, minWEff);
    const staggerScale = Math.max(0.25, Math.min(1.0, (penResolution - 250) / 650));
    const angleSchedule = [0, 22, -22, 44, -44, 66, -66, 88].map((a) => Math.round(a * staggerScale));
    const groups = groupPensByColor(chosenMetas);
    const groupAngleByPen = new Map<number, number>();
    groups.forEach((g, gi) => {
        const baseOff = angleSchedule[gi % angleSchedule.length];
        g.penIndices.forEach((pi, memberIdx) => {
            // Same-color mixed tips keep aligned flow with at most a subtle 8° offset
            groupAngleByPen.set(pi, baseOff + memberIdx * 8);
        });
    });

    return chosenMetas.map((meta, idx) => {
        let role: RenderLayerRole;
        const isNeutralDark = meta.okL < 0.34 && meta.chroma < 0.06;
        const isBroad = hasMixedTips && meta.physics.effectiveWidthMm >= minWEff * 1.65;
        if (chosenMetas.length === 1) {
            role = 'mono';
        } else if (isBroad) {
            role = isNeutralDark ? 'shadow' : 'wash';
        } else if (isNeutralDark) {
            role = hasMixedTips || meta.physics.effectiveWidthMm <= 0.7 ? 'detail' : 'shadow';
        } else if (meta.chroma >= 0.05) {
            role = 'color';
        } else {
            role = meta.physics.effectiveWidthMm <= 0.7 ? 'detail' : 'wash';
        }
        return {
            meta,
            role,
            angleOffsetDeg: groupAngleByPen.get(idx) ?? 0,
        };
    });
}

// ---------------------------------------------------------------------------
// Per-Pass Streamline Tracing + Command Emission
// ---------------------------------------------------------------------------

function emitLayerCommands(
    strokes: Pt[][],
    params: MultiPenCopperplateParams,
    canJoin: (a: Pt, b: Pt) => boolean,
    joinDarkMm: number,
    salience: Float32Array,
    gw: number,
    gh: number,
    ppm: number,
    addPlateBorder: boolean,
    fastDraft = false,
): {
    commands: string[];
    distance: number;
    drawDistance: number;
    penLiftCount: number;
    commandBytes: number;
    strokeCount: number;
    exceedsByteLimit: boolean;
} {
    const ordered = fastDraft
        ? strokes.filter((s) => s.length >= 2)
        : orderStrokesOptimized(strokes, params.homeX, params.homeY, canJoin, joinDarkMm);

    let borderStrokeIdx = -1;
    if (addPlateBorder) {
        const b = 0.6;
        const bl = Math.max(b, params.bounds.left + b);
        const br = Math.min(params.widthMm - b, params.bounds.right - b);
        const bt = Math.max(b, params.bounds.top + b);
        const bb = Math.min(params.heightMm - b, params.bounds.bottom - b);
        if (br > bl + 2 && bb > bt + 2) {
            borderStrokeIdx = ordered.length;
            ordered.push([
                { x: bl, y: bt },
                { x: br, y: bt },
                { x: br, y: bb },
                { x: bl, y: bb },
                { x: bl, y: bt },
            ]);
        }
    }

    const body: string[] = ['p0'];
    let lastX = Math.round(params.homeX * 10) / 10;
    let lastY = Math.round(params.homeY * 10) / 10;
    body.push(`${fmtCoord(lastX)} ${fmtCoord(lastY)}`);

    let totalDistance = 0;
    let drawDistance = 0;
    let penDown = false;
    let penLiftCount = 0;
    let lastEnd: Pt | null = null;

    const roundX = (v: number) => Math.round(Math.max(0, Math.min(params.widthMm, v)) * 10) / 10;
    const roundY = (v: number) => Math.round(Math.max(0, Math.min(params.heightMm, v)) * 10) / 10;

    const moveTo = (rawX: number, rawY: number) => {
        const rx = roundX(rawX);
        const ry = roundY(rawY);
        if (rx === lastX && ry === lastY) return;
        const d = Math.hypot(rx - lastX, ry - lastY);
        totalDistance += d;
        if (penDown) drawDistance += d;
        body.push(`${fmtCoord(rx)} ${fmtCoord(ry)}`);
        lastX = rx;
        lastY = ry;
    };

    const curveTo = (rawX1: number, rawY1: number, rawX2: number, rawY2: number, rawX3: number, rawY3: number) => {
        const x1 = roundX(rawX1);
        const y1 = roundY(rawY1);
        const x2 = roundX(rawX2);
        const y2 = roundY(rawY2);
        const x3 = roundX(rawX3);
        const y3 = roundY(rawY3);
        if (x3 === lastX && y3 === lastY && x1 === lastX && y1 === lastY && x2 === lastX && y2 === lastY) {
            return;
        }
        const d = cubicArcLength({ x: lastX, y: lastY }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x: x3, y: y3 });
        if (d < 1e-4) return;
        totalDistance += d;
        if (penDown) drawDistance += d;
        body.push(`c ${fmtCoord(x1)} ${fmtCoord(y1)} ${fmtCoord(x2)} ${fmtCoord(y2)} ${fmtCoord(x3)} ${fmtCoord(y3)}`);
        lastX = x3;
        lastY = y3;
    };

    const fitBounds = {
        minX: Math.max(0, params.bounds.left),
        minY: Math.max(0, params.bounds.top),
        maxX: Math.min(params.widthMm, params.bounds.right),
        maxY: Math.min(params.heightMm, params.bounds.bottom),
    };

    for (let i = 0; i < ordered.length; i++) {
        const st = ordered[i];
        if (st.length < 2) continue;
        if (penDown && lastEnd !== null && canJoin(lastEnd, st[0])) {
            moveTo(st[0].x, st[0].y);
        } else {
            if (penDown) {
                body.push('p0');
                penDown = false;
                penLiftCount++;
            }
            moveTo(st[0].x, st[0].y);
            body.push('p1');
            penDown = true;
        }
        if (i === borderStrokeIdx) {
            for (let k = 1; k < st.length; k++) moveTo(st[k].x, st[k].y);
        } else if (fastDraft) {
            const simp = simplifyPolylineRdp(st, 0.18);
            for (let k = 1; k < simp.length; k++) moveTo(simp[k].x, simp[k].y);
        } else {
            let maxSal = 0;
            for (let k = 0; k < st.length; k += 3) {
                const gx = Math.max(0, Math.min(gw - 1, Math.floor(st[k].x * ppm)));
                const gy = Math.max(0, Math.min(gh - 1, Math.floor(st[k].y * ppm)));
                const s = salience[gy * gw + gx];
                if (s > maxSal) maxSal = s;
            }
            const tol = maxSal > 0.30 ? 0.10 : 0.20;
            const segs = fitStrokeToSegments(st, tol, { bounds: fitBounds });
            for (let k = 0; k < segs.length; k++) {
                const seg = segs[k];
                if (seg.kind === 'cubic') {
                    curveTo(seg.c1.x, seg.c1.y, seg.c2.x, seg.c2.y, seg.end.x, seg.end.y);
                } else {
                    moveTo(seg.end.x, seg.end.y);
                }
            }
        }
        lastEnd = st[st.length - 1];
    }

    if (penDown) {
        body.push('p0');
        penLiftCount++;
    }

    const commands = [`d${totalDistance.toFixed(1)}`, `h${fmtCoord(params.heightMm)}`, ...body];
    const commandBytes = commandByteSize(commands);
    const exceedsByteLimit = params.maxBytes !== undefined && commandBytes > params.maxBytes;

    return {
        commands,
        distance: +totalDistance.toFixed(1),
        drawDistance: +drawDistance.toFixed(1),
        penLiftCount,
        commandBytes,
        strokeCount: ordered.length,
        exceedsByteLimit,
    };
}

// ---------------------------------------------------------------------------
// Core Multi-Pen Generator
// ---------------------------------------------------------------------------

export function generateMultiPenCopperplateFlow(
    source: LinearSourceField,
    availableSpecs: PenSpec[],
    params: MultiPenCopperplateParams,
    updateStatus: updateStatusFn = () => {},
    options?: MultiPenGenerateOptions,
): GeneratedMultiPenCopperplate {
    updateStatus(COPPERPLATE_COLOR_STEPS[0], 0);
    const resolvedSpecs = availableSpecs.length > 0 ? availableSpecs : [resolvePenPhysics().spec];
    const finestWidthMm = resolvedSpecs.reduce((m, s) => Math.min(m, s.tipWidthMm), 5.0);
    const fields = analyzeColorFields(source, finestWidthMm, params, options);
    const {
        gw, gh, pxPerMm: ppm,
        targetR, targetG, targetB, targetL, targetA, targetBOk,
        ridge, salience, brightHighlight, opaqueMask,
    } = fields;
    const n = gw * gh;

    const sizeScale = drawingSizeScale(params.widthMm, params.heightMm, params.bounds);
    const bw = params.bounds.right - params.bounds.left;
    const bh = params.bounds.bottom - params.bounds.top;
    const drawDiagMm = bw > 1 && bh > 1 ? Math.hypot(bw, bh) : Math.hypot(params.widthMm, params.heightMm);

    updateStatus(COPPERPLATE_COLOR_STEPS[1], 0);
    const plan = selectAndPlanPens(
        resolvedSpecs,
        fields,
        params.penSelectionMode ?? 'auto',
        params.maxPens ?? 4,
        drawDiagMm,
    );

    const margin = params.plateBorder ? 1.4 : 0.4;
    const minX = Math.max(margin, params.bounds.left + margin * 0.5);
    const maxX = Math.min(params.widthMm - margin, params.bounds.right - margin * 0.5);
    const minY = Math.max(margin, params.bounds.top + margin * 0.5);
    const maxY = Math.min(params.heightMm - margin, params.bounds.bottom - margin * 0.5);

    if (plan.length === 0 || maxX <= minX + 1 || maxY <= minY + 1) {
        const fallbackPen = plan[0]?.meta.physics.spec ?? resolvedSpecs[0];
        const cmds = ['d0.0', `h${fmtCoord(params.heightMm)}`, 'p0'];
        const layer: RenderLayer = {
            id: fallbackPen.id ?? 'pass-0',
            passIndex: 0,
            pen: fallbackPen,
            role: 'mono',
            commands: cmds,
            distance: 0,
            drawDistance: 0,
            penLiftCount: 0,
            commandBytes: commandByteSize(cmds),
            strokeCount: 0,
            exceedsByteLimit: false,
        };
        return {
            layers: [layer],
            distance: 0,
            drawDistance: 0,
            penLiftCount: 0,
            maxLayerBytes: layer.commandBytes,
            totalBytes: layer.commandBytes,
            exceedsByteLimit: false,
        };
    }

    // Build 17x17x17 OKLab dose unmixing LUT over color groups
    const orderedMetas = plan.map((p) => p.meta);
    const groups = groupPensByColor(orderedMetas);
    const G = groups.length;
    const lut = buildColorSeparationLut(groups);

    // Unmix every grid pixel into per-pen target coverage maps
    const K = plan.length;
    const penTargetCov: Float32Array[] = Array.from({ length: K }, () => new Float32Array(n));
    const tmpGroupDoses = new Float32Array(G);

    // Fast linear -> sRGB LUT for trilinear indexing
    const linToSrgbLut = new Float32Array(1025);
    for (let i = 0; i <= 1024; i++) linToSrgbLut[i] = linearToSrgb(i / 1024);
    const fastSrgb = (v: number) => linToSrgbLut[Math.max(0, Math.min(1024, Math.round(v * 1024)))];

    for (let i = 0; i < n; i++) {
        if (!opaqueMask[i] || brightHighlight[i]) continue;
        const sr = fastSrgb(targetR[i]);
        const sg = fastSrgb(targetG[i]);
        const sb = fastSrgb(targetB[i]);
        lookupLutTrilinear(lut, G, sr, sg, sb, tmpGroupDoses);

        for (let gi = 0; gi < G; gi++) {
            const gDose = tmpGroupDoses[gi];
            if (gDose <= 0.025) continue;
            const members = groups[gi].penIndices;
            if (members.length === 1) {
                penTargetCov[members[0]][i] = Math.min(1.25, gDose);
            } else {
                // Split a same-color mixed-tip group (broadest -> finest):
                // Broad pens take smooth, medium-to-dark base fills; fine pens take light
                // midtones, high-salience detail zones, and final dark reinforcement.
                const sal = salience[i];
                const rdg = ridge[i];
                const detailMask = Math.max(0, Math.min(1, sal * 1.35 + rdg * 0.65));
                let remaining = gDose;
                for (let mi = 0; mi < members.length - 1; mi++) {
                    const pIdx = members[mi];
                    // Broad pen engages cleanly above dose 0.30 in low-salience zones
                    const toneGate = Math.max(0, Math.min(1, (remaining - 0.26) / 0.30));
                    const broadShare = toneGate * (1 - 0.72 * detailMask) * 0.80;
                    const assigned = remaining * broadShare;
                    penTargetCov[pIdx][i] = Math.min(1.15, assigned);
                    remaining = Math.max(0, remaining - assigned);
                }
                // Finest pen receives remaining tone + detail
                penTargetCov[members[members.length - 1]][i] = Math.min(1.25, remaining);
            }
        }
    }

    // Smooth broad wash/shadow maps slightly so wide markers don't chase 1-pixel noise
    for (let k = 0; k < K; k++) {
        if (plan[k].role === 'wash' || plan[k].role === 'shadow') {
            const blurSigma = Math.min(2.5, plan[k].meta.physics.effectiveWidthMm * 0.55) * ppm;
            gaussianBlurInPlace(penTargetCov[k], gw, gh, blurSigma);
        }
    }

    updateStatus(COPPERPLATE_COLOR_STEPS[1], 1);
    updateStatus(COPPERPLATE_COLOR_STEPS[2], 0);

    // Pre-blur target RGB at viewing-distance scale (scaled to physical drawing size)
    const eyeSigmaPx = Math.max(0.85, Math.min(2.2, 2.0 * sizeScale)) * ppm;
    const tgtRBlur = targetR.slice();
    const tgtGBlur = targetG.slice();
    const tgtBBlur = targetB.slice();
    gaussianBlurInPlace(tgtRBlur, gw, gh, eyeSigmaPx);
    gaussianBlurInPlace(tgtGBlur, gw, gh, eyeSigmaPx);
    gaussianBlurInPlace(tgtBBlur, gw, gh, eyeSigmaPx);

    // Cumulative planned RGB targets after each pass 0..k so intermediate passes compare against
    // the exact expected canvas state through pass k (never aborting a multi-ink mix early!).
    const cumPlanR = new Float32Array(n);
    const cumPlanG = new Float32Array(n);
    const cumPlanB = new Float32Array(n);
    cumPlanR.fill(1);
    cumPlanG.fill(1);
    cumPlanB.fill(1);

    const canvas = new LiveRgbInkCanvas(gw, gh, ppm);
    const densityScale = Math.max(0.55, Math.min(1.5, params.densityScale));
    const densityCalib = 1.03 * densityScale;
    const minSpacingMult = Math.max(0.76, Math.min(1.45, 0.96 / densityScale));
    const stopRatio = 0.73;

    // Track per-pass traced strokes before final travel optimization
    const passStrokes: { planItem: PlannedPen; strokes: Pt[][]; cov: Float32Array; activePixels: number }[] = [];

    for (let k = 0; k < K; k++) {
        const item = plan[k];
        const physics = item.meta.physics;
        const wEff = physics.effectiveWidthMm;
        const baseCov = penTargetCov[k];
        const [inkR, inkG, inkB] = physics.inkRgb;
        const log1ma = item.meta.log1ma;
        const inkType = physics.inkType;

        // Advance cumulative planned RGB through pass k using exact areal line coverage
        const [sr, sg, sb] = item.meta.strokeRgb;
        for (let i = 0; i < n; i++) {
            const c = baseCov[i];
            if (c <= 0) continue;
            cumPlanR[i] = applyArealCoverageChannel(cumPlanR[i], sr, inkR, c, inkType);
            cumPlanG[i] = applyArealCoverageChannel(cumPlanG[i], sg, inkG, c, inkType);
            cumPlanB[i] = applyArealCoverageChannel(cumPlanB[i], sb, inkB, c, inkType);
        }

        const isLastPass = k === K - 1;
        const passGoalR = isLastPass ? tgtRBlur : cumPlanR.slice();
        const passGoalG = isLastPass ? tgtGBlur : cumPlanG.slice();
        const passGoalB = isLastPass ? tgtBBlur : cumPlanB.slice();
        if (!isLastPass) {
            gaussianBlurInPlace(passGoalR, gw, gh, eyeSigmaPx);
            gaussianBlurInPlace(passGoalG, gw, gh, eyeSigmaPx);
            gaussianBlurInPlace(passGoalB, gw, gh, eyeSigmaPx);
        }

        // Build per-layer flow field (identical on strong contours, staggered in flat areas)
        const { tx, ty } = buildLayerFlowVectors(
            fields,
            params.backgroundAngleDeg + item.angleOffsetDeg,
            params.flowSmoothness,
            sizeScale,
        );

        // Live residual refinement: compares actual LiveRgbInkCanvas against this pass's cumulative goal.
        const layerCov = baseCov.slice();
        if (k > 0) {
            const curRB = canvas.curR.slice();
            const curGB = canvas.curG.slice();
            const curBB = canvas.curB.slice();
            gaussianBlurInPlace(curRB, gw, gh, eyeSigmaPx);
            gaussianBlurInPlace(curGB, gw, gh, eyeSigmaPx);
            gaussianBlurInPlace(curBB, gw, gh, eyeSigmaPx);

            const isDarkDetail = item.meta.okL < 0.34 && item.meta.chroma < 0.06;

            for (let i = 0; i < n; i++) {
                if (!opaqueMask[i] || brightHighlight[i]) {
                    layerCov[i] = 0;
                    continue;
                }
                if (baseCov[i] <= 0.03 && !isLastPass) continue;
                const cR = curRB[i];
                const cG = curGB[i];
                const cB = curBB[i];
                const [cL, cA, cBk] = linearRgbToOklab(cR, cG, cB);
                const [gL, gA, gBk] = linearRgbToOklab(passGoalR[i], passGoalG[i], passGoalB[i]);
                const errNow = oklabDistSq(cL, cA, cBk, gL, gA, gBk);

                const nR = applyArealCoverageChannel(cR, sr, inkR, 0.35, inkType);
                const nG = applyArealCoverageChannel(cG, sg, inkG, 0.35, inkType);
                const nB = applyArealCoverageChannel(cB, sb, inkB, 0.35, inkType);
                const [nL, nA, nBk] = linearRgbToOklab(nR, nG, nB);
                const errAfter = oklabDistSq(nL, nA, nBk, gL, gA, gBk);

                if (errAfter >= errNow && isLastPass) {
                    layerCov[i] *= 0.25;
                } else if (errAfter < errNow && (isLastPass || isDarkDetail) && baseCov[i] > 0.04) {
                    const gain = Math.sqrt(Math.max(0, errNow - errAfter));
                    layerCov[i] = Math.min(1.25, Math.max(layerCov[i], gain * 1.15));
                }
            }
        }

        const spacingMap = new Float32Array(n);
        const allowMap = new Uint8Array(n);
        // Shared paper soak guard scales gently for multi-pass fine pens
        const sharedSoakCap = Math.min(2.8, Math.max(1.8, physics.maxPasses * 0.72));
        const minD = wEff * minSpacingMult;
        const maxD = Math.max(12, wEff * 10);
        let activePixels = 0;

        for (let i = 0; i < n; i++) {
            const cov = layerCov[i];
            const wLocal = physics.anisotropic
                ? physics.strokeWidthAtAngle(Math.atan2(ty[i], tx[i]))
                : wEff;
            const localMinD = wLocal * minSpacingMult;
            const cal = Math.min(1.25, cov * densityCalib);
            spacingMap[i] = Math.max(localMinD, Math.min(maxD, wLocal / Math.max(0.01, cal)));
            const ok = cov > 0.045 && !brightHighlight[i] && opaqueMask[i] && canvas.physicalPasses[i] <= sharedSoakCap;
            allowMap[i] = ok ? 1 : 0;
            if (ok) activePixels++;
        }

        if (activePixels < 8) {
            updateStatus(COPPERPLATE_COLOR_STEPS[2], (k + 1) / K);
            continue;
        }

        const grid = new FastSpatialGrid(params.widthMm, params.heightMm, Math.max(2.0, wEff * 2.0));
        const layerStrokes: Pt[][] = [];

        // Finer RK2 step for fine tips so tight curves stay crisp
        const stepMm = Math.max(0.45, Math.min(1.2, wEff * 0.55));
        const maxSteps = Math.min(900, Math.ceil(550 / stepMm));
        const fwdX = new Float32Array(maxSteps + 2);
        const fwdY = new Float32Array(maxSteps + 2);
        const bwdX = new Float32Array(maxSteps + 2);
        const bwdY = new Float32Array(maxSteps + 2);
        const outX = new Float32Array(maxSteps * 2 + 4);
        const outY = new Float32Array(maxSteps * 2 + 4);

        let qCap = 65536;
        let qX = new Float32Array(qCap);
        let qY = new Float32Array(qCap);
        let qHead = 0;
        let qTail = 0;

        const pushSeed = (sx: number, sy: number) => {
            if (sx <= minX || sx >= maxX || sy <= minY || sy >= maxY) return;
            if (qTail >= qCap) {
                const active = qTail - qHead;
                if (qHead > qCap * 0.5) {
                    qX.copyWithin(0, qHead, qTail);
                    qY.copyWithin(0, qHead, qTail);
                    qHead = 0;
                    qTail = active;
                } else {
                    const nextCap = qCap * 2;
                    const nx = new Float32Array(nextCap);
                    const ny = new Float32Array(nextCap);
                    nx.set(qX.subarray(qHead, qTail), 0);
                    ny.set(qY.subarray(qHead, qTail), 0);
                    qX = nx;
                    qY = ny;
                    qCap = nextCap;
                    qHead = 0;
                    qTail = active;
                }
            }
            qX[qTail] = sx;
            qY[qTail] = sy;
            qTail++;
        };

        const enqueuePerp = (xs: Float32Array, ys: Float32Array, len: number, stride = 5) => {
            for (let i = 0; i < len; i += stride) {
                const x = xs[i];
                const y = ys[i];
                const [vx, vy] = sampleVec(tx, ty, x, y, ppm, gw, gh);
                const nx = -vy;
                const ny = vx;
                const gx = Math.max(0, Math.min(gw - 1, Math.floor(x * ppm)));
                const gy = Math.max(0, Math.min(gh - 1, Math.floor(y * ppm)));
                const dReq = spacingMap[gy * gw + gx];
                pushSeed(x + nx * dReq, y + ny * dReq);
                pushSeed(x - nx * dReq, y - ny * dReq);
            }
        };

        const minStrokeMm = Math.max(2.4, Math.max(4.5 * sizeScale, wEff * (sizeScale < 0.7 ? 4.5 : 6.5)));
        const minSalientMm = Math.max(1.5, Math.max(2.5 * sizeScale, wEff * (sizeScale < 0.7 ? 2.4 : 3.0)));
        const minStrokePts = Math.max(4, Math.round(minStrokeMm / stepMm));
        const minSalientPts = Math.max(3, Math.round(minSalientMm / stepMm));
        let strokeId = 0;

        // Per-layer own pass tracker so a single layer never over-stacks on itself
        const ownPasses = new Float32Array(n);
        const ownMaxPasses = Math.min(1.65, physics.maxPasses * 0.62);

        // Combined pass guard: stop if EITHER this layer exceeds its own limit OR shared paper soak is reached
        const combinedPasses = new Float32Array(n);
        const scaleShared = ownMaxPasses / Math.max(0.5, sharedSoakCap);
        for (let i = 0; i < n; i++) {
            combinedPasses[i] = canvas.physicalPasses[i] * scaleShared;
        }

        const commitStroke = (len: number, enqueue: boolean) => {
            grid.addStroke(outX, outY, len, strokeId);
            canvas.addStroke(outX, outY, len, physics, combinedPasses, scaleShared);
            for (let i = 0; i < len; i++) {
                const gx = Math.max(0, Math.min(gw - 1, Math.floor(outX[i] * ppm)));
                const gy = Math.max(0, Math.min(gh - 1, Math.floor(outY[i] * ppm)));
                const gi = gy * gw + gx;
                const op = ownPasses[gi] + 0.9;
                ownPasses[gi] = op;
                if (op > combinedPasses[gi]) combinedPasses[gi] = op;
            }
            const pts: Pt[] = new Array(len);
            for (let i = 0; i < len; i++) pts[i] = { x: outX[i], y: outY[i] };
            layerStrokes.push(pts);
            if (enqueue) enqueuePerp(outX, outY, len, 5);
        };

        // PASS 1: Salient structural & strong color-core seeds
        const ss1 = Math.max(2, Math.round(Math.max(1.4, wEff * 2.2) * ppm));
        const p1Cands: { idx: number; score: number }[] = [];
        for (let iy = Math.floor(ss1 / 2); iy < gh; iy += ss1) {
            const row = iy * gw;
            for (let ix = Math.floor(ss1 / 2); ix < gw; ix += ss1) {
                const gi = row + ix;
                if (!allowMap[gi]) continue;
                const cov = layerCov[gi];
                if (cov <= 0.16) continue;
                const sc = (0.35 + ridge[gi] * 0.8 + salience[gi] * 0.9) * cov;
                if (sc >= 0.22) p1Cands.push({ idx: gi, score: sc });
            }
        }
        p1Cands.sort((a, b) => b.score - a.score);

        for (let ci = 0; ci < p1Cands.length; ci++) {
            const gi = p1Cands[ci].idx;
            const iy = Math.floor(gi / gw);
            const ix = gi - iy * gw;
            const sx = (ix + 0.5) / ppm;
            const sy = (iy + 0.5) / ppm;
            if (sx <= minX || sx >= maxX || sy <= minY || sy >= maxY) continue;
            if (canvas.physicalPasses[gi] > sharedSoakCap || ownPasses[gi] > ownMaxPasses) continue;
            const dReq = spacingMap[gi];
            if (grid.tooClose(sx, sy, dReq * 0.90, -1, null, null, 0, 0)) continue;

            strokeId++;
            const len = traceStreamline(
                sx, sy, tx, ty, spacingMap, allowMap, combinedPasses, grid,
                minX, maxX, minY, maxY, ppm, gw, gh,
                stepMm, maxSteps, stopRatio, ownMaxPasses, strokeId,
                fwdX, fwdY, bwdX, bwdY, outX, outY,
            );
            const mp = salience[gi] > 0.25 ? minSalientPts : Math.max(4, minStrokePts - 2);
            if (len >= mp) {
                commitStroke(len, true);
            }
        }

        // PASS 2a: Jobard-Lefer Perpendicular Queue Propagation
        const drainQueue = (minPts: number, stopR: number, sepMult: number, maxP: number) => {
            while (qHead < qTail) {
                const sx = qX[qHead];
                const sy = qY[qHead];
                qHead++;
                const gx = Math.max(0, Math.min(gw - 1, Math.floor(sx * ppm)));
                const gy = Math.max(0, Math.min(gh - 1, Math.floor(sy * ppm)));
                const gi = gy * gw + gx;
                if (!allowMap[gi] || combinedPasses[gi] > maxP) continue;
                const dReq = spacingMap[gi];
                if (grid.tooClose(sx, sy, dReq * sepMult, -1, null, null, 0, 0)) continue;

                strokeId++;
                const len = traceStreamline(
                    sx, sy, tx, ty, spacingMap, allowMap, combinedPasses, grid,
                    minX, maxX, minY, maxY, ppm, gw, gh,
                    stepMm, maxSteps, stopR, maxP, strokeId,
                    fwdX, fwdY, bwdX, bwdY, outX, outY,
                );
                const mp = salience[gi] > 0.30 ? minSalientPts : minPts;
                if (len >= mp) {
                    commitStroke(len, true);
                }
            }
        };

        drainQueue(minStrokePts, stopRatio, 0.88, ownMaxPasses);

        // PASS 2b/2c: Live RGB OKLab Residual Seam & Island Filling (against passGoal through pass k)
        // On small drawings, keep dark-pen seam-filling gentler so high-contrast ink doesn't pack into heavy bands.
        const darkSmallDamp = sizeScale < 0.7 && item.meta.okL < 0.35 ? 1 : 0;
        const seamRounds = [
            {
                seedMm: Math.max(1.3, wEff * 2.2),
                sepM: darkSmallDamp ? 0.88 : 0.84,
                stopR: stopRatio,
                minL: minStrokePts,
                thresh: darkSmallDamp ? 0.036 : 0.025,
                prop: true,
            },
            {
                seedMm: Math.max(1.1, wEff * 1.6),
                sepM: darkSmallDamp ? 0.82 : 0.74,
                stopR: stopRatio * (darkSmallDamp ? 0.92 : 0.86),
                minL: Math.max(4, minStrokePts - 2),
                thresh: darkSmallDamp ? 0.055 : 0.038,
                prop: false,
            },
        ];

        for (let rIdx = 0; rIdx < seamRounds.length; rIdx++) {
            const cfg = seamRounds[rIdx];
            const curRB = canvas.curR.slice();
            const curGB = canvas.curG.slice();
            const curBB = canvas.curB.slice();
            gaussianBlurInPlace(curRB, gw, gh, eyeSigmaPx);
            gaussianBlurInPlace(curGB, gw, gh, eyeSigmaPx);
            gaussianBlurInPlace(curBB, gw, gh, eyeSigmaPx);

            const ss = Math.max(2, Math.round(cfg.seedMm * ppm));
            const cands: { idx: number; prio: number }[] = [];
            for (let iy = Math.floor(ss / 2); iy < gh; iy += ss) {
                const row = iy * gw;
                for (let ix = Math.floor(ss / 2); ix < gw; ix += ss) {
                    const gi = row + ix;
                    if (!allowMap[gi] || combinedPasses[gi] > ownMaxPasses) continue;
                    const cR = curRB[gi];
                    const cG = curGB[gi];
                    const cB = curBB[gi];
                    const [cL, cA, cBk] = linearRgbToOklab(cR, cG, cB);
                    const [tL, tA, tBk] = linearRgbToOklab(passGoalR[gi], passGoalG[gi], passGoalB[gi]);
                    const errBefore = oklabDistSq(cL, cA, cBk, tL, tA, tBk);

                    const nR = applyArealCoverageChannel(cR, sr, inkR, 0.45, inkType);
                    const nG = applyArealCoverageChannel(cG, sg, inkG, 0.45, inkType);
                    const nB = applyArealCoverageChannel(cB, sb, inkB, 0.45, inkType);
                    const [nL, nA, nBk] = linearRgbToOklab(nR, nG, nB);
                    const errAfter = oklabDistSq(nL, nA, nBk, tL, tA, tBk);

                    if (errAfter >= errBefore) continue;
                    const gain = Math.sqrt(errBefore) - Math.sqrt(errAfter);
                    const prio = gain * (0.65 + 0.85 * layerCov[gi]) * (1 + 0.8 * salience[gi]);
                    if (prio >= cfg.thresh) cands.push({ idx: gi, prio });
                }
            }
            cands.sort((a, b) => b.prio - a.prio);

            for (let ci = 0; ci < cands.length; ci++) {
                const gi = cands[ci].idx;
                if (combinedPasses[gi] > ownMaxPasses) continue;
                const iy = Math.floor(gi / gw);
                const ix = gi - iy * gw;
                const sx = (ix + 0.5) / ppm;
                const sy = (iy + 0.5) / ppm;
                if (sx <= minX || sx >= maxX || sy <= minY || sy >= maxY) continue;
                const dReq = spacingMap[gi];
                if (grid.tooClose(sx, sy, dReq * cfg.sepM, -1, null, null, 0, 0)) continue;

                strokeId++;
                const len = traceStreamline(
                    sx, sy, tx, ty, spacingMap, allowMap, combinedPasses, grid,
                    minX, maxX, minY, maxY, ppm, gw, gh,
                    stepMm, maxSteps, cfg.stopR, ownMaxPasses, strokeId,
                    fwdX, fwdY, bwdX, bwdY, outX, outY,
                );
                const mp = salience[gi] > 0.30 ? minSalientPts : cfg.minL;
                if (len >= mp) {
                    commitStroke(len, cfg.prop);
                    if (cfg.prop) drainQueue(cfg.minL, cfg.stopR, cfg.sepM, ownMaxPasses);
                }
            }
        }

        if (layerStrokes.length > 0) {
            passStrokes.push({ planItem: item, strokes: layerStrokes, cov: layerCov, activePixels });
        }
        updateStatus(COPPERPLATE_COLOR_STEPS[2], (k + 1) / K);
    }

    // Refine 'accent' role for chromatic passes that cover a small share of the image
    let totalOpaque = 0;
    for (let i = 0; i < n; i++) if (opaqueMask[i]) totalOpaque++;
    for (const ps of passStrokes) {
        if (ps.planItem.role === 'color' && totalOpaque > 0 && ps.activePixels / totalOpaque < 0.14) {
            ps.planItem.role = 'accent';
        }
    }

    // Fallback empty layer if every pass produced zero strokes (e.g. blank image)
    if (passStrokes.length === 0) {
        const fallbackPen = plan[plan.length - 1].meta.physics.spec;
        const cmds = ['d0.0', `h${fmtCoord(params.heightMm)}`, 'p0'];
        const layer: RenderLayer = {
            id: fallbackPen.id ?? 'pass-0',
            passIndex: 0,
            pen: fallbackPen,
            role: 'mono',
            commands: cmds,
            distance: 0,
            drawDistance: 0,
            penLiftCount: 0,
            commandBytes: commandByteSize(cmds),
            strokeCount: 0,
            exceedsByteLimit: false,
        };
        return {
            layers: [layer],
            distance: 0,
            drawDistance: 0,
            penLiftCount: 0,
            maxLayerBytes: layer.commandBytes,
            totalBytes: layer.commandBytes,
            exceedsByteLimit: false,
        };
    }

    // Optimize travel & emit per-pass Mural commands
    updateStatus(COPPERPLATE_COLOR_STEPS[3], 0);
    const layers: RenderLayer[] = [];
    let totalDistance = 0;
    let totalDrawDistance = 0;
    let totalPenLifts = 0;
    let maxLayerBytes = 0;
    let totalBytes = 0;
    let anyExceeds = false;

    for (let li = 0; li < passStrokes.length; li++) {
        const { planItem, strokes, cov } = passStrokes[li];
        const physics = planItem.meta.physics;
        const wEff = physics.effectiveWidthMm;

        const joinShortMm = Math.max(1.5, wEff * 1.8);
        const joinMidMm = Math.max(2.4, wEff * 2.6);
        const joinDarkMm = Math.max(3.8, wEff * 4.0);
        const maxJoinPasses = Math.min(2.6, physics.maxPasses * 0.85);

        const canJoin = (a: Pt, b: Pt): boolean => {
            const d = Math.hypot(b.x - a.x, b.y - a.y);
            if (d > joinDarkMm) return false;
            const steps = Math.max(2, Math.ceil(d * 2));
            let minCov = 1;
            let maxP = 0;
            for (let s = 1; s < steps; s++) {
                const t = s / steps;
                const x = a.x + (b.x - a.x) * t;
                const y = a.y + (b.y - a.y) * t;
                const gx = Math.max(0, Math.min(gw - 1, Math.floor(x * ppm)));
                const gy = Math.max(0, Math.min(gh - 1, Math.floor(y * ppm)));
                const gi = gy * gw + gx;
                if (!opaqueMask[gi] || brightHighlight[gi]) return false;
                if (cov[gi] < minCov) minCov = cov[gi];
                if (canvas.physicalPasses[gi] > maxP) maxP = canvas.physicalPasses[gi];
            }
            if (maxP > maxJoinPasses) return false;
            if (d <= joinShortMm) return minCov >= 0.30;
            if (d <= joinMidMm) return minCov >= 0.48;
            return minCov >= 0.72;
        };

        const addBorder = params.plateBorder && li === passStrokes.length - 1;
        const emitted = emitLayerCommands(
            strokes,
            params,
            canJoin,
            joinDarkMm,
            salience,
            gw,
            gh,
            ppm,
            addBorder,
            options?.fastDraft === true,
        );

        layers.push({
            id: planItem.meta.physics.spec.id ? `${planItem.meta.physics.spec.id}-${li}` : `pass-${li}`,
            passIndex: li,
            pen: planItem.meta.physics.spec,
            role: planItem.role,
            commands: emitted.commands,
            distance: emitted.distance,
            drawDistance: emitted.drawDistance,
            penLiftCount: emitted.penLiftCount,
            commandBytes: emitted.commandBytes,
            strokeCount: emitted.strokeCount,
            exceedsByteLimit: emitted.exceedsByteLimit,
        });

        totalDistance += emitted.distance;
        totalDrawDistance += emitted.drawDistance;
        totalPenLifts += emitted.penLiftCount;
        if (emitted.commandBytes > maxLayerBytes) maxLayerBytes = emitted.commandBytes;
        totalBytes += emitted.commandBytes;
        if (emitted.exceedsByteLimit) anyExceeds = true;

        updateStatus(COPPERPLATE_COLOR_STEPS[3], (li + 1) / passStrokes.length);
    }

    return {
        layers,
        distance: +totalDistance.toFixed(1),
        drawDistance: +totalDrawDistance.toFixed(1),
        penLiftCount: totalPenLifts,
        maxLayerBytes,
        totalBytes,
        exceedsByteLimit: anyExceeds,
    };
}
