// Pure-TypeScript (zero paper.js / DOM) pen-aware Zig-Zag command generator core.
// Shared cleanly by the Web Worker, the in-worker optimizer, and the headless Node CLI.

import { Command } from './types';
import {
    LinearSourceField,
    RotatedTargetField,
    createRotatedTargetField,
} from './rasterField';
import { ZigZagModulation, buildZigZagLut } from './inkCoverage';
import { PenPhysics, linearToSrgb, srgbToLinear } from './penModel';
import { ScoreBounds } from './printScore';
import { trimCommands } from './trimmer';
import { dedupeCommands } from './deduplicator';
import { measureDistance } from './measurer';

/** Exact byte length of serialized command text (commands.join('\n')). */
export function commandByteSize(commands: string[]): number {
    if (commands.length === 0) return 0;
    let bytes = commands.length - 1; // '\n' separators
    for (let i = 0; i < commands.length; i++) bytes += commands[i].length;
    return bytes;
}

function fmtCoordMm(v: number): string {
    const rounded = Math.round(v * 10) / 10;
    return Object.is(rounded, -0) ? '0' : String(rounded);
}

/** Exact mirror of `ui/src/paper.ts`'s `clipSegmentToBox` for 0-byte Paper-mode size parity. */
function clipSegmentToPaperBox(
    a: { x: number; y: number },
    b: { x: number; y: number },
    maxX: number,
    maxY: number,
): [{ x: number; y: number }, { x: number; y: number }] | null {
    const eps = 1e-6;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    let t0 = 0;
    let t1 = 1;

    const edges: [number, number][] = [
        [-dx, a.x + eps],
        [dx, maxX + eps - a.x],
        [-dy, a.y + eps],
        [dy, maxY + eps - a.y],
    ];

    for (const [p, q] of edges) {
        if (p === 0) {
            if (q < 0) return null;
        } else {
            const t = q / p;
            if (p < 0) {
                if (t > t1) return null;
                if (t > t0) t0 = t;
            } else {
                if (t < t0) return null;
                if (t < t1) t1 = t;
            }
        }
    }

    const clampVal = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
    const at = (t: number) => {
        const x = t === 0 ? a.x : t === 1 ? b.x : a.x + t * dx;
        const y = t === 0 ? a.y : t === 1 ? b.y : a.y + t * dy;
        return { x: clampVal(x, 0, maxX), y: clampVal(y, 0, maxY) };
    };
    return [at(t0), at(t1)];
}

/**
 * Exact serialized byte length after Paper-mode coordinate translation (+paperOffsetX, +paperOffsetY),
 * matching `applyPaperCanvasToCommands` (dropping pen-up-only moves like the initial home move and
 * recomputing translated distance and header height) so optimizer and renderer match upload size.
 */
function translatedCommandByteSize(
    body: Command[],
    paperOffsetX: number,
    paperOffsetY: number,
    paperCanvasWidth: number,
    paperCanvasHeight: number,
): number {
    let penDown = false;
    let prevLocal: { x: number; y: number } | null = null;
    let penDownAt: { x: number; y: number } | null = null;
    let lastGlobal: { x: number; y: number } | null = null;
    let totalDistance = 0;
    let bodyBytes = 2; // leading 'p0'

    const clampVal = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

    const pushPoint = (local: { x: number; y: number }) => {
        const gx = clampVal(local.x + paperOffsetX, paperOffsetX, paperOffsetX + paperCanvasWidth);
        const gy = clampVal(local.y + paperOffsetY, paperOffsetY, paperOffsetY + paperCanvasHeight);
        const pt = {
            x: Math.round(gx * 10) / 10,
            y: Math.round(gy * 10) / 10,
        };
        if (lastGlobal) {
            totalDistance += Math.hypot(pt.x - lastGlobal.x, pt.y - lastGlobal.y);
        }
        if (!lastGlobal || pt.x !== lastGlobal.x || pt.y !== lastGlobal.y) {
            const sx = fmtCoordMm(pt.x);
            const sy = fmtCoordMm(pt.y);
            bodyBytes += 1 + sx.length + 1 + sy.length;
            lastGlobal = pt;
        }
    };

    const ensurePenUp = () => {
        if (penDownAt !== null) {
            bodyBytes += 3; // '\np0'
            penDownAt = null;
        }
    };

    for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c === 'p0') {
            penDown = false;
            ensurePenUp();
            continue;
        }
        if (c === 'p1') {
            penDown = true;
            continue;
        }
        if (typeof c === 'string') continue;

        if (!penDown) {
            prevLocal = c;
            continue;
        }
        if (prevLocal === null) {
            prevLocal = c;
            continue;
        }
        const clipped = clipSegmentToPaperBox(prevLocal, c, paperCanvasWidth, paperCanvasHeight);
        prevLocal = c;
        if (!clipped) {
            ensurePenUp();
            continue;
        }
        const [start, end] = clipped;

        if (penDownAt === null) {
            pushPoint(start);
            bodyBytes += 3; // '\np1'
            pushPoint(end);
            penDownAt = end;
        } else {
            const gap = Math.hypot(start.x - penDownAt.x, start.y - penDownAt.y);
            if (gap > 0.5) {
                bodyBytes += 3; // '\np0'
                pushPoint(start);
                bodyBytes += 3; // '\np1'
            } else if (start.x !== penDownAt.x || start.y !== penDownAt.y) {
                pushPoint(start);
            }
            pushPoint(end);
            penDownAt = end;
        }
    }
    ensurePenUp();

    const headerH = +(paperOffsetY + paperCanvasHeight).toFixed(1);
    const headerBytes = (`d${totalDistance.toFixed(1)}`).length + 1 + (`h${headerH}`).length;
    return headerBytes + 1 + bodyBytes;
}

/**
 * Exact 2D grid DDA (Amanatides-Woo) check: visits EVERY native source pixel cell intersected
 * by the straight segment a -> b and returns false if any intersected pixel has alpha < 128.
 */
export function segmentIsOpaqueDDA(
    a: { x: number; y: number },
    b: { x: number; y: number },
    source: LinearSourceField,
): boolean {
    const sx = source.nativePxPerMmX;
    const sy = source.nativePxPerMmY;
    const invSx = 1 / sx;
    const invSy = 1 / sy;
    const x0 = a.x * sx;
    const y0 = a.y * sy;
    const x1 = b.x * sx;
    const y1 = b.y * sy;

    let ix = Math.floor(x0);
    let iy = Math.floor(y0);
    const ex = Math.floor(x1);
    const ey = Math.floor(y1);

    const dx = x1 - x0;
    const dy = y1 - y0;
    const rX0 = Math.round(x0);
    const rY0 = Math.round(y0);
    const onHorizGridEdge = Math.abs(dy) < 1e-9 && Math.abs(y0 - rY0) < 1e-5;
    const onVertGridEdge = Math.abs(dx) < 1e-9 && Math.abs(x0 - rX0) < 1e-5;
    const cellOpaque = (cx: number, cy: number): boolean => {
        if (source.alphaAt((cx + 0.5) * invSx, (cy + 0.5) * invSy) < 128) return false;
        if (onHorizGridEdge) {
            const otherY = cy === rY0 ? rY0 - 1 : rY0;
            if (otherY >= 0 && source.alphaAt((cx + 0.5) * invSx, (otherY + 0.5) * invSy) < 128) return false;
        }
        if (onVertGridEdge) {
            const otherX = cx === rX0 ? rX0 - 1 : rX0;
            if (otherX >= 0 && source.alphaAt((otherX + 0.5) * invSx, (cy + 0.5) * invSy) < 128) return false;
        }
        return true;
    };

    const endpointOpaque = (pxMm: number, pyMm: number, gx: number, gy: number): boolean => {
        if (source.alphaAt(pxMm, pyMm) < 128) return false;
        if (source.alphaAt(Math.fround(pxMm), Math.fround(pyMm)) < 128) return false;
        const cx = Math.floor(gx);
        const cy = Math.floor(gy);
        const rx = Math.round(gx);
        const ry = Math.round(gy);
        const onX = Math.abs(gx - rx) < 1e-5;
        const onY = Math.abs(gy - ry) < 1e-5;
        const ox = cx === rx ? rx - 1 : rx;
        const oy = cy === ry ? ry - 1 : ry;
        if (onX && ox >= 0 && source.alphaAt((ox + 0.5) * invSx, (cy + 0.5) * invSy) < 128) return false;
        if (onY && oy >= 0 && source.alphaAt((cx + 0.5) * invSx, (oy + 0.5) * invSy) < 128) return false;
        if (onX && onY && ox >= 0 && oy >= 0 && source.alphaAt((ox + 0.5) * invSx, (oy + 0.5) * invSy) < 128) return false;
        return true;
    };

    if (!endpointOpaque(a.x, a.y, x0, y0) || !endpointOpaque(b.x, b.y, x1, y1)) {
        return false;
    }
    if (!cellOpaque(ix, iy)) return false;
    if (ix === ex && iy === ey) return true;

    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
    const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
    let tMaxX = stepX > 0 ? (ix + 1 - x0) * tDeltaX : stepX < 0 ? (x0 - ix) * tDeltaX : Infinity;
    let tMaxY = stepY > 0 ? (iy + 1 - y0) * tDeltaY : stepY < 0 ? (y0 - iy) * tDeltaY : Infinity;

    const maxSteps = Math.abs(ex - ix) + Math.abs(ey - iy) + 2;
    for (let s = 0; s < maxSteps && (ix !== ex || iy !== ey); s++) {
        // Endpoint b (and all cells touching it) is already verified above; never step past t = 1.
        if (Math.min(tMaxX, tMaxY) >= 1 - 1e-9) break;
        if (tMaxX < tMaxY - 1e-9) {
            tMaxX += tDeltaX;
            ix += stepX;
        } else if (tMaxY < tMaxX - 1e-9) {
            tMaxY += tDeltaY;
            iy += stepY;
        } else {
            // Exact corner crossing: check both adjacent cells as well as the diagonal cell.
            if (!cellOpaque(ix + stepX, iy)) return false;
            if (!cellOpaque(ix, iy + stepY)) return false;
            tMaxX += tDeltaX;
            tMaxY += tDeltaY;
            ix += stepX;
            iy += stepY;
        }
        if (!cellOpaque(ix, iy)) return false;
    }
    return true;
}

/**
 * Splits a world-space polyline whenever any segment crosses transparent pixels (alpha < 128),
 * operating directly on 0.1 mm quantized vertices (matching `trimCommands`) and verifying every
 * final emitted straight segment with exact pixel-grid DDA so no rounded segment can ever enter
 * or graze a transparent seam.
 */
function clipPolylineToOpaque(
    pts: { x: number; y: number }[],
    source: LinearSourceField,
): { x: number; y: number }[][] {
    if (!source.hasTransparency || pts.length < 2) return [pts];
    const round01 = (v: number) => +v.toFixed(1);
    const isOpaque = (x: number, y: number) => source.alphaAt(x, y) >= 128;
    const isOpaqueRounded = (x: number, y: number) => {
        const rx = round01(x);
        const ry = round01(y);
        return isOpaque(x, y) && isOpaque(rx, ry) && isOpaque(Math.fround(rx), Math.fround(ry));
    };
    const stepMm = Math.max(0.015, Math.min(0.25, 0.35 / Math.max(source.nativePxPerMmX, source.nativePxPerMmY)));

    const refineEdge = (
        x0: number, y0: number,
        x1: number, y1: number,
        wantFirstOpaque: boolean,
    ): { x: number; y: number } => {
        let lo = 0;
        let hi = 1;
        for (let k = 0; k < 7; k++) {
            const mid = 0.5 * (lo + hi);
            const op = isOpaqueRounded(x0 + (x1 - x0) * mid, y0 + (y1 - y0) * mid);
            if (wantFirstOpaque ? op : !op) hi = mid;
            else lo = mid;
        }
        const t = wantFirstOpaque ? hi : lo;
        return { x: round01(x0 + (x1 - x0) * t), y: round01(y0 + (y1 - y0) * t) };
    };

    // Quantize input vertices to 0.1 mm first so every tested segment matches the exact straight
    // line the plotter will draw between emitted coordinates.
    const qPts = pts.map((p) => ({ x: round01(p.x), y: round01(p.y) }));
    const rawOut: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] = [];

    let prevPt = qPts[0];
    let prevOp = isOpaque(prevPt.x, prevPt.y);
    if (prevOp) current.push(prevPt);

    for (let i = 1; i < qPts.length; i++) {
        const nextPt = qPts[i];
        if (prevOp && isOpaque(nextPt.x, nextPt.y) && segmentIsOpaqueDDA(prevPt, nextPt, source)) {
            const last = current[current.length - 1];
            if (!last || Math.hypot(nextPt.x - last.x, nextPt.y - last.y) > 0.02) {
                current.push(nextPt);
            }
            prevPt = nextPt;
            prevOp = true;
            continue;
        }
        const dx = nextPt.x - prevPt.x;
        const dy = nextPt.y - prevPt.y;
        const dist = Math.hypot(dx, dy);
        const steps = Math.max(1, Math.ceil(dist / stepMm));
        let segPrevX = prevPt.x;
        let segPrevY = prevPt.y;
        let segPrevOp = prevOp;

        for (let k = 1; k <= steps; k++) {
            const frac = k / steps;
            const sx = prevPt.x + dx * frac;
            const sy = prevPt.y + dy * frac;
            const op = isOpaque(sx, sy);
            if (segPrevOp && !op) {
                const edge = refineEdge(segPrevX, segPrevY, sx, sy, false);
                const last = current[current.length - 1];
                if (!last || Math.hypot(edge.x - last.x, edge.y - last.y) > 0.02) {
                    current.push(edge);
                }
                if (current.length > 1) rawOut.push(current);
                current = [];
            } else if (!segPrevOp && op) {
                const edge = refineEdge(segPrevX, segPrevY, sx, sy, true);
                current = [edge];
            }
            segPrevX = sx;
            segPrevY = sy;
            segPrevOp = op;
        }

        if (segPrevOp) {
            const last = current[current.length - 1];
            if (!last || Math.hypot(nextPt.x - last.x, nextPt.y - last.y) > 0.02) {
                current.push(nextPt);
            }
        }
        prevPt = nextPt;
        prevOp = segPrevOp;
    }
    if (current.length > 1) rawOut.push(current);

    // Final exact-DDA invariant check: drop any individual quantized edge whose rounded endpoints
    // cause the straight line between them to touch a transparent pixel cell.
    const out: { x: number; y: number }[][] = [];
    for (const poly of rawOut) {
        let run: { x: number; y: number }[] = [];
        for (let i = 0; i < poly.length - 1; i++) {
            const a = poly[i];
            const b = poly[i + 1];
            if (segmentIsOpaqueDDA(a, b, source)) {
                if (run.length === 0) run.push(a);
                run.push(b);
            } else {
                if (run.length > 1) out.push(run);
                run = [];
            }
        }
        if (run.length > 1) out.push(run);
    }
    return out;
}

/**
 * Liang-Barsky clip of segment (x0,y0)->(x1,y1) to axis-aligned rectangle [left, right] x [top, bottom].
 */
function clipSegmentToRect(
    x0: number, y0: number, x1: number, y1: number,
    left: number, top: number, right: number, bottom: number,
): [number, number, number, number] | null {
    const dx = x1 - x0;
    const dy = y1 - y0;
    let t0 = 0;
    let t1 = 1;

    const clipTest = (p: number, q: number): boolean => {
        if (Math.abs(p) < 1e-12) return q >= 0;
        const r = q / p;
        if (p < 0) {
            if (r > t1) return false;
            if (r > t0) t0 = r;
        } else {
            if (r < t0) return false;
            if (r < t1) t1 = r;
        }
        return true;
    };

    if (!clipTest(-dx, x0 - left)) return null;
    if (!clipTest(dx, right - x0)) return null;
    if (!clipTest(-dy, y0 - top)) return null;
    if (!clipTest(dy, bottom - y0)) return null;
    if (t1 <= t0 + 1e-9) return null;

    return [
        x0 + t0 * dx,
        y0 + t0 * dy,
        x0 + t1 * dx,
        y0 + t1 * dy,
    ];
}

/**
 * Clips a polyline geometrically against [left, right] x [top, bottom], splitting into
 * clean sub-polylines whenever it exits and re-enters (no clamped perimeter lines).
 */
function clipPolylineToRect(
    pts: { x: number; y: number }[],
    left: number, top: number, right: number, bottom: number,
): { x: number; y: number }[][] {
    const out: { x: number; y: number }[][] = [];
    let current: { x: number; y: number }[] = [];

    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const clipped = clipSegmentToRect(a.x, a.y, b.x, b.y, left, top, right, bottom);
        if (!clipped) {
            if (current.length > 1) out.push(current);
            current = [];
            continue;
        }
        const [cx0, cy0, cx1, cy1] = clipped;
        if (current.length === 0) {
            current.push({ x: cx0, y: cy0 }, { x: cx1, y: cy1 });
        } else {
            const last = current[current.length - 1];
            if (Math.hypot(cx0 - last.x, cy0 - last.y) > 0.05) {
                if (current.length > 1) out.push(current);
                current = [{ x: cx0, y: cy0 }, { x: cx1, y: cy1 }];
            } else {
                current.push({ x: cx1, y: cy1 });
            }
        }
    }
    if (current.length > 1) out.push(current);
    return out;
}

/** Clip parametric line P(t) = (ox + t*dx, oy + t*dy) to [left, right] x [top, bottom]. */
function clipLineToRect(
    ox: number, oy: number, dx: number, dy: number,
    left: number, top: number, right: number, bottom: number,
): { tMin: number; tMax: number } | null {
    let tMin = -Infinity;
    let tMax = Infinity;

    if (Math.abs(dx) < 1e-9) {
        if (ox < left || ox > right) return null;
    } else {
        const t1 = (left - ox) / dx;
        const t2 = (right - ox) / dx;
        tMin = Math.max(tMin, Math.min(t1, t2));
        tMax = Math.min(tMax, Math.max(t1, t2));
    }

    if (Math.abs(dy) < 1e-9) {
        if (oy < top || oy > bottom) return null;
    } else {
        const t1 = (top - oy) / dy;
        const t2 = (bottom - oy) / dy;
        tMin = Math.max(tMin, Math.min(t1, t2));
        tMax = Math.min(tMax, Math.max(t1, t2));
    }

    if (tMin >= tMax - 1e-9) return null;
    return { tMin, tMax };
}

interface RawApex {
    u: number;
    v: number;
    flat: boolean;
    lifted: boolean;
    transparent: boolean;
}

/** Splits a scanline of apexes on transparent gaps and long-enough white gaps, dropping tiny stubs. */
function splitScanlineApexes(
    apexes: RawApex[],
    liftOnBackground: boolean,
    minLiftGapMm: number,
    minStubMm: number,
): RawApex[][] {
    const segments: RawApex[][] = [];
    let current: RawApex[] = [];

    const isGap = (a: RawApex) => a.transparent || (liftOnBackground && a.lifted);
    let i = 0;
    while (i < apexes.length) {
        if (!isGap(apexes[i])) {
            current.push(apexes[i]);
            i++;
            continue;
        }
        let j = i;
        let hasTransparent = false;
        while (j < apexes.length && isGap(apexes[j])) {
            if (apexes[j].transparent) hasTransparent = true;
            j++;
        }
        const gapStartU = i > 0 ? apexes[i - 1].u : apexes[i].u;
        const gapEndU = j < apexes.length ? apexes[j].u : apexes[j - 1].u;
        const gapLen = Math.abs(gapEndU - gapStartU);

        if (hasTransparent || i === 0 || j === apexes.length || gapLen >= minLiftGapMm) {
            if (current.length > 1) segments.push(current);
            current = [];
        } else {
            for (let k = i; k < j; k++) {
                current.push({ ...apexes[k], flat: true });
            }
        }
        i = j;
    }
    if (current.length > 1) segments.push(current);

    return segments.filter((seg) => {
        if (seg.length < 2) return false;
        return Math.abs(seg[seg.length - 1].u - seg[0].u) >= minStubMm;
    });
}

/** Drops interior collinear points of consecutive flat runs. */
function collapseFlatRuns(seg: RawApex[]): RawApex[] {
    if (seg.length <= 2) return seg;
    const out: RawApex[] = [seg[0]];
    for (let i = 1; i < seg.length - 1; i++) {
        const prev = out[out.length - 1];
        const cur = seg[i];
        const next = seg[i + 1];
        if (prev.flat && cur.flat && next.flat && Math.abs(prev.v - cur.v) < 1e-4 && Math.abs(cur.v - next.v) < 1e-4) {
            continue;
        }
        out.push(cur);
    }
    out.push(seg[seg.length - 1]);
    return out;
}

export interface ZigZagEngineParams {
    widthMm: number;
    heightMm: number;
    homeX: number;
    homeY: number;
    lineSpacing: number;
    /** Max zig-zag displacement as a fraction of lineSpacing (0.25..1.0). Default 0.75. */
    maxAmplitudeRatio: number;
    /** Multiplier on geometric fill half-wave (0.8..2.0). Default 1.0. */
    minPitchScale: number;
    modulation: ZigZagModulation;
    matchTones: boolean;
    angle: number;
    continuousPath: boolean;
    liftOnBackground: boolean;
    /** Post-tone lightness darkness threshold (0..0.25) below which pen lifts when liftOnBackground is true. */
    whiteLiftThreshold: number;
    brightness: number;
    contrast: number;
    blackPoint: number;
    whitePoint: number;
    gamma: number;
    detailBoost: number;
    /** Phase stagger between adjacent scanlines (default false for optimal in-phase peak nesting). */
    phaseStagger?: boolean;
    /** Maximum serialized command byte size (default ~2.45 MB for ESP32). */
    maxBytes?: number;
    /** Optional Paper-mode translation offsets and canvas size (mm) for exact upload byte budgeting. */
    paperOffsetX?: number;
    paperOffsetY?: number;
    paperCanvasWidth?: number;
    paperCanvasHeight?: number;
    bounds: ScoreBounds;
}

export interface GeneratedZigZag {
    commands: string[];
    distance: number;
    drawDistance: number;
    penLiftCount: number;
    commandBytes: number;
    byteLimited: boolean;
    /** True when the output still exceeds maxBytes even after automatic pitch/spacing backoff. */
    exceedsByteLimit: boolean;
}

/**
 * Generates quantized, clipped, ink-safe Mural commands from a precomputed LinearSourceField.
 */
export function generateZigZagCommands(
    source: LinearSourceField,
    physics: PenPhysics,
    params: ZigZagEngineParams,
    onProgress?: (fraction: number) => void,
    precomputedTarget?: RotatedTargetField,
): GeneratedZigZag {
    const {
        heightMm,
        homeX,
        homeY,
        lineSpacing,
        maxAmplitudeRatio,
        minPitchScale,
        modulation,
        matchTones,
        angle,
        continuousPath,
        liftOnBackground,
        whiteLiftThreshold,
        brightness,
        contrast,
        blackPoint,
        whitePoint,
        gamma,
        detailBoost,
        bounds,
    } = params;

    const baseS = Math.max(0.8, lineSpacing);
    const ampRatio = Math.max(0.25, Math.min(1.0, maxAmplitudeRatio));
    const phaseStagger = params.phaseStagger ?? false;
    const maxBytes = params.maxBytes ?? 2_450_000;
    const paperOffsetX = params.paperOffsetX ?? 0;
    const paperOffsetY = params.paperOffsetY ?? 0;
    const hasPaperMode = params.paperCanvasWidth !== undefined || params.paperCanvasHeight !== undefined || paperOffsetX !== 0 || paperOffsetY !== 0;
    const paperCanvasWidth = params.paperCanvasWidth ?? params.widthMm;
    const paperCanvasHeight = params.paperCanvasHeight ?? params.heightMm;

    const target = precomputedTarget ?? createRotatedTargetField(
        source,
        { brightness, contrast, blackPoint, whitePoint, gamma, detailBoost },
        angle,
        Math.max(1.0, 0.7 * baseS),
    );

    const runPass = (s: number, extraHalfWaveFloor: number): { gen: GeneratedZigZag; usedHMin: number } => {
        const lut = buildZigZagLut({
            physics,
            spacingMm: s,
            maxAmplitudeRatio: ampRatio,
            minPitchScale,
            mode: modulation,
            scanAngleRad: target.angleRad,
            phaseStagger,
            minHalfWaveFloorMm: extraHalfWaveFloor,
        });

        const cosA = target.cosA;
        const sinA = target.sinA;
        const lineDx = cosA;
        const lineDy = sinA;
        const perpDx = -sinA;
        const perpDy = cosA;

        const bCorners: [number, number][] = [
            [bounds.left, bounds.top],
            [bounds.right, bounds.top],
            [bounds.right, bounds.bottom],
            [bounds.left, bounds.bottom],
        ];
        let vMin = Infinity;
        let vMax = -Infinity;
        for (const [cx, cy] of bCorners) {
            const v = cx * perpDx + cy * perpDy;
            if (v < vMin) vMin = v;
            if (v > vMax) vMax = v;
        }

        const numLines = Math.max(1, Math.ceil((vMax - vMin) / s));
        const vOffset = vMin + ((vMax - vMin) - (numLines - 1) * s) * 0.5;

        const liftReflThreshold = srgbToLinear(Math.max(0, Math.min(1, 1 - Math.max(0.01, whiteLiftThreshold))));
        const minStubMm = Math.max(1.5, 1.5 * physics.effectiveWidthMm);
        const halfBand = s * 0.5;
        const safeNeighborClearance = Math.max(0, halfBand - physics.effectiveWidthMm * 0.5);

        const linePolylines: { x: number; y: number }[][][] = [];

        for (let lineIdx = 0; lineIdx < numLines; lineIdx++) {
            if (onProgress && lineIdx % 8 === 0) onProgress(lineIdx / numLines);

            const v = vOffset + lineIdx * s;
            const ox = v * perpDx;
            const oy = v * perpDy;
            const clip = clipLineToRect(ox, oy, lineDx, lineDy, bounds.left, bounds.top, bounds.right, bounds.bottom);
            if (!clip) continue;

            const uStart = clip.tMin;
            const uEnd = clip.tMax;
            if (uEnd - uStart < 0.2) continue;

            const apexes: RawApex[] = [];
            let u = uStart;
            let sign: 1 | -1 = phaseStagger && (lineIdx & 1) !== 0 ? -1 : 1;
            let prevH = lut.midHalfWaveMm;
            let flatRunLen = 2;
            let errPos = 0;
            let errNeg = 0;

            const sampleBandRefl = (u0: number, u1: number, v0: number, v1: number) =>
                target.meanReflectanceUV(u0, v0, u1, v1);

            const solveTone = (refl: number): { amplitude: number; halfWave: number; predictedReflectance: number } => {
                if (matchTones) return lut.solve(refl);
                const d = Math.max(0, Math.min(1, 1 - linearToSrgb(refl)));
                if (modulation === 'frequency') {
                    const h = lut.maxHalfWaveMm * Math.pow(lut.minHalfWaveMm / lut.maxHalfWaveMm, d);
                    return { amplitude: d < 0.05 ? 0 : lut.maxAmplitudeMm, halfWave: h, predictedReflectance: refl };
                }
                if (modulation === 'amplitude') {
                    return { amplitude: d * lut.maxAmplitudeMm, halfWave: lut.minHalfWaveMm, predictedReflectance: refl };
                }
                const knee = 0.55;
                if (d <= knee) {
                    const f = d / knee;
                    return {
                        amplitude: lut.maxAmplitudeMm * f,
                        halfWave: lut.maxHalfWaveMm * Math.pow(lut.midHalfWaveMm / lut.maxHalfWaveMm, f),
                        predictedReflectance: refl,
                    };
                }
                const f = (d - knee) / (1 - knee);
                return {
                    amplitude: lut.maxAmplitudeMm,
                    halfWave: lut.midHalfWaveMm * Math.pow(lut.minHalfWaveMm / lut.midHalfWaveMm, f),
                    predictedReflectance: refl,
                };
            };

            const isOpaqueUV = (uPos: number, vPos: number): boolean =>
                source.alphaAt(uPos * lineDx + vPos * perpDx, uPos * lineDy + vPos * perpDy) >= 128;

            const initRefl = sampleBandRefl(uStart, uStart + Math.min(prevH, uEnd - uStart), v - halfBand, v + halfBand);
            const initTransparent = source.hasTransparency ? !isOpaqueUV(uStart, v) : false;
            const initLifted = initTransparent || (liftOnBackground && initRefl >= liftReflThreshold);
            apexes.push({ u: uStart, v, flat: true, lifted: initLifted, transparent: initTransparent });

            let guard = 0;
            const minStepFloor = Math.min(lut.minHalfWaveMm, 0.35);
            const maxSteps = Math.ceil((uEnd - uStart) / Math.max(0.2, minStepFloor)) + 64;

            while (u < uEnd - 1e-4 && guard++ < maxSteps) {
                const lookAhead = Math.min(prevH, uEnd - u);
                const bandRefl0 = sampleBandRefl(u, u + lookAhead, v - halfBand, v + halfBand);
                const hPred = solveTone(bandRefl0).halfWave;
                const uMid = Math.min(uEnd, u + hPred * 0.5);
                const bandRefl1 = sampleBandRefl(
                    Math.max(uStart, uMid - hPred * 0.5),
                    Math.min(uEnd, uMid + hPred * 0.5),
                    v - halfBand,
                    v + halfBand,
                );
                let hLocal = solveTone(bandRefl1).halfWave;
                hLocal = Math.max(lut.minHalfWaveMm, Math.min(lut.maxHalfWaveMm, 0.72 * hLocal + 0.28 * prevH));
                prevH = hLocal;

                let uNext = Math.min(uEnd, u + hLocal);
                let transparent = false;
                let exitedCutout = false;
                let boundaryTruncated = false;

                // Only probe transparency transitions when the source actually has alpha < 128 pixels.
                // Never shorten opaque scanline steps just because a parallel silhouette edge grazes
                // the band (which would crowd half-waves and cause a dark halo).
                if (source.hasTransparency) {
                    const startOpaque = isOpaqueUV(u, v);
                    const nativeSeamStep = Math.max(
                        0.05,
                        Math.min(0.3, 0.5 / Math.max(source.nativePxPerMmX, source.nativePxPerMmY)),
                    );
                    const spanLen = uNext - u;
                    const probeSteps = Math.max(1, Math.ceil(spanLen / nativeSeamStep));
                    let transitionU: number | null = null;
                    let lastSameU = u;
                    for (let k = 1; k <= probeSteps; k++) {
                        const uProbe = u + (spanLen * k) / probeSteps;
                        if (isOpaqueUV(uProbe, v) !== startOpaque) {
                            transitionU = uProbe;
                            break;
                        }
                        lastSameU = uProbe;
                    }

                    if (startOpaque) {
                        if (transitionU !== null) {
                            if (lastSameU - u >= 0.35) {
                                uNext = lastSameU;
                                boundaryTruncated = true;
                            } else {
                                let exitU = uNext;
                                for (let k = 1; k <= probeSteps; k++) {
                                    const uProbe = u + (spanLen * k) / probeSteps;
                                    if (uProbe > transitionU && isOpaqueUV(uProbe, v)) {
                                        exitU = uProbe;
                                        exitedCutout = true;
                                        break;
                                    }
                                }
                                uNext = exitU;
                                transparent = true;
                            }
                        }
                    } else {
                        transparent = true;
                        if (transitionU !== null) {
                            uNext = transitionU;
                            exitedCutout = true;
                        }
                    }
                }

                const stepLen = uNext - u;
                const halfU = Math.min(hLocal, stepLen) * 0.5;
                const qU0 = Math.max(uStart, uNext - halfU);
                const qU1 = Math.min(uEnd, uNext + halfU);

                const fullRefl = sampleBandRefl(qU0, qU1, v - halfBand, v + halfBand);
                const lifted = transparent || (liftOnBackground && fullRefl >= liftReflThreshold);

                if (lifted) {
                    errPos = 0;
                    errNeg = 0;
                    apexes.push({ u: uNext, v, flat: true, lifted: true, transparent });
                    if (exitedCutout && uNext < uEnd - 1e-4) {
                        // Land cleanly at the opaque edge so the stroke resumes right after the cutout.
                        const exitRefl = sampleBandRefl(uNext, Math.min(uEnd, uNext + hLocal * 0.5), v - halfBand, v + halfBand);
                        if (!liftOnBackground || exitRefl < liftReflThreshold) {
                            apexes.push({ u: uNext, v, flat: true, lifted: false, transparent: false });
                        }
                    }
                    flatRunLen = 2;
                    u = uNext;
                    continue;
                }

                // Asymmetric half-band peak sizing: +sign samples upper half-band, -sign lower half-band.
                const sideV0 = sign > 0 ? v : v - halfBand;
                const sideV1 = sign > 0 ? v + halfBand : v;
                const sideRefl = sampleBandRefl(qU0, qU1, sideV0, sideV1);

                // Neighbor half-band containment: never bleed ink across a crisp white/transparent edge.
                const nbV0 = sign > 0 ? v + halfBand : v - s;
                const nbV1 = sign > 0 ? v + s : v - halfBand;
                const nbRefl = sampleBandRefl(qU0, qU1, nbV0, nbV1);
                const nbAlpha = target.meanAlphaUV(qU0, nbV0, qU1, nbV1);

                const err = sign > 0 ? errPos : errNeg;
                const reqRefl = Math.max(0, Math.min(1, sideRefl + 0.35 * err));
                const solved = solveTone(reqRefl);

                let amp = solved.amplitude;
                let clampedToNeighbor = false;
                if (boundaryTruncated && stepLen < hLocal) {
                    // Scale down amplitude on a single truncated cutout-entry step so it doesn't spike dark.
                    amp *= stepLen / Math.max(1e-4, hLocal);
                    clampedToNeighbor = true;
                }
                if (nbAlpha < 128 || nbRefl >= liftReflThreshold) {
                    if (amp > safeNeighborClearance) {
                        amp = safeNeighborClearance;
                        clampedToNeighbor = true;
                    }
                }
                // Keep zig-zag peaks inside opaque silhouette boundaries without creating spurious pen lifts.
                if (source.hasTransparency && amp > 0 && !isOpaqueUV(uNext, v + sign * amp)) {
                    let lo = 0;
                    let hi = amp;
                    for (let k = 0; k < 6; k++) {
                        const mid = 0.5 * (lo + hi);
                        if (isOpaqueUV(uNext, v + sign * mid)) lo = mid;
                        else hi = mid;
                    }
                    amp = Math.max(0, lo - 0.05);
                    clampedToNeighbor = true;
                }
                const isFlat = amp < lut.deadzoneMm || uNext >= uEnd - 1e-4;
                if (isFlat) amp = 0;

                // Use the exact LUT predicted reflectance when unclamped so 1D error feedback never
                // injects a systematic shadow-lightening offset.
                let achieved: number;
                if (isFlat) {
                    achieved = lut.flatReflectance;
                } else if (clampedToNeighbor && solved.amplitude > 1e-4) {
                    const frac = amp / solved.amplitude;
                    achieved = lut.flatReflectance + frac * (solved.predictedReflectance - lut.flatReflectance);
                } else {
                    achieved = solved.predictedReflectance;
                }
                const newErr = Math.max(-0.12, Math.min(0.12, reqRefl - achieved));
                if (sign > 0) errPos = newErr;
                else errNeg = newErr;

                // Insert a centerline anchor only when exiting a multi-step flat run (not between
                // alternating one-sided boundary peaks on horizontal dark/light edges).
                if (flatRunLen >= 2 && !isFlat && apexes.length > 0 && uNext - u > 0.3) {
                    const anchorU = u + (uNext - u) * 0.25;
                    apexes.push({ u: anchorU, v, flat: true, lifted: false, transparent: false });
                }

                apexes.push({
                    u: uNext,
                    v: isFlat ? v : v + sign * amp,
                    flat: isFlat,
                    lifted: false,
                    transparent: false,
                });

                flatRunLen = isFlat ? flatRunLen + 1 : 0;
                // Unconditionally alternate sign on every non-lifted step so horizontal edges of any
                // darkness (including light-midtone against white) sample both half-bands cleanly.
                // All-flat runs still collapse to a single straight move via collapseFlatRuns.
                sign = sign === 1 ? -1 : 1;
                u = uNext;
            }

            const rawSegs = splitScanlineApexes(apexes, liftOnBackground, physics.minLiftGapMm, minStubMm);
            if (rawSegs.length === 0) continue;

            const clippedLine: { x: number; y: number }[][] = [];
            for (const rawSeg of rawSegs) {
                const compact = collapseFlatRuns(rawSeg);
                const worldPts = compact.map((p) => ({
                    x: p.u * lineDx + p.v * perpDx,
                    y: p.u * lineDy + p.v * perpDy,
                }));
                const pieces = clipPolylineToRect(worldPts, bounds.left, bounds.top, bounds.right, bounds.bottom);
                for (const rectPiece of pieces) {
                    const opaquePieces = clipPolylineToOpaque(rectPiece, source);
                    for (const piece of opaquePieces) {
                        let len = 0;
                        for (let k = 1; k < piece.length; k++) {
                            len += Math.hypot(piece[k].x - piece[k - 1].x, piece[k].y - piece[k - 1].y);
                        }
                        if (len >= minStubMm * 0.5) clippedLine.push(piece);
                    }
                }
            }

            if (clippedLine.length > 0) linePolylines.push(clippedLine);
        }

        const orderedStrokes = orderScanlineIslands(linePolylines, { x: homeX, y: homeY });

        const canLinkPenDown = (a: { x: number; y: number }, b: { x: number; y: number }): boolean => {
            const dist = Math.hypot(b.x - a.x, b.y - a.y);
            if (dist > 1.8 * s) return false;
            if (source.hasTransparency && !segmentIsOpaqueDDA(a, b, source)) return false;
            if (!liftOnBackground) return true;
            const steps = Math.max(2, Math.ceil(dist / 0.35));
            for (let k = 1; k < steps; k++) {
                const frac = k / steps;
                const mx = a.x + (b.x - a.x) * frac;
                const my = a.y + (b.y - a.y) * frac;
                const uPos = mx * lineDx + my * lineDy;
                const vPos = mx * perpDx + my * perpDy;
                const refl = target.meanReflectanceUV(uPos - 0.5, vPos - 0.5, uPos + 0.5, vPos + 0.5);
                if (refl >= liftReflThreshold) return false;
            }
            return true;
        };

        const rawCommands: Command[] = ['p0', { x: homeX, y: homeY }];
        let penDown = false;
        let lastPos: { x: number; y: number } | null = null;

        for (let si = 0; si < orderedStrokes.length; si++) {
            const stroke = orderedStrokes[si];
            if (stroke.length < 2) continue;

            const shouldLink = continuousPath && penDown && lastPos !== null && canLinkPenDown(lastPos, stroke[0]);
            if (shouldLink) {
                for (let k = 0; k < stroke.length; k++) rawCommands.push(stroke[k]);
            } else {
                if (penDown) {
                    rawCommands.push('p0');
                    penDown = false;
                }
                rawCommands.push(stroke[0], 'p1');
                penDown = true;
                for (let k = 1; k < stroke.length; k++) rawCommands.push(stroke[k]);
            }
            lastPos = stroke[stroke.length - 1];
        }
        rawCommands.push('p0');

        const dedupedBody = dedupeCommands(trimCommands(rawCommands));
        const deduped: Command[] = [...dedupedBody];
        deduped.unshift(`h${heightMm}`);
        const distances = measureDistance(deduped);
        const totalDistance = +distances.totalDistance.toFixed(1);
        deduped.unshift(`d${totalDistance}`);
        const commands = deduped.map((c) => (typeof c === 'string' ? c : `${c.x} ${c.y}`));
        const bytes = hasPaperMode
            ? translatedCommandByteSize(dedupedBody, paperOffsetX, paperOffsetY, paperCanvasWidth, paperCanvasHeight)
            : commandByteSize(commands);

        return {
            gen: {
                commands,
                distance: totalDistance,
                drawDistance: +distances.drawDistance.toFixed(1),
                penLiftCount: distances.penLiftCount,
                commandBytes: bytes,
                byteLimited: false,
                exceedsByteLimit: bytes > maxBytes,
            },
            usedHMin: lut.minHalfWaveMm,
        };
    };

    // Always render unconstrained first so renders that already fit maxBytes are never degraded.
    let pass = runPass(baseS, 0);
    if (pass.gen.commandBytes <= maxBytes) {
        return pass.gen;
    }

    // Over budget: iteratively widen pitch floor (and lineSpacing only if pitch alone gets too sparse)
    // until serialized bytes fit cleanly inside maxBytes, or flag exceedsByteLimit honestly.
    let curS = baseS;
    let curFloor = pass.usedHMin;
    for (let attempt = 0; attempt < 5 && pass.gen.commandBytes > maxBytes; attempt++) {
        const overshoot = pass.gen.commandBytes / Math.max(1024, maxBytes * 0.95);
        const factor = Math.max(1.10, overshoot * 1.04);
        const maxPitchForSpacing = Math.max(curFloor * 1.25, curS * 1.4);
        let nextFloor = pass.usedHMin * factor;
        let nextS = curS;
        if (nextFloor > maxPitchForSpacing) {
            const sqrtF = Math.sqrt(factor);
            nextS = Math.min(40, Math.max(curS * 1.12, curS * sqrtF));
            nextFloor = pass.usedHMin * sqrtF;
        }
        curS = nextS;
        curFloor = nextFloor;
        pass = runPass(curS, curFloor);
    }

    return {
        ...pass.gen,
        byteLimited: true,
        exceedsByteLimit: pass.gen.commandBytes > maxBytes,
    };
}

function orderScanlineIslands(
    lines: { x: number; y: number }[][][],
    start: { x: number; y: number },
): { x: number; y: number }[][] {
    const remaining: { lineIdx: number; pts: { x: number; y: number }[] }[] = [];
    for (let li = 0; li < lines.length; li++) {
        for (const pts of lines[li]) {
            if (pts.length > 1) remaining.push({ lineIdx: li, pts });
        }
    }
    if (remaining.length === 0) return [];

    if (remaining.length === lines.length) {
        return remaining.map((item, idx) => (idx % 2 === 1 ? [...item.pts].reverse() : item.pts));
    }

    const byLine = new Map<number, { pts: { x: number; y: number }[]; used: boolean }[]>();
    for (const item of remaining) {
        let list = byLine.get(item.lineIdx);
        if (!list) {
            list = [];
            byLine.set(item.lineIdx, list);
        }
        list.push({ pts: item.pts, used: false });
    }

    const out: { x: number; y: number }[][] = [];
    let curPos = start;
    let curLine = -1;
    let remainingCount = remaining.length;

    const pickNearestInLine = (lineIdx: number, pos: { x: number; y: number }) => {
        const list = byLine.get(lineIdx);
        if (!list) return null;
        let bestDist = Infinity;
        let bestItem: { pts: { x: number; y: number }[]; used: boolean } | null = null;
        let bestRev = false;
        for (const item of list) {
            if (item.used) continue;
            const p0 = item.pts[0];
            const p1 = item.pts[item.pts.length - 1];
            const d0 = (p0.x - pos.x) ** 2 + (p0.y - pos.y) ** 2;
            if (d0 < bestDist) { bestDist = d0; bestItem = item; bestRev = false; }
            const d1 = (p1.x - pos.x) ** 2 + (p1.y - pos.y) ** 2;
            if (d1 < bestDist) { bestDist = d1; bestItem = item; bestRev = true; }
        }
        return bestItem ? { item: bestItem, rev: bestRev, dist2: bestDist } : null;
    };

    while (remainingCount > 0) {
        let chosen: { lineIdx: number; item: { pts: { x: number; y: number }[]; used: boolean }; rev: boolean } | null = null;
        if (curLine >= 0) {
            const nextCand = pickNearestInLine(curLine + 1, curPos);
            const sameCand = pickNearestInLine(curLine, curPos);
            if (nextCand && (!sameCand || nextCand.dist2 <= sameCand.dist2 * 1.5)) {
                chosen = { lineIdx: curLine + 1, item: nextCand.item, rev: nextCand.rev };
            } else if (sameCand && sameCand.dist2 < 1600) {
                chosen = { lineIdx: curLine, item: sameCand.item, rev: sameCand.rev };
            }
        }

        if (!chosen) {
            let bestDist = Infinity;
            for (const [li, list] of byLine) {
                for (const item of list) {
                    if (item.used) continue;
                    const p0 = item.pts[0];
                    const p1 = item.pts[item.pts.length - 1];
                    const d0 = (p0.x - curPos.x) ** 2 + (p0.y - curPos.y) ** 2;
                    if (d0 < bestDist) { bestDist = d0; chosen = { lineIdx: li, item, rev: false }; }
                    const d1 = (p1.x - curPos.x) ** 2 + (p1.y - curPos.y) ** 2;
                    if (d1 < bestDist) { bestDist = d1; chosen = { lineIdx: li, item, rev: true }; }
                }
            }
        }

        if (!chosen) break;
        chosen.item.used = true;
        remainingCount--;
        const stroke = chosen.rev ? [...chosen.item.pts].reverse() : chosen.item.pts;
        out.push(stroke);
        curPos = stroke[stroke.length - 1];
        curLine = chosen.lineIdx;
    }

    return out;
}
