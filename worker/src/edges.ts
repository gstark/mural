import { RasterField } from './rasterField';
import { gaussianBlur, Point, sampleToneGrid, simplify, Stroke, strokeLength } from './strokes';

export type EdgeOptions = {
    style: 'edges';
    /** Gradient (darkness per mm) that starts an edge. Lower finds more edges. */
    edgeThreshold: number;
    /** Blur before edge detection (mm). Higher keeps only the large shapes. */
    edgeSmoothing: number;
    /** Shorter edges are dropped (mm) */
    minEdgeLength: number;
    /** Hatching under the edges, as in HatchOptions. 0 layers draws edges only. */
    spacing: number;
    layers: number;
    joinGap: number;
};

const MAX_GRID_PIXELS = 4_000_000;
const MAX_PX_PER_MM = 2;
const WEAK_PART = 0.5;        // an edge continues down to this part of the threshold
const SIMPLIFY_MM = 0.3;

/**
 * Canny edge detection on the darkness of the image: blur, gradient, thinning to the ridge of the
 * gradient, and hysteresis. Then each chain of edge pixels becomes a stroke.
 */
export function edgeStrokes(
    field: RasterField,
    widthMm: number,
    heightMm: number,
    options: Pick<EdgeOptions, 'edgeThreshold' | 'edgeSmoothing' | 'minEdgeLength'>,
): Stroke[] {
    const pxPerMm = Math.min(MAX_PX_PER_MM, Math.sqrt(MAX_GRID_PIXELS / (widthMm * heightMm)));
    const grid = sampleToneGrid(field, widthMm, heightMm, pxPerMm);
    const { w, h } = grid;
    const v = gaussianBlur(grid.dark, w, h, options.edgeSmoothing * pxPerMm);

    // Sobel gradient, in darkness per mm.
    const mag = new Float32Array(w * h);
    const dir = new Uint8Array(w * h);   // 0: horizontal gradient, 1: 45°, 2: vertical, 3: 135°
    const at = (x: number, y: number) => v[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const gx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1)) / 8;
            const gy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)) / 8;
            mag[y * w + x] = Math.hypot(gx, gy) * pxPerMm;
            let angle = Math.atan2(gy, gx) * 180 / Math.PI;
            if (angle < 0) angle += 180;
            dir[y * w + x] = angle < 22.5 || angle >= 157.5 ? 0 : angle < 67.5 ? 1 : angle < 112.5 ? 2 : 3;
        }
    }

    // Keep a pixel only where the gradient is highest across the edge.
    const offsets = [[1, 0], [1, 1], [0, 1], [-1, 1]];
    const ridge = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            const [ox, oy] = offsets[dir[i]];
            if (mag[i] >= mag[(y + oy) * w + x + ox] && mag[i] >= mag[(y - oy) * w + x - ox]) ridge[i] = mag[i];
        }
    }

    // Hysteresis: strong pixels start an edge, weak pixels next to it continue it.
    const high = options.edgeThreshold, low = high * WEAK_PART;
    const edge = new Uint8Array(w * h);
    const stack: number[] = [];
    for (let i = 0; i < w * h; i++) if (ridge[i] >= high) { edge[i] = 1; stack.push(i); }
    while (stack.length > 0) {
        const i = stack.pop()!;
        const x = i % w, y = (i - x) / w;
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx, yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
                const j = yy * w + xx;
                if (!edge[j] && ridge[j] >= low) { edge[j] = 1; stack.push(j); }
            }
        }
    }

    const chains = traceChains(edge, w, h);
    const toMm = (i: number): Point => {
        const x = i % w, y = (i - x) / w;
        return { x: (x + 0.5) / pxPerMm, y: (y + 0.5) / pxPerMm };
    };
    return chains
        .map((c) => simplify(c.map(toMm), SIMPLIFY_MM))
        .filter((s) => s.length > 1 && strokeLength(s) >= options.minEdgeLength);
}

// Side neighbours first, so a chain follows a straight edge and not its diagonal corners.
const NEIGHBOURS = [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];

/** Follows the 1-pixel-wide edges into chains of pixel indexes. Ends are traced first, then loops. */
export function traceChains(edge: Uint8Array, w: number, h: number): number[][] {
    const used = new Uint8Array(w * h);
    const neighbours = (i: number): number[] => {
        const x = i % w, y = (i - x) / w;
        const out: number[] = [];
        for (const [dx, dy] of NEIGHBOURS) {
            const xx = x + dx, yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < w && yy < h && edge[yy * w + xx]) out.push(yy * w + xx);
        }
        return out;
    };
    const follow = (start: number): number[] => {
        const chain = [start];
        used[start] = 1;
        let at = start;
        for (;;) {
            const next = neighbours(at).find((j) => !used[j]);
            if (next === undefined) break;
            used[next] = 1;
            chain.push(next);
            at = next;
        }
        return chain;
    };
    const chains: number[][] = [];
    for (let i = 0; i < w * h; i++) {
        if (edge[i] && !used[i] && neighbours(i).length === 1) chains.push(follow(i));
    }
    for (let i = 0; i < w * h; i++) {
        if (edge[i] && !used[i]) chains.push(follow(i));
    }
    return chains;
}
