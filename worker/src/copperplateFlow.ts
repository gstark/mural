// Automated Physics-Feedback Anisotropic Engraving ("Copperplate Flow") renderer.
// Pure TypeScript (zero paper.js / DOM / external deps), sharing Mural's PenPhysics,
// LinearSourceField, InkSim commandRasterizer, and perceptual printScore.
//
// Pipeline:
// 1. Sample unmodified linear reflectance & alpha onto a physical mm working grid.
// 2. Compute multi-scale Sobel structure tensors (ultra-fine, medium, broad + calm prior)
//    blended automatically by local coherence, gradient energy, and cornerness (lambda_2)
//    so intricate anatomy (eyes, fur, text) keeps razor-sharp flow while flat noisy
//    backgrounds sweep smoothly with zero grain vortices.
// 3. Protect transparent pixels, bright highlights, and sharp local specular glints.
// 4. Trace variable-density Jobard-Lefer parallel ribbons calibrated to PenPhysics
//    effective stroke width (d = w_eff / coverage), with live InkSim optical-density
//    residual seam filling and a strict paper-soaking guard.
// 5. Apply curvature/salience-adaptive RDP simplification, spatial nearest-neighbor +
//    2-opt travel optimization, and invisible dark-ink turnaround chaining.

import { RequestTypes, updateStatusFn } from './types';
import { LinearSourceField, createLinearSourceField } from './rasterField';
import { PenPhysics, linearToSrgb, resolvePenPhysics, srgbToLinear } from './penModel';
import { gaussianBlurInPlace } from './commandRasterizer';
import { ScoreBounds, evaluateMultiLayerPrintScore, evaluatePrintScore } from './printScore';
import { commandByteSize } from './zigzagCore';
import { RenderOutput } from './strokes';
import { cubicArcLength, fitStrokeToSegments } from './curveFit';
import { mergeJoinableStrokes, optimizeOrientedOrder, OrientedItem } from './travelOptimizer';
import { COPPERPLATE_COLOR_STEPS, generateMultiPenCopperplateFlow } from './copperplateColor';

export const COPPERPLATE_STEPS = [
    'Analyzing structure',
    'Tracing flow ribbons',
    'Filling tonal seams',
    'Optimizing path',
    'Scoring perceptual quality',
];

export interface CopperplateFlowParams {
    widthMm: number;
    heightMm: number;
    homeX: number;
    homeY: number;
    bounds: ScoreBounds;
    brightness: number;
    contrast: number;
    blackPoint: number; // 0..1
    whitePoint: number; // 0..1
    gamma: number;
    detailBoost: number; // 0..0.6
    /** Scales overall line packing density (0.6 = faster/lighter, 1.2 = full photographic density). */
    densityScale: number;
    /** Scales structure-tensor smoothing (0.5 = crisp micro-flow, 2.0 = broad sweeping flow). */
    flowSmoothness: number;
    /** Fallback engraving sweep angle [deg] for flat/low-coherence regions (default -30). */
    backgroundAngleDeg: number;
    /** Protect small bright specular peaks (eye catchlights, glints) from ink. */
    protectHighlights: boolean;
    /** Draw a crisp 1-pass archival plate border around the active image bounds. */
    plateBorder: boolean;
    /** Optional max byte budget for ESP32 storage safety. */
    maxBytes?: number;
}

export interface GeneratedCopperplateFlow {
    commands: string[];
    distance: number;
    drawDistance: number;
    penLiftCount: number;
    commandBytes: number;
    strokeCount: number;
    exceedsByteLimit: boolean;
}

export type Pt = { x: number; y: number };

// ---------------------------------------------------------------------------
// Fast Typed-Array Spatial Hash Grid (Zero GC Allocations in Inner RK2 Loop)
// ---------------------------------------------------------------------------

export class FastSpatialGrid {
    private readonly cellMm: number;
    private readonly invCell: number;
    private readonly nx: number;
    private readonly ny: number;
    private readonly head: Int32Array;
    private next: Int32Array;
    private px: Float32Array;
    private py: Float32Array;
    private sid: Int32Array;
    private count = 0;
    private capacity: number;

    constructor(widthMm: number, heightMm: number, cellMm = 4.0, initialCapacity = 65536) {
        this.cellMm = cellMm;
        this.invCell = 1 / cellMm;
        this.nx = Math.ceil(widthMm / cellMm) + 1;
        this.ny = Math.ceil(heightMm / cellMm) + 1;
        this.head = new Int32Array(this.nx * this.ny);
        this.head.fill(-1);
        this.capacity = initialCapacity;
        this.next = new Int32Array(initialCapacity);
        this.px = new Float32Array(initialCapacity);
        this.py = new Float32Array(initialCapacity);
        this.sid = new Int32Array(initialCapacity);
    }

    private grow() {
        const newCap = this.capacity * 2;
        const growI32 = (src: Int32Array) => {
            const dst = new Int32Array(newCap);
            dst.set(src);
            return dst;
        };
        const growF32 = (src: Float32Array) => {
            const dst = new Float32Array(newCap);
            dst.set(src);
            return dst;
        };
        this.next = growI32(this.next);
        this.px = growF32(this.px);
        this.py = growF32(this.py);
        this.sid = growI32(this.sid);
        this.capacity = newCap;
    }

    addStroke(xs: Float32Array, ys: Float32Array, len: number, strokeId: number) {
        const invC = this.invCell;
        const nx = this.nx;
        const ny = this.ny;
        for (let i = 0; i < len; i++) {
            const x = xs[i];
            const y = ys[i];
            const cx = Math.floor(x * invC);
            const cy = Math.floor(y * invC);
            if (cx < 0 || cx >= nx || cy < 0 || cy >= ny) continue;
            if (this.count >= this.capacity) this.grow();
            const idx = this.count++;
            const cell = cy * nx + cx;
            this.px[idx] = x;
            this.py[idx] = y;
            this.sid[idx] = strokeId;
            this.next[idx] = this.head[cell];
            this.head[cell] = idx;
        }
    }

    tooClose(
        x: number,
        y: number,
        minDist: number,
        selfId: number,
        selfX: Float32Array | null,
        selfY: Float32Array | null,
        selfLen: number,
        selfSkip: number,
    ): boolean {
        const rCells = Math.ceil(minDist * this.invCell);
        const cx = Math.floor(x * this.invCell);
        const cy = Math.floor(y * this.invCell);
        const md2 = minDist * minDist;
        const y0 = Math.max(0, cy - rCells);
        const y1 = Math.min(this.ny - 1, cy + rCells);
        const x0 = Math.max(0, cx - rCells);
        const x1 = Math.min(this.nx - 1, cx + rCells);
        const head = this.head;
        const next = this.next;
        const px = this.px;
        const py = this.py;
        const sid = this.sid;
        const nx = this.nx;

        for (let gy = y0; gy <= y1; gy++) {
            const row = gy * nx;
            for (let gx = x0; gx <= x1; gx++) {
                let idx = head[row + gx];
                while (idx !== -1) {
                    if (sid[idx] !== selfId) {
                        const dx = px[idx] - x;
                        const dy = py[idx] - y;
                        if (dx * dx + dy * dy < md2) return true;
                    }
                    idx = next[idx];
                }
            }
        }

        if (selfX !== null && selfY !== null && selfLen > selfSkip) {
            const limit = selfLen - selfSkip;
            for (let i = 0; i < limit; i++) {
                const dx = selfX[i] - x;
                const dy = selfY[i] - y;
                if (dx * dx + dy * dy < md2) return true;
            }
        }
        return false;
    }
}

// ---------------------------------------------------------------------------
// Live Physical InkSim Canvas (exact mirror of penModel.ts & commandRasterizer.ts)
// ---------------------------------------------------------------------------

class LiveInkCanvas {
    readonly gw: number;
    readonly gh: number;
    readonly pxPerMm: number;
    readonly physics: PenPhysics;
    readonly physicalPasses: Float32Array;
    readonly opticalDose: Float32Array;

    private readonly alpha: number;
    private readonly log1ma: number;
    private readonly invLog1ma: number;
    private readonly corePx: number;
    private readonly invFeatherPx: number;
    private readonly totalRPx: number;
    private readonly scratchCov: Float32Array;
    private dirtyIdx: Int32Array;

    constructor(gw: number, gh: number, pxPerMm: number, physics: PenPhysics) {
        this.gw = gw;
        this.gh = gh;
        this.pxPerMm = pxPerMm;
        this.physics = physics;
        this.physicalPasses = new Float32Array(gw * gh);
        this.opticalDose = new Float32Array(gw * gh);

        this.alpha = physics.singlePassOpacity;
        this.log1ma = Math.log(Math.max(1e-6, 1 - this.alpha));
        this.invLog1ma = 1 / this.log1ma;

        const trueHalfPx = (physics.coreWidthMm * 0.5 + physics.bleedMm) * pxPerMm;
        const featherPx = Math.max(1.2, (physics.edgeSoftnessMm + physics.bleedMm * 0.45) * pxPerMm);
        this.corePx = Math.max(0, trueHalfPx - 0.5 * featherPx);
        this.invFeatherPx = 1 / Math.max(1e-4, featherPx);
        this.totalRPx = this.corePx + featherPx;
        this.scratchCov = new Float32Array(gw * gh);
        this.dirtyIdx = new Int32Array(4096);
    }

    computeReflectance(): Float32Array {
        const n = this.gw * this.gh;
        const out = new Float32Array(n);
        const dose = this.opticalDose;
        const log1ma = this.log1ma;
        const inkR = this.physics.inkReflectance;
        const span = 1 - inkR;
        for (let i = 0; i < n; i++) {
            const d = dose[i];
            out[i] = d <= 0 ? 1 : inkR + span * Math.exp(log1ma * d);
        }
        return out;
    }

    addStroke(xs: Float32Array, ys: Float32Array, len: number) {
        if (len < 2) return;
        const ppm = this.pxPerMm;
        const r = this.totalRPx;
        const rSq = r * r;
        const corePx = this.corePx;
        const coreSq = corePx * corePx;
        const invF = this.invFeatherPx;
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

            const sx0 = Math.max(0, Math.floor((ax < bx ? ax : bx) - r));
            const sx1 = Math.min(gw - 1, Math.ceil((ax > bx ? ax : bx) + r));
            const sy0 = Math.max(0, Math.floor((ay < by ? ay : by) - r));
            const sy1 = Math.min(gh - 1, Math.ceil((ay > by ? ay : by) + r));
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
                    if (distSq >= rSq) continue;
                    let cov: number;
                    if (distSq <= coreSq) {
                        cov = 1;
                    } else {
                        const u = (Math.sqrt(distSq) - corePx) * invF;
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

        const alpha = this.alpha;
        const invLog = this.invLog1ma;
        const passes = this.physicalPasses;
        const dose = this.opticalDose;

        for (let d = 0; d < dirtyCount; d++) {
            const gi = dirty[d];
            const c = localCov[gi];
            localCov[gi] = 0;
            passes[gi] += c;
            dose[gi] += c >= 1 ? 1 : Math.log(Math.max(1e-6, 1 - alpha * c)) * invLog;
        }
    }
}

// ---------------------------------------------------------------------------
// Image Processing Helpers (Sobel, Percentile, Multi-Scale Structure Tensor)
// ---------------------------------------------------------------------------

export function sobelGradients(src: Float32Array, w: number, h: number): { gx: Float32Array; gy: Float32Array } {
    const gx = new Float32Array(w * h);
    const gy = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        const ym = Math.max(0, y - 1) * w;
        const yc = y * w;
        const yp = Math.min(h - 1, y + 1) * w;
        for (let x = 0; x < w; x++) {
            const xm = Math.max(0, x - 1);
            const xp = Math.min(w - 1, x + 1);
            const tl = src[ym + xm];
            const tc = src[ym + x];
            const tr = src[ym + xp];
            const ml = src[yc + xm];
            const mr = src[yc + xp];
            const bl = src[yp + xm];
            const bc = src[yp + x];
            const br = src[yp + xp];
            gx[yc + x] = (tr + 2 * mr + br) - (tl + 2 * ml + bl);
            gy[yc + x] = (bl + 2 * bc + br) - (tl + 2 * tc + tr);
        }
    }
    return { gx, gy };
}

export function approxPercentile(data: Float32Array, q: number): number {
    // Subsample up to ~16,000 points for O(1) percentile computation.
    const n = data.length;
    if (n === 0) return 0;
    const step = Math.max(1, Math.floor(n / 16000));
    const sample: number[] = [];
    for (let i = 0; i < n; i += step) sample.push(data[i]);
    sample.sort((a, b) => a - b);
    const idx = Math.max(0, Math.min(sample.length - 1, Math.floor(q * (sample.length - 1))));
    return sample[idx];
}

export function dilateMask3x3(mask: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        const y0 = Math.max(0, y - 1);
        const y1 = Math.min(h - 1, y + 1);
        for (let x = 0; x < w; x++) {
            const x0 = Math.max(0, x - 1);
            const x1 = Math.min(w - 1, x + 1);
            let on = 0;
            for (let yy = y0; yy <= y1 && !on; yy++) {
                const row = yy * w;
                for (let xx = x0; xx <= x1; xx++) {
                    if (mask[row + xx]) {
                        on = 1;
                        break;
                    }
                }
            }
            out[y * w + x] = on;
        }
    }
    return out;
}

export interface CopperplateStructure {
    gw: number;
    gh: number;
    pxPerMm: number;
    rawLuma: Float32Array;
    blurFine: Float32Array;
    blurMed: Float32Array;
    tx: Float32Array;
    ty: Float32Array;
    ridge: Float32Array;
    salience: Float32Array;
    opaqueMask: Uint8Array;
}

export interface CopperplateGenerateOptions {
    /** Reusable structure-tensor analysis from computeCopperplateStructure (same flowSmoothness & backgroundAngleDeg). */
    precomputedStructure?: CopperplateStructure;
    /** Skip TSP travel optimization and cubic Bezier fitting during optimizer search. */
    fastDraft?: boolean;
    /** Optional cap on the internal working grid dimension (defaults to 1400). */
    maxGridPx?: number;
}

interface AnalyzedFields {
    gw: number;
    gh: number;
    pxPerMm: number;
    targetRefl: Float32Array;
    targetCov: Float32Array;
    tx: Float32Array;
    ty: Float32Array;
    ridge: Float32Array;
    salience: Float32Array;
    brightHighlight: Uint8Array;
    opaqueMask: Uint8Array;
}

/**
 * Scales spatial blur kernels and stroke-length thresholds relative to a 750 mm diagonal
 * poster baseline so small prints (e.g. 8" x 10") preserve fine contours without smearing.
 */
export function drawingSizeScale(widthMm: number, heightMm: number, bounds: ScoreBounds): number {
    const bw = bounds.right - bounds.left;
    const bh = bounds.bottom - bounds.top;
    const diagMm = bw > 1 && bh > 1 ? Math.hypot(bw, bh) : Math.hypot(widthMm, heightMm);
    return Math.max(0.38, Math.min(1.35, diagMm / 750));
}

export function computeCopperplateStructure(
    source: LinearSourceField,
    widthMm: number,
    heightMm: number,
    bounds: ScoreBounds,
    flowSmoothness: number,
    backgroundAngleDeg: number,
    maxGridPx = 1400,
): CopperplateStructure {
    const sizeScale = drawingSizeScale(widthMm, heightMm, bounds);
    const maxDim = Math.max(widthMm, heightMm, 1);
    const maxPpm = sizeScale < 0.7 ? 3.0 : 2.0;
    const pxPerMm = Math.max(1.0, Math.min(maxPpm, maxGridPx / maxDim));
    const gw = Math.max(8, Math.round(widthMm * pxPerMm));
    const gh = Math.max(8, Math.round(heightMm * pxPerMm));
    const n = gw * gh;

    const rawRefl = new Float32Array(n);
    const rawLuma = new Float32Array(n);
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
            if (alpha < 128) {
                rawRefl[row + ix] = 1;
                rawLuma[row + ix] = 1;
                opaqueMask[row + ix] = 0;
            } else {
                const r = source.sampleSourceReflectance(x0, y0, x1, y1);
                rawRefl[row + ix] = r;
                rawLuma[row + ix] = linearToSrgb(r);
                opaqueMask[row + ix] = 1;
            }
        }
    }

    // Multi-scale perceptual detail (unsharp mask in sRGB lightness)
    const blurFine = rawLuma.slice();
    gaussianBlurInPlace(blurFine, gw, gh, Math.max(0.65, 1.6 * sizeScale) * pxPerMm);
    const blurMed = rawLuma.slice();
    gaussianBlurInPlace(blurMed, gw, gh, Math.max(2.0, 5.5 * sizeScale) * pxPerMm);

    // 1. Generalized multi-scale Structure Tensor (Edge Tangent Flow)
    const smoothScale = Math.max(0.5, Math.min(2.0, flowSmoothness));

    // Fine gradient for sharp subject detail
    const lumaFine = rawLuma.slice();
    gaussianBlurInPlace(lumaFine, gw, gh, Math.max(0.55, 1.1 * sizeScale) * pxPerMm);
    const gFine = sobelGradients(lumaFine, gw, gh);

    // Denoised gradient for smooth/grainy backgrounds
    const lumaBg = rawLuma.slice();
    gaussianBlurInPlace(lumaBg, gw, gh, Math.max(1.6, 3.8 * sizeScale) * smoothScale * pxPerMm);
    const gBg = sobelGradients(lumaBg, gw, gh);

    // Measure local structure strength on denoised gradient so flat/grainy backgrounds
    // automatically use denoised flow without needing any manual subject mask!
    const bgEnergy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        bgEnergy[i] = Math.hypot(gBg.gx[i], gBg.gy[i]);
    }
    gaussianBlurInPlace(bgEnergy, gw, gh, Math.max(3.0, 8.0 * sizeScale) * pxPerMm);
    const p85Bg = Math.max(1e-5, approxPercentile(bgEnergy, 0.85));

    const jxx = new Float32Array(n);
    const jxy = new Float32Array(n);
    const jyy = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        const wSubj = Math.max(0, Math.min(1, Math.max(0, bgEnergy[i]) / (p85Bg * 0.55)));
        const gx = wSubj * gFine.gx[i] + (1 - wSubj) * gBg.gx[i];
        const gy = wSubj * gFine.gy[i] + (1 - wSubj) * gBg.gy[i];
        jxx[i] = gx * gx;
        jxy[i] = gx * gy;
        jyy[i] = gy * gy;
    }

    // Ultra-fine tensor (eyes, whiskers, sharp edges, fine curves)
    const uxx = jxx.slice();
    const uxy = jxy.slice();
    const uyy = jyy.slice();
    const sigUltra = Math.max(0.85, 2.0 * sizeScale) * smoothScale * pxPerMm;
    gaussianBlurInPlace(uxx, gw, gh, sigUltra);
    gaussianBlurInPlace(uxy, gw, gh, sigUltra);
    gaussianBlurInPlace(uyy, gw, gh, sigUltra);

    // Medium tensor (hair wisps, cheekbones, folds)
    const mxx = jxx.slice();
    const mxy = jxy.slice();
    const myy = jyy.slice();
    const sigMed = Math.max(2.0, 5.2 * sizeScale) * smoothScale * pxPerMm;
    gaussianBlurInPlace(mxx, gw, gh, sigMed);
    gaussianBlurInPlace(mxy, gw, gh, sigMed);
    gaussianBlurInPlace(myy, gw, gh, sigMed);

    // Broad tensor (calm sweeping flow across smooth surfaces & backgrounds)
    const bxx = jxx.slice();
    const bxy = jxy.slice();
    const byy = jyy.slice();
    const sigBroad = Math.max(7.5, 22.0 * sizeScale) * smoothScale * pxPerMm;
    gaussianBlurInPlace(bxx, gw, gh, sigBroad);
    gaussianBlurInPlace(bxy, gw, gh, sigBroad);
    gaussianBlurInPlace(byy, gw, gh, sigBroad);

    // Automatic detail salience from fine-tensor minor eigenvalue (cornerness / curvature)
    // + local contrast: peaks naturally on eyes, nostrils, mouth corners, text, and fine textures!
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
        // Dampen cornerness in dark grainy/tweed textures so film/fabric grain stays silky
        const lumaWeight = Math.min(1, Math.max(0.2, rawLuma[i] * 1.8));
        salience[i] = Math.max(0, Math.min(1, (Math.max(0, lambda2[i]) / p92Lambda2) * lumaWeight));
    }

    // Blend double-angle tensor components with graceful fallback sweep in low-coherence areas
    const priorAngle = (backgroundAngleDeg * Math.PI) / 180;
    const cos2Prior = -Math.cos(2 * priorAngle);
    const sin2Prior = -Math.sin(2 * priorAngle);

    const uRaw = new Float32Array(n);
    const vRaw = new Float32Array(n);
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

        const priorW = baseTrace * (0.04 + 0.42 * (1 - energy) * (1 - sal));

        uRaw[i] = wUltra * (uxx[i] - uyy[i]) + wMed * md + wBroad * (bxx[i] - byy[i]) + cos2Prior * priorW;
        vRaw[i] = wUltra * (2 * uxy[i]) + wMed * m2xy + wBroad * (2 * bxy[i]) + sin2Prior * priorW;
    }

    // Smooth double-angle field (tighter in high-salience detail zones, silkier elsewhere)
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

    // Dark crease / structural ridge detector (DoG)
    const blurNarrow = rawLuma.slice();
    gaussianBlurInPlace(blurNarrow, gw, gh, Math.max(0.45, 0.8 * sizeScale) * pxPerMm);
    const blurRidge = rawLuma.slice();
    gaussianBlurInPlace(blurRidge, gw, gh, Math.max(1.1, 2.6 * sizeScale) * pxPerMm);
    const ridge = new Float32Array(n);
    for (let i = 0; i < n; i++) {
        ridge[i] = Math.max(0, Math.min(1, (blurRidge[i] - blurNarrow[i]) * 5.0));
    }

    return { gw, gh, pxPerMm, rawLuma, blurFine, blurMed, tx, ty, ridge, salience, opaqueMask };
}

function analyzeImageFields(
    source: LinearSourceField,
    physics: PenPhysics,
    params: CopperplateFlowParams,
    options?: CopperplateGenerateOptions,
): AnalyzedFields {
    const structure = options?.precomputedStructure ?? computeCopperplateStructure(
        source,
        params.widthMm,
        params.heightMm,
        params.bounds,
        params.flowSmoothness,
        params.backgroundAngleDeg,
        options?.maxGridPx ?? 1400,
    );
    const { gw, gh, pxPerMm, rawLuma, blurFine, blurMed, tx, ty, ridge, salience, opaqueMask } = structure;
    const n = gw * gh;

    // Tone mapping: apply brightness, contrast, blackPoint/whitePoint, local detail boost, gamma
    const bp = Math.max(0, Math.min(0.95, params.blackPoint));
    const wp = Math.max(bp + 0.05, Math.min(1.0, params.whitePoint));
    const invSpan = 1 / (wp - bp);
    const brightOff = params.brightness / 255;
    const cVal = Math.max(-99, Math.min(100, params.contrast));
    const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
    const invGamma = 1 / Math.max(0.2, Math.min(4.0, params.gamma));
    const detailAmt = Math.max(0, Math.min(0.6, params.detailBoost));

    const targetRefl = new Float32Array(n);
    const targetCov = new Float32Array(n);
    const rawCatchlight = new Uint8Array(n);
    const boostedLuma = new Float32Array(n);

    const rStroke = physics.inkReflectance + (1 - physics.inkReflectance) * (1 - physics.singlePassOpacity);
    const invStrokeSpan = 1 / Math.max(1e-4, 1 - rStroke);

    for (let i = 0; i < n; i++) {
        if (!opaqueMask[i]) {
            targetRefl[i] = 1;
            targetCov[i] = 0;
            boostedLuma[i] = 1;
            continue;
        }
        let l = rawLuma[i];
        // Brightness & contrast
        if (brightOff !== 0 || cVal !== 0) {
            l = Math.max(0, Math.min(1, (l + brightOff - 0.5) * cFactor + 0.5));
        }
        // Black/white level stretch
        l = Math.max(0, Math.min(1, (l - bp) * invSpan));
        // Multi-scale local detail boost (stronger in high-salience detail zones)
        const det = (rawLuma[i] - blurFine[i]) * 0.72 + (blurFine[i] - blurMed[i]) * 0.28;
        l = Math.max(0, Math.min(1, l + det * (detailAmt * (0.85 + 0.75 * salience[i]))));
        // Gamma
        if (invGamma !== 1) {
            l = Math.pow(l, invGamma);
        }
        boostedLuma[i] = l;

        const rT = srgbToLinear(l);
        targetRefl[i] = rT;
        targetCov[i] = Math.max(0, Math.min(1, (1 - rT) * invStrokeSpan));

        // Generalized sharp bright-peak specular catchlight detector (no hardcoded eye coordinates!):
        // triggers on small luminous glints embedded inside darker/midtone detail zones (eye catchlights, glints)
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
        if (!opaqueMask[i] || catchlight[i] || boostedLuma[i] > 0.965) {
            brightHighlight[i] = 1;
            if (catchlight[i]) targetCov[i] = 0;
        }
    }

    return {
        gw,
        gh,
        pxPerMm,
        targetRefl,
        targetCov,
        tx,
        ty,
        ridge,
        salience,
        brightHighlight,
        opaqueMask,
    };
}

// ---------------------------------------------------------------------------
// Streamline RK2 Integrator & Jobard-Lefer Perpendicular Seeding
// ---------------------------------------------------------------------------

export function sampleVec(
    tx: Float32Array,
    ty: Float32Array,
    xMm: number,
    yMm: number,
    ppm: number,
    gw: number,
    gh: number,
): [number, number] {
    const fx = xMm * ppm - 0.5;
    const fy = yMm * ppm - 0.5;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const ix0 = Math.max(0, Math.min(gw - 1, ix));
    const iy0 = Math.max(0, Math.min(gh - 1, iy));
    const ix1 = Math.max(0, Math.min(gw - 1, ix + 1));
    const iy1 = Math.max(0, Math.min(gh - 1, iy + 1));
    const wx = Math.max(0, Math.min(1, fx - ix));
    const wy = Math.max(0, Math.min(1, fy - iy));

    const i00 = iy0 * gw + ix0;
    const i10 = iy0 * gw + ix1;
    const i01 = iy1 * gw + ix0;
    const i11 = iy1 * gw + ix1;

    const vx00 = tx[i00];
    const vy00 = ty[i00];
    let vx10 = tx[i10];
    let vy10 = ty[i10];
    if (vx10 * vx00 + vy10 * vy00 < 0) { vx10 = -vx10; vy10 = -vy10; }
    let vx01 = tx[i01];
    let vy01 = ty[i01];
    if (vx01 * vx00 + vy01 * vy00 < 0) { vx01 = -vx01; vy01 = -vy01; }
    let vx11 = tx[i11];
    let vy11 = ty[i11];
    if (vx11 * vx00 + vy11 * vy00 < 0) { vx11 = -vx11; vy11 = -vy11; }

    const vx = (1 - wy) * ((1 - wx) * vx00 + wx * vx10) + wy * ((1 - wx) * vx01 + wx * vx11);
    const vy = (1 - wy) * ((1 - wx) * vy00 + wx * vy10) + wy * ((1 - wx) * vy01 + wx * vy11);
    const mag = Math.hypot(vx, vy);
    return mag < 1e-6 ? [1, 0] : [vx / mag, vy / mag];
}

export function traceStreamline(
    seedX: number,
    seedY: number,
    tx: Float32Array,
    ty: Float32Array,
    spacingMap: Float32Array,
    allowMap: Uint8Array,
    passesMap: Float32Array,
    grid: FastSpatialGrid,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    ppm: number,
    gw: number,
    gh: number,
    stepMm: number,
    maxSteps: number,
    stopRatio: number,
    maxPassesAllowed: number,
    strokeId: number,
    fwdX: Float32Array,
    fwdY: Float32Array,
    bwdX: Float32Array,
    bwdY: Float32Array,
    outX: Float32Array,
    outY: Float32Array,
): number {
    const minCos = Math.cos((52 * Math.PI) / 180);

    const traceDir = (
        sign: number,
        dstX: Float32Array,
        dstY: Float32Array,
        otherX: Float32Array | null,
        otherY: Float32Array | null,
        otherLen: number,
    ): number => {
        let count = 0;
        let x = seedX;
        let y = seedY;
        const [vx0, vy0] = sampleVec(tx, ty, x, y, ppm, gw, gh);
        let px = sign * vx0;
        let py = sign * vy0;

        for (let step = 0; step < maxSteps; step++) {
            let [v1x, v1y] = sampleVec(tx, ty, x, y, ppm, gw, gh);
            if (v1x * px + v1y * py < 0) { v1x = -v1x; v1y = -v1y; }
            const mx = x + 0.5 * stepMm * v1x;
            const my = y + 0.5 * stepMm * v1y;
            if (mx < minX || mx > maxX || my < minY || my > maxY) break;

            let [v2x, v2y] = sampleVec(tx, ty, mx, my, ppm, gw, gh);
            if (v2x * v1x + v2y * v1y < 0) { v2x = -v2x; v2y = -v2y; }
            if (v2x * px + v2y * py < minCos) break;

            const nx = x + stepMm * v2x;
            const ny = y + stepMm * v2y;
            if (nx < minX || nx > maxX || ny < minY || ny > maxY) break;

            const gx = Math.max(0, Math.min(gw - 1, Math.floor(nx * ppm)));
            const gy = Math.max(0, Math.min(gh - 1, Math.floor(ny * ppm)));
            const gi = gy * gw + gx;
            if (!allowMap[gi]) break;
            if (passesMap[gi] > maxPassesAllowed) break;

            const dReq = spacingMap[gi];
            const minD = dReq * stopRatio;
            const skip = Math.max(4, Math.ceil(minD / stepMm) + 2);
            if (grid.tooClose(nx, ny, minD, strokeId, dstX, dstY, count, skip)) break;

            if (otherX !== null && otherY !== null && otherLen > skip) {
                const md2 = minD * minD;
                let hit = false;
                for (let j = skip; j < otherLen; j++) {
                    const dx = otherX[j] - nx;
                    const dy = otherY[j] - ny;
                    if (dx * dx + dy * dy < md2) {
                        hit = true;
                        break;
                    }
                }
                if (hit) break;
            }

            dstX[count] = nx;
            dstY[count] = ny;
            count++;
            x = nx;
            y = ny;
            px = v2x;
            py = v2y;
        }
        return count;
    };

    const fwdLen = traceDir(1, fwdX, fwdY, null, null, 0);
    const bwdLen = traceDir(-1, bwdX, bwdY, fwdX, fwdY, fwdLen);

    let k = 0;
    for (let i = bwdLen - 1; i >= 0; i--) {
        outX[k] = bwdX[i];
        outY[k] = bwdY[i];
        k++;
    }
    outX[k] = seedX;
    outY[k] = seedY;
    k++;
    for (let i = 0; i < fwdLen; i++) {
        outX[k] = fwdX[i];
        outY[k] = fwdY[i];
        k++;
    }
    return k;
}

// ---------------------------------------------------------------------------
// Simplification, Travel Optimization (Spatial NN + 2-opt), & Mural Command Emission
// ---------------------------------------------------------------------------

export function orderStrokesOptimized(
    strokes: Pt[][],
    homeX: number,
    homeY: number,
    canJoin?: (a: Pt, b: Pt) => boolean,
    maxJoinDist = 0,
): Pt[][] {
    const valid = strokes.filter((s) => s.length >= 2);
    if (valid.length <= 1) return valid;

    // 1. Multi-fragment shortest-edge pre-chaining merges pen-down joinable strokes into
    //    maximal contiguous chains before global TSP ordering runs on the chains.
    const chains: Pt[][][] = canJoin && maxJoinDist > 0
        ? mergeJoinableStrokes(valid, canJoin, maxJoinDist)
        : valid.map((s) => [s]);

    const items: OrientedItem[] = new Array(chains.length);
    for (let i = 0; i < chains.length; i++) {
        const ch = chains[i];
        const first = ch[0][0];
        const lastStroke = ch[ch.length - 1];
        const last = lastStroke[lastStroke.length - 1];
        items[i] = { sx: first.x, sy: first.y, ex: last.x, ey: last.y };
    }

    // 2. Global spatial 2-opt + Or-opt (L=1..3) + orientation flips minimizing total
    //    pen-up travel (including start-from-home and return-to-home) and pen lifts.
    const { order, flipped } = optimizeOrientedOrder(items, homeX, homeY, {
        returnToHome: true,
        canJoin,
        maxJoinDist,
        liftPenaltyMm: 28,
        candidateK: 24,
        maxRounds: 18,
    });

    const ordered: Pt[][] = [];
    for (let k = 0; k < order.length; k++) {
        const ch = chains[order[k]];
        if (flipped[k]) {
            for (let s = ch.length - 1; s >= 0; s--) {
                ordered.push([...ch[s]].reverse());
            }
        } else {
            for (let s = 0; s < ch.length; s++) {
                ordered.push(ch[s]);
            }
        }
    }
    return ordered;
}

export function fmtCoord(v: number): string {
    const r = Math.round(v * 10) / 10;
    return Object.is(r, -0) ? '0' : String(r);
}

/** Fast iterative Douglas-Peucker polyline simplification for draft optimizer evaluation. */
export function simplifyPolylineRdp(pts: Pt[], epsMm: number): Pt[] {
    const n = pts.length;
    if (n <= 2) return pts;
    const epsSq = epsMm * epsMm;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack: number[] = [0, n - 1];
    while (stack.length > 0) {
        const end = stack.pop()!;
        const start = stack.pop()!;
        const ax = pts[start].x;
        const ay = pts[start].y;
        const dx = pts[end].x - ax;
        const dy = pts[end].y - ay;
        const lenSq = dx * dx + dy * dy;
        let maxD = -1;
        let maxIdx = -1;
        for (let i = start + 1; i < end; i++) {
            const px = pts[i].x - ax;
            const py = pts[i].y - ay;
            let dSq: number;
            if (lenSq < 1e-12) {
                dSq = px * px + py * py;
            } else {
                const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
                const ex = px - t * dx;
                const ey = py - t * dy;
                dSq = ex * ex + ey * ey;
            }
            if (dSq > maxD) {
                maxD = dSq;
                maxIdx = i;
            }
        }
        if (maxD > epsSq && maxIdx >= 0) {
            keep[maxIdx] = 1;
            stack.push(start, maxIdx, maxIdx, end);
        }
    }
    const out: Pt[] = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
    return out;
}

// ---------------------------------------------------------------------------
// Core Generator
// ---------------------------------------------------------------------------

export function generateCopperplateFlow(
    source: LinearSourceField,
    physics: PenPhysics,
    params: CopperplateFlowParams,
    updateStatus: updateStatusFn = () => {},
    options?: CopperplateGenerateOptions,
): GeneratedCopperplateFlow {
    updateStatus(COPPERPLATE_STEPS[0], 0);
    const fields = analyzeImageFields(source, physics, params, options);
    const {
        gw, gh, pxPerMm: ppm,
        targetRefl, targetCov, tx, ty, ridge, salience, brightHighlight, opaqueMask,
    } = fields;
    const n = gw * gh;

    // Spacing calibration from physical marker effective width
    const wEff = physics.effectiveWidthMm;
    const densityScale = Math.max(0.55, Math.min(1.5, params.densityScale));
    const densityCalib = 1.03 * densityScale;
    const minSpacingMult = Math.max(0.76, Math.min(1.45, 0.96 / densityScale));
    const minD = wEff * minSpacingMult;
    const maxD = Math.max(12, wEff * 10);

    const spacingMap = new Float32Array(n);
    const allowMap = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        const cov = targetCov[i];
        const cal = Math.min(1.25, cov * densityCalib);
        spacingMap[i] = Math.max(minD, Math.min(maxD, wEff / Math.max(0.01, cal)));
        allowMap[i] = cov > 0.04 && !brightHighlight[i] && opaqueMask[i] ? 1 : 0;
    }

    const canvas = new LiveInkCanvas(gw, gh, ppm, physics);
    const grid = new FastSpatialGrid(params.widthMm, params.heightMm, Math.max(2.5, wEff * 2.0));
    const allStrokes: Pt[][] = [];

    const margin = params.plateBorder ? 1.4 : 0.4;
    const minX = Math.max(margin, params.bounds.left + margin * 0.5);
    const maxX = Math.min(params.widthMm - margin, params.bounds.right - margin * 0.5);
    const minY = Math.max(margin, params.bounds.top + margin * 0.5);
    const maxY = Math.min(params.heightMm - margin, params.bounds.bottom - margin * 0.5);

    if (maxX <= minX + 1 || maxY <= minY + 1) {
        const cmds = ['d0.0', `h${fmtCoord(params.heightMm)}`, 'p0'];
        return {
            commands: cmds,
            distance: 0,
            drawDistance: 0,
            penLiftCount: 0,
            commandBytes: commandByteSize(cmds),
            strokeCount: 0,
            exceedsByteLimit: false,
        };
    }

    // Reusable RK2 trace buffers (zero allocations per streamline)
    const stepMm = Math.max(0.75, Math.min(1.2, wEff * 0.52));
    const maxSteps = Math.min(700, Math.ceil(550 / stepMm));
    const fwdX = new Float32Array(maxSteps + 2);
    const fwdY = new Float32Array(maxSteps + 2);
    const bwdX = new Float32Array(maxSteps + 2);
    const bwdY = new Float32Array(maxSteps + 2);
    const outX = new Float32Array(maxSteps * 2 + 4);
    const outY = new Float32Array(maxSteps * 2 + 4);

    // Circular / growable seed queue for Jobard-Lefer perpendicular propagation
    let qCap = 65536;
    let qX = new Float32Array(qCap);
    let qY = new Float32Array(qCap);
    let qHead = 0;
    let qTail = 0;

    const pushSeed = (sx: number, sy: number) => {
        if (sx <= minX || sx >= maxX || sy <= minY || sy >= maxY) return;
        if (qTail >= qCap) {
            // Compact if head has advanced significantly, else grow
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

    const sizeScale = drawingSizeScale(params.widthMm, params.heightMm, params.bounds);
    const maxPassesGuard = Math.min(1.65, physics.maxPasses * 0.62);
    const stopRatio = 0.73;
    const minStrokePts = Math.max(4, Math.round(Math.max(3.5, 10 * sizeScale) / stepMm));
    const minSalientPts = Math.max(3, Math.round(Math.max(1.8, 4 * sizeScale) / stepMm));
    let strokeId = 0;

    const commitStroke = (len: number, enqueue: boolean) => {
        grid.addStroke(outX, outY, len, strokeId);
        canvas.addStroke(outX, outY, len);
        const pts: Pt[] = new Array(len);
        for (let i = 0; i < len; i++) pts[i] = { x: outX[i], y: outY[i] };
        allStrokes.push(pts);
        if (enqueue) enqueuePerp(outX, outY, len, 5);
    };

    updateStatus(COPPERPLATE_STEPS[1], 0);

    // -----------------------------------------------------------------------
    // PASS 1: High-Salience Structural Anchors (Creases, Eyes, Contours)
    // -----------------------------------------------------------------------
    const ss1 = Math.max(2, Math.round(2.0 * ppm));
    const p1Cands: { idx: number; score: number }[] = [];
    for (let iy = Math.floor(ss1 / 2); iy < gh; iy += ss1) {
        const row = iy * gw;
        for (let ix = Math.floor(ss1 / 2); ix < gw; ix += ss1) {
            const gi = row + ix;
            if (!allowMap[gi]) continue;
            const cov = targetCov[gi];
            if (cov <= 0.20) continue;
            const sc = ridge[gi] * (0.30 + 1.45 * salience[gi]) * Math.min(1, (cov - 0.20) / 0.25);
            if (sc >= 0.32) p1Cands.push({ idx: gi, score: sc });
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
        if (canvas.physicalPasses[gi] > maxPassesGuard) continue;
        const dReq = spacingMap[gi];
        if (grid.tooClose(sx, sy, dReq * 0.90, -1, null, null, 0, 0)) continue;

        strokeId++;
        const len = traceStreamline(
            sx, sy, tx, ty, spacingMap, allowMap, canvas.physicalPasses, grid,
            minX, maxX, minY, maxY, ppm, gw, gh,
            stepMm, maxSteps, stopRatio, maxPassesGuard, strokeId,
            fwdX, fwdY, bwdX, bwdY, outX, outY,
        );
        const mp = salience[gi] > 0.25 ? minSalientPts : Math.max(5, minStrokePts - 2);
        if (len >= mp) commitStroke(len, true);
    }

    updateStatus(COPPERPLATE_STEPS[1], 0.25);

    // -----------------------------------------------------------------------
    // PASS 2a: Jobard-Lefer Perpendicular Queue Propagation
    // -----------------------------------------------------------------------
    const drainQueue = (minPts: number, stopR: number, sepMult: number, maxP: number) => {
        while (qHead < qTail) {
            const sx = qX[qHead];
            const sy = qY[qHead];
            qHead++;
            const gx = Math.max(0, Math.min(gw - 1, Math.floor(sx * ppm)));
            const gy = Math.max(0, Math.min(gh - 1, Math.floor(sy * ppm)));
            const gi = gy * gw + gx;
            if (!allowMap[gi] || canvas.physicalPasses[gi] > maxP) continue;
            const dReq = spacingMap[gi];
            if (grid.tooClose(sx, sy, dReq * sepMult, -1, null, null, 0, 0)) continue;

            strokeId++;
            const len = traceStreamline(
                sx, sy, tx, ty, spacingMap, allowMap, canvas.physicalPasses, grid,
                minX, maxX, minY, maxY, ppm, gw, gh,
                stepMm, maxSteps, stopR, maxP, strokeId,
                fwdX, fwdY, bwdX, bwdY, outX, outY,
            );
            const mp = salience[gi] > 0.30 ? minSalientPts : minPts;
            if (len >= mp) commitStroke(len, true);
        }
    };

    drainQueue(minStrokePts, stopRatio, 0.88, maxPassesGuard);
    updateStatus(COPPERPLATE_STEPS[1], 1);

    // -----------------------------------------------------------------------
    // PASS 2b/2c/2d: Live InkSim Residual Seam & Island Filling
    // -----------------------------------------------------------------------
    updateStatus(COPPERPLATE_STEPS[2], 0);
    const eyeSigmaPx = Math.max(0.85, Math.min(2.4, 2.2 * sizeScale)) * ppm;
    const targetBlur = targetRefl.slice();
    gaussianBlurInPlace(targetBlur, gw, gh, eyeSigmaPx);

    const rounds = [
        { seedMm: 2.4, sepM: 0.85, stopR: stopRatio, minL: minStrokePts, thresh: 0.032, maxP: maxPassesGuard, prop: true },
        { seedMm: 2.0, sepM: 0.76, stopR: stopRatio * 0.88, minL: Math.max(5, minStrokePts - 2), thresh: 0.042, maxP: maxPassesGuard, prop: true },
        { seedMm: 1.6, sepM: 0.67, stopR: stopRatio * 0.80, minL: Math.max(4, minStrokePts - 3), thresh: 0.055, maxP: Math.min(1.35, maxPassesGuard), prop: false },
    ];

    for (let rIdx = 0; rIdx < rounds.length; rIdx++) {
        const cfg = rounds[rIdx];
        const curBlur = canvas.computeReflectance();
        gaussianBlurInPlace(curBlur, gw, gh, eyeSigmaPx);

        const ss = Math.max(2, Math.round(cfg.seedMm * ppm));
        const cands: { idx: number; prio: number }[] = [];
        for (let iy = Math.floor(ss / 2); iy < gh; iy += ss) {
            const row = iy * gw;
            for (let ix = Math.floor(ss / 2); ix < gw; ix += ss) {
                const gi = row + ix;
                if (!allowMap[gi] || canvas.physicalPasses[gi] > cfg.maxP) continue;
                const res = curBlur[gi] - targetBlur[gi];
                if (res <= 0) continue;
                const prio = res * (1 + 0.9 * salience[gi]);
                if (prio >= cfg.thresh) cands.push({ idx: gi, prio });
            }
        }
        cands.sort((a, b) => b.prio - a.prio);

        for (let ci = 0; ci < cands.length; ci++) {
            const gi = cands[ci].idx;
            if (canvas.physicalPasses[gi] > cfg.maxP) continue;
            const iy = Math.floor(gi / gw);
            const ix = gi - iy * gw;
            const sx = (ix + 0.5) / ppm;
            const sy = (iy + 0.5) / ppm;
            if (sx <= minX || sx >= maxX || sy <= minY || sy >= maxY) continue;
            const dReq = spacingMap[gi];
            if (grid.tooClose(sx, sy, dReq * cfg.sepM, -1, null, null, 0, 0)) continue;

            strokeId++;
            const len = traceStreamline(
                sx, sy, tx, ty, spacingMap, allowMap, canvas.physicalPasses, grid,
                minX, maxX, minY, maxY, ppm, gw, gh,
                stepMm, maxSteps, cfg.stopR, cfg.maxP, strokeId,
                fwdX, fwdY, bwdX, bwdY, outX, outY,
            );
            const mp = salience[gi] > 0.30 ? minSalientPts : cfg.minL;
            if (len >= mp) {
                commitStroke(len, cfg.prop);
                if (cfg.prop) drainQueue(cfg.minL, cfg.stopR, cfg.sepM, cfg.maxP);
            }
        }
        updateStatus(COPPERPLATE_STEPS[2], (rIdx + 1) / rounds.length);
    }

    // -----------------------------------------------------------------------
    // Join-Aware Travel Optimization + Salience-Adaptive Cubic Bezier Fitting
    // -----------------------------------------------------------------------
    updateStatus(COPPERPLATE_STEPS[3], 0);

    // Invisible dark-ink turnaround chaining rules (shared by ordering & emission).
    const joinShortMm = Math.max(2.2, wEff * 1.8);
    const joinMidMm = Math.max(3.5, wEff * 2.6);
    const joinDarkMm = Math.max(5.5, wEff * 4.0);
    const maxJoinPasses = Math.min(2.15, physics.maxPasses * 0.80);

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
            if (targetCov[gi] < minCov) minCov = targetCov[gi];
            if (canvas.physicalPasses[gi] > maxP) maxP = canvas.physicalPasses[gi];
        }
        if (maxP > maxJoinPasses) return false;
        if (d <= joinShortMm) return minCov >= 0.28;
        if (d <= joinMidMm) return minCov >= 0.45;
        return minCov >= 0.72;
    };

    const fastDraft = options?.fastDraft === true;
    const ordered = fastDraft
        ? allStrokes.filter((s) => s.length >= 2)
        : orderStrokesOptimized(allStrokes, params.homeX, params.homeY, canJoin, joinDarkMm);

    let borderStrokeIdx = -1;
    if (params.plateBorder) {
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

    updateStatus(COPPERPLATE_STEPS[3], 0.7);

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
            for (let k = 1; k < st.length; k++) {
                moveTo(st[k].x, st[k].y);
            }
        } else if (fastDraft) {
            const simp = simplifyPolylineRdp(st, 0.18);
            for (let k = 1; k < simp.length; k++) {
                moveTo(simp[k].x, simp[k].y);
            }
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

    updateStatus(COPPERPLATE_STEPS[3], 1);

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
// Worker Entry Point
// ---------------------------------------------------------------------------

export function renderCopperplateFlow(
    request: RequestTypes.RenderCopperplateFlowRequest,
    updateStatus: updateStatusFn,
): RenderOutput {
    const source = createLinearSourceField(request.imageData, request.widthMm, request.heightMm);
    const bounds: ScoreBounds = {
        left: request.imageLeft,
        top: request.imageTop,
        right: request.imageRight,
        bottom: request.imageBottom,
    };

    if (request.penSpecs && request.penSpecs.length > 0) {
        const specs = request.penSpecs.map((s) => resolvePenPhysics(s, request.penWidthMm).spec);
        const generated = generateMultiPenCopperplateFlow(
            source,
            specs,
            {
                widthMm: request.widthMm,
                heightMm: request.heightMm,
                homeX: request.homeX,
                homeY: request.homeY,
                bounds,
                brightness: request.brightness,
                contrast: request.contrast,
                blackPoint: request.blackPoint,
                whitePoint: request.whitePoint,
                gamma: request.gamma,
                detailBoost: request.detailBoost,
                densityScale: request.densityScale,
                flowSmoothness: request.flowSmoothness,
                backgroundAngleDeg: request.backgroundAngleDeg,
                protectHighlights: request.protectHighlights,
                plateBorder: request.plateBorder,
                penSelectionMode: request.penSelectionMode ?? 'auto',
                maxPens: request.maxPens ?? 4,
                colorSaturation: request.colorSaturation ?? 1.05,
                maxBytes: request.maxBytes,
            },
            updateStatus,
        );

        updateStatus(COPPERPLATE_COLOR_STEPS[4]);
        const scoreBreakdown = evaluateMultiLayerPrintScore(
            generated.layers.map((l) => ({ commands: l.commands, physics: resolvePenPhysics(l.pen) })),
            source,
            { bounds, maxGridPx: 560 },
        );

        const primaryCommands = generated.layers[0]?.commands ?? ['d0.0', `h${fmtCoord(request.heightMm)}`, 'p0'];
        return {
            commands: primaryCommands,
            svgJson: '',
            distance: generated.distance,
            drawDistance: generated.drawDistance,
            penLiftCount: generated.penLiftCount,
            layers: generated.layers,
            toneError: scoreBreakdown.total,
            scoreBreakdown,
            commandBytes: generated.maxLayerBytes,
            exceedsByteLimit: generated.exceedsByteLimit,
        };
    }

    const physics = resolvePenPhysics(request.penSpec, request.penWidthMm);
    const generated = generateCopperplateFlow(
        source,
        physics,
        {
            widthMm: request.widthMm,
            heightMm: request.heightMm,
            homeX: request.homeX,
            homeY: request.homeY,
            bounds,
            brightness: request.brightness,
            contrast: request.contrast,
            blackPoint: request.blackPoint,
            whitePoint: request.whitePoint,
            gamma: request.gamma,
            detailBoost: request.detailBoost,
            densityScale: request.densityScale,
            flowSmoothness: request.flowSmoothness,
            backgroundAngleDeg: request.backgroundAngleDeg,
            protectHighlights: request.protectHighlights,
            plateBorder: request.plateBorder,
            maxBytes: request.maxBytes,
        },
        updateStatus,
    );

    const svgJson = '';

    updateStatus(COPPERPLATE_STEPS[4]);
    const scoreBreakdown = evaluatePrintScore(generated.commands, source, physics, {
        bounds,
        maxGridPx: 640,
    });

    return {
        commands: generated.commands,
        svgJson,
        distance: generated.distance,
        drawDistance: generated.drawDistance,
        penLiftCount: generated.penLiftCount,
        toneError: scoreBreakdown.total,
        scoreBreakdown,
        commandBytes: generated.commandBytes,
        exceedsByteLimit: generated.exceedsByteLimit,
    };
}
