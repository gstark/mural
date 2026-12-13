// Direct physical command-to-reflectance rasterizer ("InkSim").
// Renders directly from the exact emitted Mural command stream (`commands: string[]`) using
// the unified PenPhysics model:
// - Oriented bounding-strip traversal (fast even for long diagonal strokes)
// - Exact sub-pixel linear-light energy conservation via optical density conversion
//   phi(c) = ln(1 - alpha * c) / ln(1 - alpha) BEFORE half-open capsule joint subtraction
//   (eliminates Jensen's-inequality over-darkening at low px/mm while preserving exact
//   multi-pass Beer-Lambert darkening on crossing strokes and zero polka-dot collinear joints)
// - Directional elliptical width for chisel tips, radial bleed, and landing/reversal dwell pooling
// - Separate physical pass tracking + max-pooled soak map downsampling so localized hotspots show up
// - Linear-light area downsampling -> sRGB encoding as the final step

import {
    DEFAULT_BG_REFLECTANCE,
    PenPhysics,
    linearToSrgb,
    parseBgLinearRgb,
} from './penModel';
import { applyInkTransmittance } from './colorSpace';
import { flattenCubicAdaptive, parseCurveCommand } from './curveFit';

export interface ParsedCommandStrokes {
    /** Number of pen-down line segments */
    segmentCount: number;
    x0: Float32Array;
    y0: Float32Array;
    x1: Float32Array;
    y1: Float32Array;
    /** 1 if this segment starts a new pen-down polyline (draws its start cap), 0 if continuing */
    isStart: Uint8Array;
    /** Number of dwell / reversal pooling points */
    dwellCount: number;
    dwellX: Float32Array;
    dwellY: Float32Array;
    /** 0..1 pooling strength (1.0 for p1 landing, scaled by turn sharpness for acute reversals) */
    dwellWeight: Float32Array;
}

export interface ViewportMm {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface DoseGridResult {
    width: number;
    height: number;
    pxPerMm: number;
    /** Effective optical-density pass count for Beer-Lambert transmittance: T = (1 - alpha)^dose. */
    dose: Float32Array;
    /** Physical coverage-summed ink pass count (for accurate paper-soaking detection). */
    physicalPasses: Float32Array;
    maxDose: number;
    /** Fraction of inked pixels exceeding physics.maxPasses */
    soakFraction: number;
}

export interface PreviewRenderOptions {
    /** Target output width in pixels */
    outWidth: number;
    /** Target output height in pixels */
    outHeight: number;
    /** Background wall/paper CSS hex color (e.g. '#ffffff' or '#f3efe6') */
    background?: string | null;
    /** Viewing mode: 'wall' applies viewing-distance eye PSF; 'actual' shows crisp strokes; 'soak' adds soaking heatmap */
    mode?: 'wall' | 'actual' | 'soak';
    /** Viewing distance in meters (used when mode === 'wall'). Default scales with canvas diagonal. */
    viewingDistanceM?: number;
    /** Optional mm sub-region for crisp 1:1 close-up inspection */
    viewport?: ViewportMm;
}

export interface PreviewRenderResult {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    maxDose: number;
    soakFraction: number;
}

/**
 * Parses Mural command strings into compact typed segment & dwell arrays.
 */
export function parseCommandStrokes(commands: string[]): ParsedCommandStrokes {
    let segCap = Math.max(16, commands.length);
    let sx0 = new Float32Array(segCap);
    let sy0 = new Float32Array(segCap);
    let sx1 = new Float32Array(segCap);
    let sy1 = new Float32Array(segCap);
    let sStart = new Uint8Array(segCap);

    let dwellCap = Math.max(16, commands.length);
    let dxArr = new Float32Array(dwellCap);
    let dyArr = new Float32Array(dwellCap);
    let dwArr = new Float32Array(dwellCap);

    let segCount = 0;
    let dwellCount = 0;

    let penDown = false;
    let hasPos = false;
    let curX = 0;
    let curY = 0;
    let polylineStarted = false;
    let prevUx = 0;
    let prevUy = 0;
    let hasPrevDir = false;

    const ensureSegCap = (need: number) => {
        if (need <= segCap) return;
        let nextCap = segCap;
        while (nextCap < need) nextCap *= 2;
        const growF32 = (src: Float32Array) => {
            const dst = new Float32Array(nextCap);
            dst.set(src);
            return dst;
        };
        const nextStart = new Uint8Array(nextCap);
        nextStart.set(sStart);
        sx0 = growF32(sx0);
        sy0 = growF32(sy0);
        sx1 = growF32(sx1);
        sy1 = growF32(sy1);
        sStart = nextStart;
        segCap = nextCap;
    };

    const pushDwell = (x: number, y: number, weight: number) => {
        if (weight <= 0.02) return;
        if (dwellCount >= dwellCap) {
            const nextCap = dwellCap * 2;
            const growF32 = (src: Float32Array) => {
                const dst = new Float32Array(nextCap);
                dst.set(src);
                return dst;
            };
            dxArr = growF32(dxArr);
            dyArr = growF32(dyArr);
            dwArr = growF32(dwArr);
            dwellCap = nextCap;
        }
        dxArr[dwellCount] = x;
        dyArr[dwellCount] = y;
        dwArr[dwellCount] = weight;
        dwellCount++;
    };

    const pushLineTo = (x: number, y: number) => {
        if (penDown && hasPos) {
            const vx = x - curX;
            const vy = y - curY;
            const len = Math.hypot(vx, vy);
            if (len > 1e-4) {
                const ux = vx / len;
                const uy = vy / len;
                if (hasPrevDir) {
                    const cosTurn = Math.max(-1, Math.min(1, prevUx * ux + prevUy * uy));
                    if (cosTurn < 0.35) {
                        const turnWeight = Math.pow((1 - cosTurn) * 0.5, 1.4) * 0.85;
                        pushDwell(curX, curY, turnWeight);
                    }
                }
                ensureSegCap(segCount + 1);
                sx0[segCount] = curX;
                sy0[segCount] = curY;
                sx1[segCount] = x;
                sy1[segCount] = y;
                sStart[segCount] = polylineStarted ? 0 : 1;
                segCount++;
                polylineStarted = true;
                prevUx = ux;
                prevUy = uy;
                hasPrevDir = true;
            }
        }
        curX = x;
        curY = y;
        hasPos = true;
    };

    for (let i = 0; i < commands.length; i++) {
        const line = commands[i];
        if (!line) continue;
        const c = line.charCodeAt(0);
        if (c === 100 || c === 104) continue; // 'd', 'h'
        if (c === 112) { // 'p'
            const nextDown = line.charCodeAt(1) === 49; // '1'
            if (nextDown && !penDown) {
                penDown = true;
                polylineStarted = false;
                hasPrevDir = false;
                if (hasPos) {
                    pushDwell(curX, curY, 1.0);
                }
            } else if (!nextDown && penDown) {
                penDown = false;
                polylineStarted = false;
                hasPrevDir = false;
            }
            continue;
        }
        if (c === 99) { // 'c'
            const curve = parseCurveCommand(line);
            if (!curve) continue;
            if (penDown && hasPos) {
                const pts = flattenCubicAdaptive({ x: curX, y: curY }, curve.c1, curve.c2, curve.end, 0.12);
                for (let k = 0; k < pts.length; k++) {
                    pushLineTo(pts[k].x, pts[k].y);
                }
            } else {
                curX = curve.end.x;
                curY = curve.end.y;
                hasPos = true;
            }
            continue;
        }
        const space = line.indexOf(' ');
        if (space < 0) continue;
        const x = parseFloat(line.slice(0, space));
        const y = parseFloat(line.slice(space + 1));
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        pushLineTo(x, y);
    }

    return {
        segmentCount: segCount,
        x0: sx0.subarray(0, segCount),
        y0: sy0.subarray(0, segCount),
        x1: sx1.subarray(0, segCount),
        y1: sy1.subarray(0, segCount),
        isStart: sStart.subarray(0, segCount),
        dwellCount,
        dwellX: dxArr.subarray(0, dwellCount),
        dwellY: dyArr.subarray(0, dwellCount),
        dwellWeight: dwArr.subarray(0, dwellCount),
    };
}

/** Smooth C1 falloff from 1 inside coreRadius to 0 at coreRadius + featherRadius. */
function strokeProfile(dist: number, coreRadius: number, featherRadius: number): number {
    if (dist <= coreRadius) return 1;
    if (dist >= coreRadius + featherRadius) return 0;
    const t = (dist - coreRadius) / featherRadius;
    return 1 - t * t * (3 - 2 * t);
}

/**
 * Converts a fractional spatial pixel coverage c in [0, 1] into the exact equivalent Beer-Lambert
 * optical dose phi(c) = ln(1 - alpha * c) / ln(1 - alpha) so that (1 - alpha)^phi(c) === 1 - alpha * c.
 * Preserves exact linear-light energy conservation at any resolution from 0.25 px/mm to 20 px/mm.
 */
export function coverageToOpticalDose(c: number, alpha: number, invLogOneMinusAlpha: number): number {
    if (c <= 0) return 0;
    if (c >= 1) return 1;
    return Math.log(Math.max(1e-6, 1 - alpha * c)) * invLogOneMinusAlpha;
}

/**
 * Rasterizes pen-down segments and dwell points into optical-density and physical-pass grids.
 * Supports full-canvas or cropped viewport rendering.
 */
export function rasterizeDoseGrid(
    parsed: ParsedCommandStrokes,
    widthMm: number,
    heightMm: number,
    pxPerMm: number,
    physics: PenPhysics,
    viewport?: ViewportMm,
): DoseGridResult {
    const vpLeft = viewport ? viewport.left : 0;
    const vpTop = viewport ? viewport.top : 0;
    const vpW = viewport ? viewport.width : widthMm;
    const vpH = viewport ? viewport.height : heightMm;

    const gridW = Math.max(1, Math.round(vpW * pxPerMm));
    const gridH = Math.max(1, Math.round(vpH * pxPerMm));
    const dose = new Float32Array(gridW * gridH);
    const physicalPasses = new Float32Array(gridW * gridH);

    const alpha = physics.singlePassOpacity;
    const logOneMinusAlpha = Math.log(Math.max(1e-6, 1 - alpha));
    const invLogOneMinusAlpha = 1 / logOneMinusAlpha;

    // Feather width matches physical edge softness + wicking feather, with >= 1.4 px anti-aliasing
    // so pixel-center phase shifts stay below Nyquist (< 3% shift variance at 1 px/mm).
    const baseFeatherPx = Math.max(1.4, (physics.edgeSoftnessMm + physics.bleedMm * 0.45) * pxPerMm);

    let prevCorePx = 0;
    let prevFeatherPx = 1;
    let prevAmp = 1;

    const { segmentCount, x0, y0, x1, y1, isStart } = parsed;

    for (let s = 0; s < segmentCount; s++) {
        const ax = (x0[s] - vpLeft) * pxPerMm;
        const ay = (y0[s] - vpTop) * pxPerMm;
        const bx = (x1[s] - vpLeft) * pxPerMm;
        const by = (y1[s] - vpTop) * pxPerMm;

        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const len = Math.sqrt(len2);

        const angle = physics.anisotropic ? Math.atan2(dy, dx) : 0;
        const coreMm = physics.anisotropic ? physics.coreWidthAtAngle(angle) : physics.coreWidthMm;
        // Half-width at 50% contour = core/2 + bleed (matches periodicZigZagReflectance identically).
        const trueHalfPx = (coreMm * 0.5 + physics.bleedMm) * pxPerMm;

        let corePx: number;
        let featherPx: number;
        let amp: number;
        if (trueHalfPx < baseFeatherPx * 0.5) {
            // Sub-pixel branch: smoothstep(0..feather) integrates across [-feather, +feather] to
            // width `feather`, so scaling by (2 * trueHalfPx) / feather conserves linear area exactly.
            corePx = 0;
            featherPx = Math.max(1.0, baseFeatherPx);
            amp = Math.min(1, (2 * trueHalfPx) / featherPx);
        } else {
            // Resolved branch: 50% contour sits strictly at corePx + featherPx/2 === trueHalfPx.
            featherPx = baseFeatherPx;
            corePx = trueHalfPx - featherPx * 0.5;
            amp = 1;
        }

        const totalR = corePx + featherPx;
        const subtractStart = isStart[s] === 0;

        const segMinX = Math.min(ax, bx) - totalR;
        const segMaxX = Math.max(ax, bx) + totalR;
        const segMinY = Math.min(ay, by) - totalR;
        const segMaxY = Math.max(ay, by) + totalR;
        if (segMaxX < 0 || segMinX >= gridW || segMaxY < 0 || segMinY >= gridH) {
            prevCorePx = corePx;
            prevFeatherPx = featherPx;
            prevAmp = amp;
            continue;
        }

        const iyMin = Math.max(0, Math.floor(segMinY));
        const iyMax = Math.min(gridH - 1, Math.ceil(segMaxY));

        const invDy = Math.abs(dy) > 1e-6 ? 1 / dy : 0;
        const slopeX = invDy !== 0 ? dx * invDy : 0;
        const horizPad = len > 1e-6 ? (totalR * len) / Math.max(Math.abs(dy), 1e-6) : totalR;
        const useStrip = Math.abs(dy) > 2 * totalR && Math.abs(dx) > 2 * totalR;

        const boxMinX = Math.max(0, Math.floor(segMinX));
        const boxMaxX = Math.min(gridW - 1, Math.ceil(segMaxX));
        const prevTotalR = prevCorePx + prevFeatherPx;

        for (let iy = iyMin; iy <= iyMax; iy++) {
            const py = iy + 0.5;
            let rowMinX = boxMinX;
            let rowMaxX = boxMaxX;
            if (useStrip) {
                const xOnLine = ax + (py - ay) * slopeX;
                rowMinX = Math.max(boxMinX, Math.floor(xOnLine - horizPad - 1));
                rowMaxX = Math.min(boxMaxX, Math.ceil(xOnLine + horizPad + 1));
            }
            const pyRel = py - ay;
            const rowOffset = iy * gridW;

            for (let ix = rowMinX; ix <= rowMaxX; ix++) {
                const pxRel = ix + 0.5 - ax;
                const t = len2 > 0 ? Math.max(0, Math.min(1, (pxRel * dx + pyRel * dy) / len2)) : 0;
                const rx = pxRel - t * dx;
                const ry = pyRel - t * dy;
                const dist = Math.hypot(rx, ry);
                if (dist >= totalR) continue;

                const cSeg = amp * strokeProfile(dist, corePx, featherPx);
                let optSeg = coverageToOpticalDose(cSeg, alpha, invLogOneMinusAlpha);
                let passContrib = cSeg;

                if (subtractStart) {
                    const distStart = Math.hypot(pxRel, pyRel);
                    if (distStart < prevTotalR) {
                        const cPrev = prevAmp * strokeProfile(distStart, prevCorePx, prevFeatherPx);
                        const optPrev = coverageToOpticalDose(cPrev, alpha, invLogOneMinusAlpha);
                        optSeg = Math.max(0, optSeg - optPrev);
                        passContrib = Math.max(0, passContrib - cPrev);
                    }
                }
                if (optSeg > 0) {
                    dose[rowOffset + ix] += optSeg;
                }
                if (passContrib > 0) {
                    physicalPasses[rowOffset + ix] += passContrib;
                }
            }
        }

        prevCorePx = corePx;
        prevFeatherPx = featherPx;
        prevAmp = amp;
    }

    // Add physical dwell / reversal pooling dots (area-conserved in linear transmittance too).
    if (physics.dwellDose > 0 && physics.dwellPoolMm > 0) {
        const baseR = (physics.effectiveWidthMm * 0.5) * pxPerMm;
        const poolExtraPx = physics.dwellPoolMm * pxPerMm;
        const { dwellCount, dwellX, dwellY, dwellWeight } = parsed;
        for (let i = 0; i < dwellCount; i++) {
            const w = dwellWeight[i];
            const cx = (dwellX[i] - vpLeft) * pxPerMm;
            const cy = (dwellY[i] - vpTop) * pxPerMm;
            const truePoolR = baseR + poolExtraPx * w;
            const r = Math.max(0.85, truePoolR);
            if (cx + r < 0 || cx - r >= gridW || cy + r < 0 || cy - r >= gridH) continue;

            const ixMin = Math.max(0, Math.floor(cx - r));
            const ixMax = Math.min(gridW - 1, Math.ceil(cx + r));
            const iyMin = Math.max(0, Math.floor(cy - r));
            const iyMax = Math.min(gridH - 1, Math.ceil(cy + r));
            const peakDose = physics.dwellDose * w;
            const areaScale = truePoolR < 0.85 ? (truePoolR * truePoolR) / (0.85 * 0.85) : 1;
            const invR = 1 / r;

            for (let iy = iyMin; iy <= iyMax; iy++) {
                const dy = iy + 0.5 - cy;
                const rowOffset = iy * gridW;
                for (let ix = ixMin; ix <= ixMax; ix++) {
                    const dx = ix + 0.5 - cx;
                    const u = Math.hypot(dx, dy) * invR;
                    if (u >= 1) continue;
                    const falloff = 1 - u * u * (3 - 2 * u);
                    const cPool = Math.min(1, areaScale * falloff);
                    const optPool = coverageToOpticalDose(cPool, alpha, invLogOneMinusAlpha) * peakDose;
                    dose[rowOffset + ix] += optPool;
                    physicalPasses[rowOffset + ix] += peakDose * cPool;
                }
            }
        }
    }

    let maxDose = 0;
    let inked = 0;
    let soaked = 0;
    const soakLimit = physics.maxPasses;
    for (let i = 0; i < physicalPasses.length; i++) {
        const p = physicalPasses[i];
        if (p > maxDose) maxDose = p;
        if (p >= 0.2) {
            inked++;
            if (p > soakLimit) soaked++;
        }
    }

    return {
        width: gridW,
        height: gridH,
        pxPerMm,
        dose,
        physicalPasses,
        maxDose,
        soakFraction: inked > 0 ? soaked / inked : 0,
    };
}

/** One pass of a box blur of `2 * radius + 1` cells along x or y (edges clamped). */
function boxBlur(src: Float32Array, dst: Float32Array, w: number, h: number, radius: number, alongX: boolean) {
    const lines = alongX ? h : w;
    const n = alongX ? w : h;
    const stride = alongX ? 1 : w;
    const size = 2 * radius + 1;
    for (let l = 0; l < lines; l++) {
        const base = alongX ? l * w : l;
        let sum = 0;
        for (let k = -radius; k <= radius; k++) {
            sum += src[base + Math.max(0, Math.min(n - 1, k)) * stride];
        }
        for (let i = 0; i < n; i++) {
            dst[base + i * stride] = sum / size;
            sum += src[base + Math.min(n - 1, i + radius + 1) * stride]
                 - src[base + Math.max(0, i - radius) * stride];
        }
    }
}

/** Fast in-place separable Gaussian blur (exact 1D kernel for small sigma, 3-box for large). */
export function gaussianBlurInPlace(data: Float32Array, w: number, h: number, sigmaPx: number): void {
    if (sigmaPx < 0.35 || w <= 1 || h <= 1) return;
    const tmp = new Float32Array(data.length);
    if (sigmaPx <= 2.5) {
        const r = Math.max(1, Math.ceil(sigmaPx * 2.5));
        const k = new Float32Array(2 * r + 1);
        let sum = 0;
        const inv2s2 = 1 / (2 * sigmaPx * sigmaPx);
        for (let i = -r; i <= r; i++) {
            const v = Math.exp(-i * i * inv2s2);
            k[i + r] = v;
            sum += v;
        }
        for (let i = 0; i < k.length; i++) k[i] /= sum;
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                let acc = 0;
                for (let j = -r; j <= r; j++) {
                    acc += k[j + r] * data[row + Math.max(0, Math.min(w - 1, x + j))];
                }
                tmp[row + x] = acc;
            }
        }
        for (let y = 0; y < h; y++) {
            const row = y * w;
            for (let x = 0; x < w; x++) {
                let acc = 0;
                for (let j = -r; j <= r; j++) {
                    acc += k[j + r] * tmp[Math.max(0, Math.min(h - 1, y + j)) * w + x];
                }
                data[row + x] = acc;
            }
        }
        return;
    }
    const radius = Math.max(1, Math.round((Math.sqrt(1 + 4 * sigmaPx * sigmaPx) - 1) / 2));
    for (let pass = 0; pass < 3; pass++) {
        boxBlur(data, tmp, w, h, radius, true);
        boxBlur(tmp, data, w, h, radius, false);
    }
}

/** Area-averages a linear-light scalar channel from (srcW, srcH) to (dstW, dstH). */
export function areaResampleChannel(
    src: Float32Array,
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
): Float32Array {
    if (srcW === dstW && srcH === dstH) return src;
    const dst = new Float32Array(dstW * dstH);
    const scaleX = srcW / dstW;
    const scaleY = srcH / dstH;

    for (let dy = 0; dy < dstH; dy++) {
        const sy0 = dy * scaleY;
        const sy1 = (dy + 1) * scaleY;
        const iy0 = Math.floor(sy0);
        const iy1 = Math.min(srcH - 1, Math.floor(sy1 - 1e-7));

        for (let dx = 0; dx < dstW; dx++) {
            const sx0 = dx * scaleX;
            const sx1 = (dx + 1) * scaleX;
            const ix0 = Math.floor(sx0);
            const ix1 = Math.min(srcW - 1, Math.floor(sx1 - 1e-7));

            let sum = 0;
            let weightSum = 0;
            for (let iy = iy0; iy <= iy1; iy++) {
                const wy = Math.min(sy1, iy + 1) - Math.max(sy0, iy);
                const row = iy * srcW;
                for (let ix = ix0; ix <= ix1; ix++) {
                    const wx = Math.min(sx1, ix + 1) - Math.max(sx0, ix);
                    const w = wx * wy;
                    sum += src[row + ix] * w;
                    weightSum += w;
                }
            }
            dst[dy * dstW + dx] = weightSum > 0 ? sum / weightSum : 0;
        }
    }
    return dst;
}

/** Max-pools a scalar channel from (srcW, srcH) to (dstW, dstH) so localized soak hotspots remain visible. */
export function maxResampleChannel(
    src: Float32Array,
    srcW: number,
    srcH: number,
    dstW: number,
    dstH: number,
): Float32Array {
    if (srcW === dstW && srcH === dstH) return src;
    const dst = new Float32Array(dstW * dstH);
    const scaleX = srcW / dstW;
    const scaleY = srcH / dstH;

    for (let dy = 0; dy < dstH; dy++) {
        const iy0 = Math.max(0, Math.floor(dy * scaleY));
        const iy1 = Math.min(srcH - 1, Math.floor((dy + 1) * scaleY - 1e-7));
        for (let dx = 0; dx < dstW; dx++) {
            const ix0 = Math.max(0, Math.floor(dx * scaleX));
            const ix1 = Math.min(srcW - 1, Math.floor((dx + 1) * scaleX - 1e-7));
            let m = 0;
            for (let iy = iy0; iy <= iy1; iy++) {
                const row = iy * srcW;
                for (let ix = ix0; ix <= ix1; ix++) {
                    const v = src[row + ix];
                    if (v > m) m = v;
                }
            }
            dst[dy * dstW + dx] = m;
        }
    }
    return dst;
}

/** Default viewing distance [m] based on physical canvas size: max(0.5m, 1.2 * diagonal). */
export function defaultViewingDistanceM(widthMm: number, heightMm: number): number {
    const diagM = Math.hypot(widthMm, heightMm) / 1000;
    return Math.max(0.5, Math.min(4.0, Math.round(diagM * 1.2 * 10) / 10));
}

/**
 * Renders an exact physical RGBA preview directly from parsed commands.
 */
export function renderCommandPreview(
    parsed: ParsedCommandStrokes,
    widthMm: number,
    heightMm: number,
    physics: PenPhysics,
    options: PreviewRenderOptions,
): PreviewRenderResult {
    const outW = Math.max(1, Math.round(options.outWidth));
    const outH = Math.max(1, Math.round(options.outHeight));
    const mode = options.mode ?? 'wall';
    const vp = options.viewport;
    const vpW = vp ? vp.width : widthMm;
    const vpH = vp ? vp.height : heightMm;

    const outPxPerMm = Math.min(outW / Math.max(1e-3, vpW), outH / Math.max(1e-3, vpH));
    const desiredPxPerMm = Math.max(outPxPerMm, Math.min(4.5, 2.0 / Math.max(0.2, physics.coreWidthMm)));
    const maxInternalDim = 2200;
    const maxPxPerMm = maxInternalDim / Math.max(vpW, vpH, 1);
    const internalPxPerMm = Math.max(outPxPerMm, Math.min(desiredPxPerMm, maxPxPerMm));

    const doseGrid = rasterizeDoseGrid(parsed, widthMm, heightMm, internalPxPerMm, physics, vp);
    const { width: gw, height: gh, dose, physicalPasses, maxDose, soakFraction } = doseGrid;

    const trans = new Float32Array(gw * gh);
    const logOneMinusAlpha = Math.log(Math.max(1e-6, 1 - physics.singlePassOpacity));
    for (let i = 0; i < dose.length; i++) {
        const d = dose[i];
        trans[i] = d <= 0 ? 1 : Math.exp(logOneMinusAlpha * d);
    }

    if (mode === 'wall') {
        const distM = options.viewingDistanceM ?? defaultViewingDistanceM(widthMm, heightMm);
        const eyeSigmaMm = Math.max(0.15, Math.min(2.2, 0.35 * distM));
        gaussianBlurInPlace(trans, gw, gh, eyeSigmaMm * internalPxPerMm);
    }

    const sampledTrans = areaResampleChannel(trans, gw, gh, outW, outH);
    const sampledPasses = mode === 'soak' ? maxResampleChannel(physicalPasses, gw, gh, outW, outH) : null;

    const [bgR, bgG, bgB] = parseBgLinearRgb(options.background);
    const whiteNorm = options.background ? 1.0 : 1.0 / DEFAULT_BG_REFLECTANCE;
    const [inkR, inkG, inkB] = physics.inkRgb;
    const inkType = physics.inkType;
    const soakLimit = physics.maxPasses;

    const srgbLut = new Uint8Array(4097);
    for (let i = 0; i <= 4096; i++) {
        srgbLut[i] = Math.round(linearToSrgb(i / 4096) * 255);
    }
    const toByte = (lin: number) => srgbLut[Math.max(0, Math.min(4096, Math.round(lin * 4096)))];

    const rgba = new Uint8ClampedArray(outW * outH * 4);
    for (let i = 0; i < outW * outH; i++) {
        const t = sampledTrans[i];
        let lr = applyInkTransmittance(bgR, inkR, t, inkType) * whiteNorm;
        let lg = applyInkTransmittance(bgG, inkG, t, inkType) * whiteNorm;
        let lb = applyInkTransmittance(bgB, inkB, t, inkType) * whiteNorm;

        if (sampledPasses) {
            const pVal = sampledPasses[i];
            if (pVal > soakLimit) {
                const excess = Math.min(1, (pVal - soakLimit) / Math.max(0.5, soakLimit * 0.75));
                const mix = 0.45 + 0.45 * excess;
                lr = lr * (1 - mix) + 0.85 * mix;
                lg = lg * (1 - mix) + (0.28 * (1 - excess)) * mix;
                lb = lb * (1 - mix) + 0.02 * mix;
            }
        }

        const p = i * 4;
        rgba[p] = toByte(lr);
        rgba[p + 1] = toByte(lg);
        rgba[p + 2] = toByte(lb);
        rgba[p + 3] = 255;
    }

    return { width: outW, height: outH, rgba, maxDose, soakFraction };
}

export interface MultiLayerPreviewInput {
    parsed: ParsedCommandStrokes;
    physics: PenPhysics;
}

/**
 * Renders an exact physical RGB RGBA preview compositing multiple ordered pen passes.
 * Translucent inks (fineliners, dye markers) mix subtractively via bounded Beer-Lambert glazing;
 * opaque paint pens alpha-composite on top. Wall view fuses adjacent colored lines in linear light.
 */
export function renderMultiLayerCommandPreview(
    layers: MultiLayerPreviewInput[],
    widthMm: number,
    heightMm: number,
    options: PreviewRenderOptions,
): PreviewRenderResult {
    const outW = Math.max(1, Math.round(options.outWidth));
    const outH = Math.max(1, Math.round(options.outHeight));
    const mode = options.mode ?? 'wall';
    const vp = options.viewport;
    const vpW = vp ? vp.width : widthMm;
    const vpH = vp ? vp.height : heightMm;

    const [bgR, bgG, bgB] = parseBgLinearRgb(options.background);
    const whiteNorm = options.background ? 1.0 : 1.0 / DEFAULT_BG_REFLECTANCE;

    const srgbLut = new Uint8Array(4097);
    for (let i = 0; i <= 4096; i++) {
        srgbLut[i] = Math.round(linearToSrgb(i / 4096) * 255);
    }
    const toByte = (lin: number) => srgbLut[Math.max(0, Math.min(4096, Math.round(lin * 4096)))];

    if (layers.length === 0) {
        const rgba = new Uint8ClampedArray(outW * outH * 4);
        const br = toByte(bgR * whiteNorm);
        const bg = toByte(bgG * whiteNorm);
        const bb = toByte(bgB * whiteNorm);
        for (let i = 0; i < outW * outH; i++) {
            const p = i * 4;
            rgba[p] = br;
            rgba[p + 1] = bg;
            rgba[p + 2] = bb;
            rgba[p + 3] = 255;
        }
        return { width: outW, height: outH, rgba, maxDose: 0, soakFraction: 0 };
    }

    const finestCoreMm = layers.reduce((m, l) => Math.min(m, l.physics.coreWidthMm), 5.0);
    const outPxPerMm = Math.min(outW / Math.max(1e-3, vpW), outH / Math.max(1e-3, vpH));
    const desiredPxPerMm = Math.max(outPxPerMm, Math.min(4.5, 2.0 / Math.max(0.2, finestCoreMm)));
    const maxInternalDim = 2000;
    const maxPxPerMm = maxInternalDim / Math.max(vpW, vpH, 1);
    const internalPxPerMm = Math.max(outPxPerMm, Math.min(desiredPxPerMm, maxPxPerMm));

    let gw = 0;
    let gh = 0;
    let curR: Float32Array | null = null;
    let curG: Float32Array | null = null;
    let curB: Float32Array | null = null;
    let combinedPasses: Float32Array | null = null;
    let soakLimit = 4.0;

    for (let li = 0; li < layers.length; li++) {
        const { parsed, physics } = layers[li];
        const grid = rasterizeDoseGrid(parsed, widthMm, heightMm, internalPxPerMm, physics, vp);
        if (curR === null || curG === null || curB === null || combinedPasses === null) {
            gw = grid.width;
            gh = grid.height;
            const n = gw * gh;
            curR = new Float32Array(n);
            curG = new Float32Array(n);
            curB = new Float32Array(n);
            curR.fill(bgR);
            curG.fill(bgG);
            curB.fill(bgB);
            combinedPasses = new Float32Array(n);
            soakLimit = physics.maxPasses;
        } else {
            soakLimit = Math.min(soakLimit, physics.maxPasses);
        }

        const dose = grid.dose;
        const passes = grid.physicalPasses;
        const log1ma = Math.log(Math.max(1e-6, 1 - physics.singlePassOpacity));
        const [inkR, inkG, inkB] = physics.inkRgb;
        const inkType = physics.inkType;
        const n = gw * gh;

        for (let i = 0; i < n; i++) {
            const p = passes[i];
            if (p > 0) combinedPasses[i] += p;
            const d = dose[i];
            if (d <= 0) continue;
            const t = Math.exp(log1ma * d);
            curR[i] = applyInkTransmittance(curR[i], inkR, t, inkType);
            curG[i] = applyInkTransmittance(curG[i], inkG, t, inkType);
            curB[i] = applyInkTransmittance(curB[i], inkB, t, inkType);
        }
    }

    const rBuf = curR!;
    const gBuf = curG!;
    const bBuf = curB!;
    const pBuf = combinedPasses!;

    let maxDose = 0;
    let inked = 0;
    let soaked = 0;
    const multiSoakLimit = Math.max(soakLimit, 3.2);
    for (let i = 0; i < pBuf.length; i++) {
        const p = pBuf[i];
        if (p > maxDose) maxDose = p;
        if (p >= 0.2) {
            inked++;
            if (p > multiSoakLimit) soaked++;
        }
    }

    if (mode === 'wall') {
        const distM = options.viewingDistanceM ?? defaultViewingDistanceM(widthMm, heightMm);
        const eyeSigmaMm = Math.max(0.15, Math.min(2.2, 0.35 * distM));
        const sigmaPx = eyeSigmaMm * internalPxPerMm;
        gaussianBlurInPlace(rBuf, gw, gh, sigmaPx);
        gaussianBlurInPlace(gBuf, gw, gh, sigmaPx);
        gaussianBlurInPlace(bBuf, gw, gh, sigmaPx);
    }

    const sampledR = areaResampleChannel(rBuf, gw, gh, outW, outH);
    const sampledG = areaResampleChannel(gBuf, gw, gh, outW, outH);
    const sampledB = areaResampleChannel(bBuf, gw, gh, outW, outH);
    const sampledPasses = mode === 'soak' ? maxResampleChannel(pBuf, gw, gh, outW, outH) : null;

    const rgba = new Uint8ClampedArray(outW * outH * 4);
    for (let i = 0; i < outW * outH; i++) {
        let lr = sampledR[i] * whiteNorm;
        let lg = sampledG[i] * whiteNorm;
        let lb = sampledB[i] * whiteNorm;

        if (sampledPasses) {
            const pVal = sampledPasses[i];
            if (pVal > multiSoakLimit) {
                const excess = Math.min(1, (pVal - multiSoakLimit) / Math.max(0.5, multiSoakLimit * 0.75));
                const mix = 0.45 + 0.45 * excess;
                lr = lr * (1 - mix) + 0.85 * mix;
                lg = lg * (1 - mix) + (0.28 * (1 - excess)) * mix;
                lb = lb * (1 - mix) + 0.02 * mix;
            }
        }

        const p = i * 4;
        rgba[p] = toByte(lr);
        rgba[p + 1] = toByte(lg);
        rgba[p + 2] = toByte(lb);
        rgba[p + 3] = 255;
    }

    return {
        width: outW,
        height: outH,
        rgba,
        maxDose,
        soakFraction: inked > 0 ? soaked / inked : 0,
    };
}
