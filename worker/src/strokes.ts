import { Command, updateStatusFn } from './types';
import { trimCommands } from './trimmer';
import { dedupeCommands } from './deduplicator';
import { measureDistance } from './measurer';
import { renderCommandsToSvgJson } from './toSvgJson';
import { RasterField } from './rasterField';
import type { PrintScoreBreakdown } from './printScore';
import type { PenSpec } from './penModel';
import { mergeJoinableStrokes, optimizeOrientedOrder, OrientedItem } from './travelOptimizer';

export type Point = { x: number; y: number };
/** One pen-down polyline, in mm. */
export type Stroke = Point[];

export type RenderLayerRole = 'wash' | 'color' | 'shadow' | 'detail' | 'accent' | 'mono';

/** One single-pen pass within a multi-pen/color drawing. */
export type RenderLayer = {
    id: string;
    passIndex: number;
    pen: PenSpec;
    role: RenderLayerRole;
    commands: string[];
    distance: number;
    drawDistance: number;
    penLiftCount: number;
    commandBytes: number;
    strokeCount: number;
    exceedsByteLimit: boolean;
};

export type RenderOutput = {
    commands: string[];
    svgJson: string;
    distance: number;
    drawDistance: number;
    penLiftCount: number;
    /** Optional ordered per-pen layers for multi-color / mixed-tip drawings. */
    layers?: RenderLayer[];
    /** Zig-zag / Copperplate: composite perceptual error, 0 (equal) to 1 (see printScore.ts). */
    toneError?: number;
    /** Zig-zag / Copperplate: detailed multi-scale perceptual score breakdown. */
    scoreBreakdown?: PrintScoreBreakdown;
    /** Exact serialized byte size of commands.join('\n'). */
    commandBytes?: number;
    /** True when the byte budget forced a wider half-wave floor. */
    byteLimited?: boolean;
    /** True when the output still exceeds the storage byte budget after retries. */
    exceedsByteLimit?: boolean;
};

// A source pixel at or below this darkness is background (see WHITE_DARKNESS in zigzag.ts).
export const WHITE_DARKNESS = 0.06;

/** Rounds, removes duplicates, adds the height and distance headers, and makes the preview. */
export function finishCommands(
    rawCommands: Command[],
    widthMm: number,
    heightMm: number,
    updateStatus: updateStatusFn,
): RenderOutput {
    const deduped = dedupeCommands(trimCommands(rawCommands));
    deduped.unshift(`h${heightMm}`);
    const distances = measureDistance(deduped);
    const totalDistance = +distances.totalDistance.toFixed(1);
    deduped.unshift(`d${totalDistance}`);
    const commands = deduped.map((c) => (typeof c === 'string' ? c : `${c.x} ${c.y}`));
    return {
        commands,
        svgJson: renderCommandsToSvgJson(commands, widthMm, heightMm, updateStatus),
        distance: totalDistance,
        drawDistance: +distances.drawDistance.toFixed(1),
        penLiftCount: distances.penLiftCount,
    };
}

export interface OrderStrokesOptions {
    returnToHome?: boolean;
    canJoin?: (a: Point, b: Point) => boolean;
    maxJoinDist?: number;
}

/**
 * Orders strokes to minimize pen-up travel distance (and pen lifts when `canJoin` is provided),
 * reversing strokes whenever that shortens the path.
 */
export function orderStrokes(strokes: Stroke[], start: Point, options?: OrderStrokesOptions): Stroke[] {
    const valid = strokes.filter((s) => s.length > 1);
    if (valid.length <= 1) return valid;

    const canJoin = options?.canJoin;
    const maxJoinDist = options?.maxJoinDist ?? 0;
    const chains: Stroke[][] = canJoin && maxJoinDist > 0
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

    const { order, flipped } = optimizeOrientedOrder(items, start.x, start.y, {
        returnToHome: options?.returnToHome ?? false,
        canJoin,
        maxJoinDist,
        liftPenaltyMm: 28,
    });

    const out: Stroke[] = [];
    for (let k = 0; k < order.length; k++) {
        const ch = chains[order[k]];
        if (flipped[k]) {
            for (let s = ch.length - 1; s >= 0; s--) {
                out.push([...ch[s]].reverse());
            }
        } else {
            for (let s = 0; s < ch.length; s++) {
                out.push(ch[s]);
            }
        }
    }
    return out;
}

/**
 * Turns ordered strokes into commands. The pen stays down from one stroke to the next when the
 * gap is at most `joinMm` and `canJoin` accepts it. Each saved lift is one less servo cycle.
 */
export function strokesToCommands(
    strokes: Stroke[],
    home: Point,
    joinMm: number,
    canJoin: (a: Point, b: Point) => boolean = () => true,
): Command[] {
    const commands: Command[] = ['p0', { x: home.x, y: home.y }];
    let last: Point | null = null;
    for (const s of strokes) {
        if (s.length < 2) continue;
        const join = last !== null
            && Math.hypot(s[0].x - last.x, s[0].y - last.y) <= joinMm
            && canJoin(last, s[0]);
        if (!join) {
            if (last !== null) commands.push('p0');
            commands.push({ x: s[0].x, y: s[0].y }, 'p1');
        } else {
            commands.push({ x: s[0].x, y: s[0].y });
        }
        for (let i = 1; i < s.length; i++) commands.push({ x: s[i].x, y: s[i].y });
        last = s[s.length - 1];
    }
    commands.push('p0');
    return commands;
}

/** True where the pen must not draw: transparent pixels and nearly white source pixels. */
export function isBackground(field: RasterField, xMm: number, yMm: number, footprintMm = 1): boolean {
    return field.alphaAt(xMm, yMm) < 128 || field.sourceDarknessAt(xMm, yMm, footprintMm) <= WHITE_DARKNESS;
}

/** True when the straight move from a to b stays off the background, tested every 1 mm. */
export function crossesOnlyInk(field: RasterField, a: Point, b: Point): boolean {
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y)));
    for (let i = 1; i < n; i++) {
        const t = i / n;
        if (isBackground(field, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)) return false;
    }
    return true;
}

/** A darkness image on a regular grid. Pixel (i, j) covers mm [i, i+1) / pxPerMm. */
export type ToneGrid = { w: number; h: number; pxPerMm: number; dark: Float32Array };

export function sampleToneGrid(field: RasterField, widthMm: number, heightMm: number, pxPerMm: number): ToneGrid {
    const w = Math.max(1, Math.round(widthMm * pxPerMm));
    const h = Math.max(1, Math.round(heightMm * pxPerMm));
    const dark = new Float32Array(w * h);
    const size = 1 / pxPerMm;
    for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
            dark[j * w + i] = field.darknessAt((i + 0.5) * size, (j + 0.5) * size, size);
        }
    }
    return { w, h, pxPerMm, dark };
}

/** Separable Gaussian blur, sigma in pixels. Edges repeat the border pixel. */
export function gaussianBlur(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
    if (sigma <= 0) return src.slice();
    const r = Math.ceil(sigma * 3);
    const kernel = new Float32Array(2 * r + 1);
    let sum = 0;
    for (let k = -r; k <= r; k++) { kernel[k + r] = Math.exp(-(k * k) / (2 * sigma * sigma)); sum += kernel[k + r]; }
    for (let k = 0; k < kernel.length; k++) kernel[k] /= sum;
    const tmp = new Float32Array(w * h);
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let v = 0;
            for (let k = -r; k <= r; k++) v += kernel[k + r] * src[y * w + Math.min(w - 1, Math.max(0, x + k))];
            tmp[y * w + x] = v;
        }
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let v = 0;
            for (let k = -r; k <= r; k++) v += kernel[k + r] * tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x];
            out[y * w + x] = v;
        }
    }
    return out;
}

/** Ramer-Douglas-Peucker. Keeps the end points. */
export function simplify(points: Point[], tolerance: number): Point[] {
    if (points.length < 3) return points;
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack: [number, number][] = [[0, points.length - 1]];
    while (stack.length > 0) {
        const [a, b] = stack.pop()!;
        const pa = points[a], pb = points[b];
        const dx = pb.x - pa.x, dy = pb.y - pa.y;
        const len = Math.hypot(dx, dy);
        let worst = -1, worstIndex = -1;
        for (let i = a + 1; i < b; i++) {
            const p = points[i];
            const d = len === 0
                ? Math.hypot(p.x - pa.x, p.y - pa.y)
                : Math.abs(dy * (p.x - pa.x) - dx * (p.y - pa.y)) / len;
            if (d > worst) { worst = d; worstIndex = i; }
        }
        if (worst > tolerance) {
            keep[worstIndex] = 1;
            stack.push([a, worstIndex], [worstIndex, b]);
        }
    }
    return points.filter((_, i) => keep[i] === 1);
}

export function strokeLength(s: Stroke): number {
    let len = 0;
    for (let i = 1; i < s.length; i++) len += Math.hypot(s[i].x - s[i - 1].x, s[i].y - s[i - 1].y);
    return len;
}
