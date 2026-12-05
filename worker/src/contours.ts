import { RasterField } from './rasterField';
import { gaussianBlur, Point, sampleToneGrid, simplify, Stroke, strokeLength } from './strokes';

export type ContourOptions = {
    style: 'contours';
    /** Number of darkness levels, evenly spaced between white and black */
    levels: number;
    /** Blur before the contours (mm). Higher gives smoother, fewer lines. */
    smoothing: number;
    /** Shorter contours are dropped (mm) */
    minLength: number;
};

const MAX_GRID_PIXELS = 2_000_000;
const MAX_PX_PER_MM = 1;
const SIMPLIFY_MM = 0.3;

// Marching squares edges of a cell: 0 top, 1 right, 2 bottom, 3 left.
// Index bits: 8 top-left, 4 top-right, 2 bottom-right, 1 bottom-left (set = above the level).
// Saddles 5 and 10 are solved with the cell middle, below.
const SEGMENTS: Record<number, [number, number][]> = {
    1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[0, 1]], 6: [[0, 2]], 7: [[3, 0]],
    8: [[3, 0]], 9: [[0, 2]], 11: [[0, 1]], 12: [[3, 1]], 13: [[2, 1]], 14: [[3, 2]],
};

/**
 * Lines of equal darkness, like the lines on a topographic map. The grid has a white border, so
 * every contour closes, and a subject that touches the canvas edge gets an outline there too.
 */
export function contourStrokes(
    field: RasterField,
    widthMm: number,
    heightMm: number,
    options: ContourOptions,
    onProgress: (fraction: number) => void = () => {},
): Stroke[] {
    const pxPerMm = Math.min(MAX_PX_PER_MM, Math.sqrt(MAX_GRID_PIXELS / (widthMm * heightMm)));
    const grid = sampleToneGrid(field, widthMm, heightMm, pxPerMm);
    const blurred = gaussianBlur(grid.dark, grid.w, grid.h, options.smoothing * pxPerMm);
    const w = grid.w + 2, h = grid.h + 2;
    const v = new Float32Array(w * h);
    for (let y = 0; y < grid.h; y++) {
        for (let x = 0; x < grid.w; x++) v[(y + 1) * w + x + 1] = blurred[y * grid.w + x];
    }
    // Padded pixel (x, y) has its center at mm ((x - 0.5) / pxPerMm, (y - 0.5) / pxPerMm).
    const toMm = (x: number, y: number): Point => ({
        x: Math.max(0, Math.min(widthMm, (x - 0.5) / pxPerMm)),
        y: Math.max(0, Math.min(heightMm, (y - 0.5) / pxPerMm)),
    });

    const levels = Math.max(1, Math.round(options.levels));
    const strokes: Stroke[] = [];
    for (let l = 1; l <= levels; l++) {
        onProgress((l - 1) / levels);
        const level = l / (levels + 1);
        for (const chain of marchingSquares(v, w, h, level)) {
            const s = simplify(chain.map((p) => toMm(p.x, p.y)), SIMPLIFY_MM);
            if (s.length > 1 && strokeLength(s) >= options.minLength) strokes.push(s);
        }
    }
    return strokes;
}

/** Contours of `v` at `level`, in pixel units, chained into polylines. A closed one ends at its start. */
export function marchingSquares(v: Float32Array, w: number, h: number, level: number): Point[][] {
    // Each cell edge has one key. Horizontal edge (x, y) to (x+1, y): 2*(y*w+x). Vertical: +1.
    const edgeKey = (x: number, y: number, side: number): number => {
        if (side === 0) return 2 * (y * w + x);
        if (side === 2) return 2 * ((y + 1) * w + x);
        if (side === 3) return 2 * (y * w + x) + 1;
        return 2 * (y * w + x + 1) + 1;
    };
    const points = new Map<number, Point>();
    const crossing = (key: number): Point => {
        let p = points.get(key);
        if (!p) {
            const base = key >> 1;
            const x = base % w, y = (base - x) / w;
            const a = v[base];
            const b = key & 1 ? v[base + w] : v[base + 1];
            const t = b === a ? 0.5 : (level - a) / (b - a);
            p = key & 1 ? { x, y: y + t } : { x: x + t, y };
            points.set(key, p);
        }
        return p;
    };

    const segA: number[] = [], segB: number[] = [];
    const byKey = new Map<number, number[]>();
    const add = (a: number, b: number) => {
        const id = segA.length;
        segA.push(a); segB.push(b);
        for (const k of [a, b]) {
            const list = byKey.get(k);
            if (list) list.push(id); else byKey.set(k, [id]);
        }
    };
    for (let y = 0; y < h - 1; y++) {
        for (let x = 0; x < w - 1; x++) {
            const tl = v[y * w + x], tr = v[y * w + x + 1], br = v[(y + 1) * w + x + 1], bl = v[(y + 1) * w + x];
            const index = (tl > level ? 8 : 0) | (tr > level ? 4 : 0) | (br > level ? 2 : 0) | (bl > level ? 1 : 0);
            if (index === 0 || index === 15) continue;
            let segs = SEGMENTS[index];
            if (index === 5 || index === 10) {
                const middleHigh = (tl + tr + br + bl) / 4 > level;
                // With a high middle, the lines cut off the two low corners. Otherwise the two high corners.
                const cutTopLeftAndBottomRight = (index === 5) === middleHigh;
                segs = cutTopLeftAndBottomRight ? [[3, 0], [2, 1]] : [[0, 1], [3, 2]];
            }
            for (const [s0, s1] of segs) add(edgeKey(x, y, s0), edgeKey(x, y, s1));
        }
    }

    const used = new Uint8Array(segA.length);
    const chains: Point[][] = [];
    const extend = (keys: number[]) => {
        for (;;) {
            const end = keys[keys.length - 1];
            const next = (byKey.get(end) ?? []).find((id) => !used[id]);
            if (next === undefined) return;
            used[next] = 1;
            keys.push(segA[next] === end ? segB[next] : segA[next]);
        }
    };
    for (let id = 0; id < segA.length; id++) {
        if (used[id]) continue;
        used[id] = 1;
        const forward = [segA[id], segB[id]];
        extend(forward);
        const backward = [segA[id]];
        extend(backward);
        const keys = [...backward.slice(1).reverse(), ...forward];
        chains.push(keys.map(crossing));
    }
    return chains;
}
