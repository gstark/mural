// Pure TypeScript cubic Bezier fitting (Schneider's algorithm) and curve math shared by
// Copperplate Flow, InkSim commandRasterizer, timing, and SVG export.

export interface CurvePt {
    x: number;
    y: number;
}

export interface CubicSeg {
    kind: 'cubic';
    c1: CurvePt;
    c2: CurvePt;
    end: CurvePt;
}

export interface LineSeg {
    kind: 'line';
    end: CurvePt;
}

export type FittedSeg = CubicSeg | LineSeg;

// 5-point Gauss-Legendre quadrature on [0, 1] (matches src/cubiccurve.cpp).
const GL_X = [
    0.046910077030668004,
    0.23076534494715845,
    0.5,
    0.7692346550528415,
    0.9530899229693320,
];
const GL_W = [
    0.11846344252809454,
    0.23931433524968324,
    0.28444444444444444,
    0.23931433524968324,
    0.11846344252809454,
];

export function evalCubic(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): CurvePt {
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;
    const b0 = u2 * u;
    const b1 = 3 * u2 * t;
    const b2 = 3 * u * t2;
    const b3 = t2 * t;
    return {
        x: b0 * p0.x + b1 * c1.x + b2 * c2.x + b3 * p3.x,
        y: b0 * p0.y + b1 * c1.y + b2 * c2.y + b3 * p3.y,
    };
}

export function evalCubicD1(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): CurvePt {
    const u = 1 - t;
    const k0 = 3 * u * u;
    const k1 = 6 * u * t;
    const k2 = 3 * t * t;
    return {
        x: k0 * (c1.x - p0.x) + k1 * (c2.x - c1.x) + k2 * (p3.x - c2.x),
        y: k0 * (c1.y - p0.y) + k1 * (c2.y - c1.y) + k2 * (p3.y - c2.y),
    };
}

export function evalCubicD2(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): CurvePt {
    const u = 1 - t;
    return {
        x: 6 * u * (c2.x - 2 * c1.x + p0.x) + 6 * t * (p3.x - 2 * c2.x + c1.x),
        y: 6 * u * (c2.y - 2 * c1.y + p0.y) + 6 * t * (p3.y - 2 * c2.y + c1.y),
    };
}

export function cubicStartTangent(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt): CurvePt {
    const eps = 1e-9;
    let dx = c1.x - p0.x;
    let dy = c1.y - p0.y;
    if (dx * dx + dy * dy > eps) return { x: dx, y: dy };
    dx = c2.x - p0.x;
    dy = c2.y - p0.y;
    if (dx * dx + dy * dy > eps) return { x: dx, y: dy };
    return { x: p3.x - p0.x, y: p3.y - p0.y };
}

export function cubicEndTangent(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt): CurvePt {
    const eps = 1e-9;
    let dx = p3.x - c2.x;
    let dy = p3.y - c2.y;
    if (dx * dx + dy * dy > eps) return { x: dx, y: dy };
    dx = p3.x - c1.x;
    dy = p3.y - c1.y;
    if (dx * dx + dy * dy > eps) return { x: dx, y: dy };
    return { x: p3.x - p0.x, y: p3.y - p0.y };
}

export function cubicCurvature(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): number {
    const d1 = evalCubicD1(p0, c1, c2, p3, t);
    const s2 = d1.x * d1.x + d1.y * d1.y;
    if (s2 < 1e-12) return 0;
    const d2 = evalCubicD2(p0, c1, c2, p3, t);
    return Math.abs(d1.x * d2.y - d1.y * d2.x) / (s2 * Math.sqrt(s2));
}

export function cubicSpanLength(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t0: number, t1: number): number {
    const dt = t1 - t0;
    let sum = 0;
    for (let i = 0; i < 5; i++) {
        const d = evalCubicD1(p0, c1, c2, p3, t0 + dt * GL_X[i]);
        sum += GL_W[i] * Math.hypot(d.x, d.y);
    }
    return sum * dt;
}

export function cubicArcLength(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt): number {
    let total = 0;
    for (let i = 0; i < 4; i++) {
        total += cubicSpanLength(p0, c1, c2, p3, i * 0.25, (i + 1) * 0.25);
    }
    return total;
}

/**
 * Parses a "c x1 y1 x2 y2 x3 y3" command line, returning null if malformed.
 */
export function parseCurveCommand(line: string): { c1: CurvePt; c2: CurvePt; end: CurvePt } | null {
    if (line.length < 13 || line.charCodeAt(0) !== 99 || line.charCodeAt(1) !== 32) return null; // 'c '
    const parts = line.slice(2).trim().split(/\s+/);
    if (parts.length !== 6) return null;
    const x1 = parseFloat(parts[0]);
    const y1 = parseFloat(parts[1]);
    const x2 = parseFloat(parts[2]);
    const y2 = parseFloat(parts[3]);
    const x3 = parseFloat(parts[4]);
    const y3 = parseFloat(parts[5]);
    if (
        !Number.isFinite(x1) || !Number.isFinite(y1) ||
        !Number.isFinite(x2) || !Number.isFinite(y2) ||
        !Number.isFinite(x3) || !Number.isFinite(y3)
    ) {
        return null;
    }
    return { c1: { x: x1, y: y1 }, c2: { x: x2, y: y2 }, end: { x: x3, y: y3 } };
}

/**
 * Adaptively flattens a cubic Bezier via De Casteljau subdivision until control-point deviation
 * from the chord is <= flatnessMm. Returns endpoints excluding p0 and including p3.
 */
export function flattenCubicAdaptive(
    p0: CurvePt,
    c1: CurvePt,
    c2: CurvePt,
    p3: CurvePt,
    flatnessMm = 0.12,
    maxDepth = 8,
): CurvePt[] {
    const out: CurvePt[] = [];
    const tolSq = 16 * flatnessMm * flatnessMm;

    const subdivide = (
        x0: number, y0: number,
        x1: number, y1: number,
        x2: number, y2: number,
        x3: number, y3: number,
        depth: number,
    ) => {
        // Exact cubic flatness bound: max(|3*c1 - 2*p0 - p3|, |3*c2 - p0 - 2*p3|) <= 4 * tol.
        const ux = 3 * x1 - 2 * x0 - x3;
        const uy = 3 * y1 - 2 * y0 - y3;
        const vx = 3 * x2 - x0 - 2 * x3;
        const vy = 3 * y2 - y0 - 2 * y3;
        if (depth >= maxDepth || Math.max(ux * ux + uy * uy, vx * vx + vy * vy) <= tolSq) {
            out.push({ x: x3, y: y3 });
            return;
        }
        const x01 = 0.5 * (x0 + x1), y01 = 0.5 * (y0 + y1);
        const x12 = 0.5 * (x1 + x2), y12 = 0.5 * (y1 + y2);
        const x23 = 0.5 * (x2 + x3), y23 = 0.5 * (y2 + y3);
        const x012 = 0.5 * (x01 + x12), y012 = 0.5 * (y01 + y12);
        const x123 = 0.5 * (x12 + x23), y123 = 0.5 * (y12 + y23);
        const xm = 0.5 * (x012 + x123), ym = 0.5 * (y012 + y123);
        subdivide(x0, y0, x01, y01, x012, y012, xm, ym, depth + 1);
        subdivide(xm, ym, x123, y123, x23, y23, x3, y3, depth + 1);
    };

    subdivide(p0.x, p0.y, c1.x, c1.y, c2.x, c2.y, p3.x, p3.y, 0);
    return out;
}

// ---------------------------------------------------------------------------
// Schneider's Cubic Bezier Curve Fitting
// ---------------------------------------------------------------------------

function unitVec(dx: number, dy: number): CurvePt {
    const l = Math.hypot(dx, dy);
    return l > 1e-12 ? { x: dx / l, y: dy / l } : { x: 0, y: 0 };
}

function chordLengthParameterize(pts: CurvePt[], first: number, last: number): Float64Array {
    const n = last - first + 1;
    const u = new Float64Array(n);
    for (let i = 1; i < n; i++) {
        u[i] = u[i - 1] + Math.hypot(
            pts[first + i].x - pts[first + i - 1].x,
            pts[first + i].y - pts[first + i - 1].y,
        );
    }
    const total = u[n - 1];
    if (total > 1e-12) {
        const inv = 1 / total;
        for (let i = 1; i < n; i++) u[i] *= inv;
    }
    u[n - 1] = 1;
    return u;
}

interface RawCubic {
    p0: CurvePt;
    c1: CurvePt;
    c2: CurvePt;
    p3: CurvePt;
    first: number;
    last: number;
}

function generateBezier(
    pts: CurvePt[],
    first: number,
    last: number,
    u: Float64Array,
    tHat1: CurvePt,
    tHat2: CurvePt,
): RawCubic {
    const p0 = pts[first];
    const p3 = pts[last];
    const n = last - first + 1;

    let c00 = 0, c01 = 0, c11 = 0;
    let x0 = 0, x1 = 0;

    for (let i = 0; i < n; i++) {
        const t = u[i];
        const mt = 1 - t;
        const b0 = mt * mt * mt;
        const b1 = 3 * mt * mt * t;
        const b2 = 3 * mt * t * t;
        const b3 = t * t * t;

        const a1x = tHat1.x * b1;
        const a1y = tHat1.y * b1;
        const a2x = tHat2.x * b2;
        const a2y = tHat2.y * b2;

        c00 += a1x * a1x + a1y * a1y;
        c01 += a1x * a2x + a1y * a2y;
        c11 += a2x * a2x + a2y * a2y;

        const pt = pts[first + i];
        const b01 = b0 + b1;
        const b23 = b2 + b3;
        const tx = pt.x - (p0.x * b01 + p3.x * b23);
        const ty = pt.y - (p0.y * b01 + p3.y * b23);

        x0 += a1x * tx + a1y * ty;
        x1 += a2x * tx + a2y * ty;
    }

    const det = c00 * c11 - c01 * c01;
    let alphaL = 0;
    let alphaR = 0;
    if (Math.abs(det) > 1e-12) {
        alphaL = (x0 * c11 - x1 * c01) / det;
        alphaR = (c00 * x1 - c01 * x0) / det;
    }

    const chord = Math.hypot(p3.x - p0.x, p3.y - p0.y);
    const eps = 1e-6 * chord;
    // Reject negative or wildly oversized handles that could form cusps or loops.
    const maxHandle = Math.max(chord * 1.35, 1.0);
    if (alphaL < eps || alphaR < eps || alphaL > maxHandle || alphaR > maxHandle) {
        const d = chord / 3;
        return {
            p0,
            c1: { x: p0.x + tHat1.x * d, y: p0.y + tHat1.y * d },
            c2: { x: p3.x + tHat2.x * d, y: p3.y + tHat2.y * d },
            p3,
            first,
            last,
        };
    }

    return {
        p0,
        c1: { x: p0.x + tHat1.x * alphaL, y: p0.y + tHat1.y * alphaL },
        c2: { x: p3.x + tHat2.x * alphaR, y: p3.y + tHat2.y * alphaR },
        p3,
        first,
        last,
    };
}

function reparameterize(pts: CurvePt[], first: number, last: number, u: Float64Array, bez: RawCubic): Float64Array {
    const n = last - first + 1;
    const out = new Float64Array(n);
    out[0] = 0;
    out[n - 1] = 1;
    for (let i = 1; i < n - 1; i++) {
        const t = u[i];
        const q = evalCubic(bez.p0, bez.c1, bez.c2, bez.p3, t);
        const q1 = evalCubicD1(bez.p0, bez.c1, bez.c2, bez.p3, t);
        const q2 = evalCubicD2(bez.p0, bez.c1, bez.c2, bez.p3, t);
        const dx = q.x - pts[first + i].x;
        const dy = q.y - pts[first + i].y;
        const num = dx * q1.x + dy * q1.y;
        const den = q1.x * q1.x + q1.y * q1.y + dx * q2.x + dy * q2.y;
        let nt = Math.abs(den) > 1e-12 ? t - num / den : t;
        if (!(nt >= 0 && nt <= 1)) nt = t;
        out[i] = nt;
    }
    return out;
}

function computeMaxError(
    pts: CurvePt[],
    first: number,
    last: number,
    u: Float64Array,
    bez: RawCubic,
): { maxDistSq: number; splitPoint: number } {
    let maxDistSq = 0;
    let splitPoint = Math.floor((first + last) / 2);
    for (let i = first + 1; i < last; i++) {
        const q = evalCubic(bez.p0, bez.c1, bez.c2, bez.p3, u[i - first]);
        const dx = q.x - pts[i].x;
        const dy = q.y - pts[i].y;
        const d2 = dx * dx + dy * dy;
        if (d2 >= maxDistSq) {
            maxDistSq = d2;
            splitPoint = i;
        }
    }
    return { maxDistSq, splitPoint };
}

function fitCubicRecursive(
    pts: CurvePt[],
    first: number,
    last: number,
    tHat1: CurvePt,
    tHat2: CurvePt,
    errorSq: number,
    out: RawCubic[],
) {
    const nPts = last - first + 1;
    if (nPts === 2) {
        const p0 = pts[first];
        const p3 = pts[last];
        const d = Math.hypot(p3.x - p0.x, p3.y - p0.y) / 3;
        out.push({
            p0,
            c1: { x: p0.x + tHat1.x * d, y: p0.y + tHat1.y * d },
            c2: { x: p3.x + tHat2.x * d, y: p3.y + tHat2.y * d },
            p3,
            first,
            last,
        });
        return;
    }

    let u = chordLengthParameterize(pts, first, last);
    let bez = generateBezier(pts, first, last, u, tHat1, tHat2);
    let { maxDistSq, splitPoint } = computeMaxError(pts, first, last, u, bez);

    if (maxDistSq < errorSq) {
        out.push(bez);
        return;
    }

    // Reparameterize via Newton-Raphson before splitting: initial chord-length u can be off
    // tangentially by ~0.5-1 mm on sweeping curves even when the geometric fit is tight.
    const iterLimitSq = Math.max(errorSq * 16, 4.0);
    if (maxDistSq < iterLimitSq) {
        for (let iter = 0; iter < 4; iter++) {
            u = reparameterize(pts, first, last, u, bez);
            bez = generateBezier(pts, first, last, u, tHat1, tHat2);
            const err = computeMaxError(pts, first, last, u, bez);
            maxDistSq = err.maxDistSq;
            splitPoint = err.splitPoint;
            if (maxDistSq < errorSq) {
                out.push(bez);
                return;
            }
        }
    }

    // Split at point of maximum error with a shared C1 center tangent.
    const v1x = pts[splitPoint - 1].x - pts[splitPoint].x;
    const v1y = pts[splitPoint - 1].y - pts[splitPoint].y;
    const v2x = pts[splitPoint].x - pts[splitPoint + 1].x;
    const v2y = pts[splitPoint].y - pts[splitPoint + 1].y;
    let tCenter = unitVec(v1x + v2x, v1y + v2y);
    if (tCenter.x === 0 && tCenter.y === 0) {
        tCenter = unitVec(pts[splitPoint - 1].x - pts[splitPoint + 1].x, pts[splitPoint - 1].y - pts[splitPoint + 1].y);
    }
    fitCubicRecursive(pts, first, splitPoint, tHat1, tCenter, errorSq, out);
    fitCubicRecursive(pts, splitPoint, last, { x: -tCenter.x, y: -tCenter.y }, tHat2, errorSq, out);
}

function isNearlyStraight(bez: RawCubic, straightTolMm: number): boolean {
    const dx = bez.p3.x - bez.p0.x;
    const dy = bez.p3.y - bez.p0.y;
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-6) return true;
    const ux = dx / chord;
    const uy = dy / chord;
    // Check perpendicular deviation and make sure control points project inside [0, chord].
    const p1x = bez.c1.x - bez.p0.x, p1y = bez.c1.y - bez.p0.y;
    const p2x = bez.c2.x - bez.p0.x, p2y = bez.c2.y - bez.p0.y;
    const perp1 = Math.abs(p1x * uy - p1y * ux);
    const perp2 = Math.abs(p2x * uy - p2y * ux);
    const proj1 = p1x * ux + p1y * uy;
    const proj2 = p2x * ux + p2y * uy;
    return perp1 <= straightTolMm && perp2 <= straightTolMm &&
        proj1 >= -straightTolMm && proj1 <= chord + straightTolMm &&
        proj2 >= -straightTolMm && proj2 <= chord + straightTolMm;
}

function rdpSlice(pts: CurvePt[], first: number, last: number, tol: number): CurvePt[] {
    const n = last - first + 1;
    if (n <= 2) return [pts[first], pts[last]];
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;
    const stack: [number, number][] = [[0, n - 1]];
    while (stack.length > 0) {
        const [a, b] = stack.pop()!;
        const ax = pts[first + a].x;
        const ay = pts[first + a].y;
        const dx = pts[first + b].x - ax;
        const dy = pts[first + b].y - ay;
        const len = Math.hypot(dx, dy);
        let worst = -1;
        let worstIdx = -1;
        for (let i = a + 1; i < b; i++) {
            const p = pts[first + i];
            const d = len < 1e-9
                ? Math.hypot(p.x - ax, p.y - ay)
                : Math.abs(dy * (p.x - ax) - dx * (p.y - ay)) / len;
            if (d > worst) {
                worst = d;
                worstIdx = i;
            }
        }
        if (worst > tol && worstIdx !== -1) {
            keep[worstIdx] = 1;
            stack.push([a, worstIdx], [worstIdx, b]);
        }
    }
    const out: CurvePt[] = [];
    for (let i = 0; i < n; i++) {
        if (keep[i]) out.push(pts[first + i]);
    }
    return out;
}

/**
 * Fits a streamline polyline into a compact sequence of C1 cubic Beziers and straight lines.
 * Sharp corners (> cornerDeg) split the fit cleanly; nearly straight spans or spans that
 * simplify to 1-2 line segments stay as compact line moves so file size stays smaller than
 * polylines while long sweeping curves stay smooth.
 */
export function fitStrokeToSegments(
    pts: CurvePt[],
    maxErrMm: number,
    options?: {
        cornerDeg?: number;
        straightTolMm?: number;
        bounds?: { minX: number; minY: number; maxX: number; maxY: number };
    },
): FittedSeg[] {
    if (pts.length < 2) return [];
    const cornerCos = Math.cos(((options?.cornerDeg ?? 35) * Math.PI) / 180);
    const straightTol = options?.straightTolMm ?? Math.min(0.08, maxErrMm * 0.6);
    const bounds = options?.bounds;

    // Split into smooth runs at sharp corners.
    const runs: CurvePt[][] = [];
    let curRun: CurvePt[] = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
        curRun.push(pts[i]);
        const u = unitVec(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        const v = unitVec(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
        if (u.x * v.x + u.y * v.y < cornerCos) {
            runs.push(curRun);
            curRun = [pts[i]];
        }
    }
    curRun.push(pts[pts.length - 1]);
    runs.push(curRun);

    const out: FittedSeg[] = [];
    const errSq = maxErrMm * maxErrMm;

    const clampBounds = (p: CurvePt): CurvePt => {
        if (!bounds) return p;
        return {
            x: Math.max(bounds.minX, Math.min(bounds.maxX, p.x)),
            y: Math.max(bounds.minY, Math.min(bounds.maxY, p.y)),
        };
    };

    for (const run of runs) {
        if (run.length <= 3) {
            const simp = rdpSlice(run, 0, run.length - 1, maxErrMm);
            for (let i = 1; i < simp.length; i++) {
                out.push({ kind: 'line', end: clampBounds(simp[i]) });
            }
            continue;
        }
        const tHat1 = unitVec(run[1].x - run[0].x, run[1].y - run[0].y);
        const tHat2 = unitVec(run[run.length - 2].x - run[run.length - 1].x, run[run.length - 2].y - run[run.length - 1].y);
        const fitted: RawCubic[] = [];
        fitCubicRecursive(run, 0, run.length - 1, tHat1, tHat2, errSq, fitted);

        for (const bez of fitted) {
            if (isNearlyStraight(bez, straightTol)) {
                out.push({ kind: 'line', end: clampBounds(bez.p3) });
                continue;
            }
            // Only emit a 6-coordinate cubic when it replaces >= 3 RDP chords (or curves beyond 2 chords).
            // Shorter 1-2 chord spans are smaller in bytes as plain line moves.
            const rdp = rdpSlice(run, bez.first, bez.last, maxErrMm);
            if (rdp.length <= 3) {
                for (let k = 1; k < rdp.length; k++) {
                    out.push({ kind: 'line', end: clampBounds(rdp[k]) });
                }
                continue;
            }
            // Keep control points inside canvas bounds so the convex hull guarantees valid firmware coordinates.
            out.push({
                kind: 'cubic',
                c1: clampBounds(bez.c1),
                c2: clampBounds(bez.c2),
                end: clampBounds(bez.p3),
            });
        }
    }

    return out;
}
