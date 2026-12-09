import { Command, RequestTypes, updateStatusFn } from './types';
import { RESULT_STEP } from './toSvgJson';
import { finishCommands, Point, RenderOutput } from './strokes';

declare const importScripts: (url: string) => void;

type OneLineInstance = {
    setImage(data: Uint8Array): void;
    setOptions(json: string): void;
    /** progress(phase, fraction): the fraction is -1 when the phase cannot count its work. */
    setProgress(progress: (phase: string, fraction: number) => void): void;
    build(): boolean;
    getResult(): string;
    getError(): string;
    getWidth(): number;
    getHeight(): number;
    getLineDistance(): number;
    delete?(): void;
};

type OneLineModule = {
    OneLine: { new(): OneLineInstance };
};

let modulePromise: Promise<OneLineModule> | null = null;

function loadOneLine(): Promise<OneLineModule> {
    if (!modulePromise) {
        modulePromise = new Promise((resolve) => {
            (self as any).Module = {
                onRuntimeInitialized: () => resolve((self as any).Module as OneLineModule),
            };
            importScripts('./oneline.js');
        });
    }
    return modulePromise;
}

async function encodePng(imageData: ImageData): Promise<Uint8Array> {
    const src = new OffscreenCanvas(imageData.width, imageData.height);
    src.getContext('2d')!.putImageData(imageData, 0, 0);
    const bitmap = await createImageBitmap(src);

    const dst = new OffscreenCanvas(imageData.width, imageData.height);
    const dctx = dst.getContext('2d')!;
    dctx.fillStyle = 'white';
    dctx.fillRect(0, 0, imageData.width, imageData.height);
    dctx.drawImage(bitmap, 0, 0);

    const blob = await dst.convertToBlob({ type: 'image/png' });
    return new Uint8Array(await blob.arrayBuffer());
}

/** One SVG segment (`L` or flattened `C`) emitted by oneline, in oneline pixel space. */
export type PathSegment = {
    from: Point;
    to: Point;
    /** Flattened points after `from`, ending at `to`. */
    points: Point[];
};

// Thresholds for detecting oneline's `connectColors` bridges across blank space.
// In oneline's pixel space (lineWidth=2.0), normal stipple edges have p99 ~ 26–43 px even across
// full light-gray backgrounds, whereas bridges to disconnected regions or stray specks jump far
// past p99 across empty background.
const BRIDGE_MIN_PX = 90;
const BRIDGE_P99_MULTIPLIER = 2.5;
const EXTREME_BRIDGE_MIN_PX = 150;
const EXTREME_BRIDGE_P99_MULTIPLIER = 4;
const BRIDGE_BG_SAMPLES = 15;
const BRIDGE_BG_FRACTION = 0.7;
const BRIDGE_BG_MAX_CUTOFF = 240;
/** Disconnected runs shorter than this many segments are treated as stray specks and dropped when a larger component exists. */
const MIN_ISLAND_SEGMENTS = 4;
/** Two kept runs whose endpoints meet within this distance [mm] stay joined without a pen lift. */
const BRIDGE_JOIN_MM = 0.5;

// Flattens a cubic bezier (De Casteljau) into `steps` line segments, returning the
// intermediate + end points (the start point is the caller's responsibility).
function flattenCubic(
    p0: Point,
    p1: Point,
    p2: Point,
    p3: Point,
    steps: number,
): Point[] {
    const points: Point[] = [];
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const mt = 1 - t;
        const x = mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x;
        const y = mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y;
        points.push({ x, y });
    }
    return points;
}

// Parses the `<path d="M x y C x1,y1 x2,y2 x,y ...">` (or `M x y L x y ...`)
// emitted by oneline's outputSVG() into segments in oneline's pixel coordinate space.
export function parseSvgSegments(svg: string): PathSegment[] {
    const match = svg.match(/<path[^>]*\bd='([^']*)'/) ?? svg.match(/<path[^>]*\bd="([^"]*)"/);
    if (!match) return [];
    const d = match[1];

    const tokens = d.trim().split(/\s+/).filter(t => t.length > 0);
    const segments: PathSegment[] = [];
    let current: Point | null = null;
    let mode: 'M' | 'L' | 'C' | null = null;
    let i = 0;

    const readPoint = (): Point => {
        const tok = tokens[i++];
        const [xs, ys] = tok.split(',');
        return { x: parseFloat(xs), y: parseFloat(ys) };
    };

    while (i < tokens.length) {
        const tok = tokens[i];
        if (tok === 'M' || tok === 'L' || tok === 'C') {
            mode = tok;
            i++;
            continue;
        }
        if (mode === 'M') {
            const x = parseFloat(tokens[i++]);
            const y = parseFloat(tokens[i++]);
            current = { x, y };
        } else if (mode === 'L') {
            const x = parseFloat(tokens[i++]);
            const y = parseFloat(tokens[i++]);
            const end = { x, y };
            if (current) {
                segments.push({ from: current, to: end, points: [end] });
            }
            current = end;
        } else if (mode === 'C') {
            const c1 = readPoint();
            const c2 = readPoint();
            const end = readPoint();
            if (current) {
                segments.push({
                    from: current,
                    to: end,
                    points: flattenCubic(current, c1, c2, end, 10),
                });
            }
            current = end;
        } else {
            // Unexpected token before any mode letter; skip it defensively.
            i++;
        }
    }

    return segments;
}

/**
 * Samples the source image (composited over white, matching encodePng + oneline's invert option)
 * to tell whether an oneline pixel sits on blank/near-white background.
 */
export function createBlankPixelChecker(
    imageData: { width: number; height: number; data: Uint8ClampedArray },
    pxW: number,
    pxH: number,
    whiteCutoff: number,
    invert: boolean,
): (px: number, py: number) => boolean {
    const { width, height, data } = imageData;
    const bgCutoff = Math.min(whiteCutoff, BRIDGE_BG_MAX_CUTOFF);
    return (px: number, py: number): boolean => {
        if (width <= 0 || height <= 0 || pxW <= 0 || pxH <= 0) return false;
        const ix = Math.min(width - 1, Math.max(0, Math.floor((px / pxW) * width)));
        const iy = Math.min(height - 1, Math.max(0, Math.floor((py / pxH) * height)));
        const off = (iy * width + ix) * 4;
        const a = data[off + 3] / 255;
        const r = data[off] * a + 255 * (1 - a);
        const g = data[off + 1] * a + 255 * (1 - a);
        const b = data[off + 2] * a + 255 * (1 - a);
        const gray = 0.299 * r + 0.587 * g + 0.114 * b;
        const shade = invert ? 255 - gray : gray;
        return shade > bgCutoff;
    };
}

function crossesBlankBackground(
    from: Point,
    to: Point,
    isBlankPx: (x: number, y: number) => boolean,
): boolean {
    let blank = 0;
    for (let s = 0; s < BRIDGE_BG_SAMPLES; s++) {
        const t = 0.15 + (0.7 * s) / (BRIDGE_BG_SAMPLES - 1);
        if (isBlankPx(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t)) {
            blank++;
        }
    }
    return blank / BRIDGE_BG_SAMPLES >= BRIDGE_BG_FRACTION;
}

/**
 * Splits oneline's single path wherever `connectColors` jumped across blank space to join
 * disconnected regions or stray specks, and drops tiny isolated speck islands.
 */
export function splitBridgeJumps(
    segments: PathSegment[],
    isBlankPx: (x: number, y: number) => boolean,
): Point[][] {
    if (segments.length === 0) return [];

    const lengths = new Float64Array(segments.length);
    for (let i = 0; i < segments.length; i++) {
        const s = segments[i];
        lengths[i] = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y);
    }
    const sorted = lengths.slice().sort();
    const baseline = sorted.length < 20
        ? sorted[Math.floor(sorted.length / 2)]
        : sorted[Math.floor((sorted.length - 1) * 0.99)];

    const backgroundBridgePx = Math.max(BRIDGE_MIN_PX, baseline * BRIDGE_P99_MULTIPLIER);
    const extremeBridgePx = Math.max(EXTREME_BRIDGE_MIN_PX, baseline * EXTREME_BRIDGE_P99_MULTIPLIER);

    const runs: PathSegment[][] = [];
    let currentRun: PathSegment[] = [];

    for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const d = lengths[i];
        const isBridge = d > extremeBridgePx
            || (d > backgroundBridgePx && crossesBlankBackground(seg.from, seg.to, isBlankPx));

        if (isBridge) {
            if (currentRun.length > 0) {
                runs.push(currentRun);
                currentRun = [];
            }
            continue;
        }

        if (currentRun.length > 0) {
            const prev = currentRun[currentRun.length - 1].to;
            if (prev.x !== seg.from.x || prev.y !== seg.from.y) {
                runs.push(currentRun);
                currentRun = [];
            }
        }
        currentRun.push(seg);
    }
    if (currentRun.length > 0) {
        runs.push(currentRun);
    }

    if (runs.length === 0) return [];

    const hasSubstantialRun = runs.some(r => r.length >= MIN_ISLAND_SEGMENTS);
    let keptRuns: PathSegment[][];
    if (hasSubstantialRun) {
        keptRuns = runs.filter(r => r.length >= MIN_ISLAND_SEGMENTS);
    } else {
        // Tiny synthetic/minimal input: keep the longest run rather than returning empty.
        let longest = runs[0];
        for (let i = 1; i < runs.length; i++) {
            if (runs[i].length > longest.length) longest = runs[i];
        }
        keptRuns = [longest];
    }

    return keptRuns.map(run => {
        const pts: Point[] = [run[0].from];
        for (let i = 0; i < run.length; i++) {
            const segPts = run[i].points;
            for (let j = 0; j < segPts.length; j++) {
                pts.push(segPts[j]);
            }
        }
        return pts;
    });
}

export function strokesToFiniteCurveCommands(
    strokesMm: Point[][],
    homeX: number,
    homeY: number,
): Command[] {
    const rawCommands: Command[] = ['p0', { x: homeX, y: homeY }];
    let lastEnd: Point | null = null;

    for (const stroke of strokesMm) {
        if (stroke.length < 2) continue;
        // Travel to each stroke start while the pen is up, then lower it —
        // a coordinate command draws using the pen state in effect when it runs,
        // so 'p1' must come after arriving, not before.
        if (lastEnd !== null && Math.hypot(stroke[0].x - lastEnd.x, stroke[0].y - lastEnd.y) <= BRIDGE_JOIN_MM) {
            rawCommands.push(stroke[0]);
        } else {
            if (lastEnd !== null) rawCommands.push('p0');
            rawCommands.push(stroke[0], 'p1');
        }
        for (let i = 1; i < stroke.length; i++) {
            rawCommands.push(stroke[i]);
        }
        lastEnd = stroke[stroke.length - 1];
    }

    if (lastEnd !== null) {
        rawCommands.push('p0');
    }
    return rawCommands;
}

/** The engine phases (see vendor/finitecurve/progress.patch) and the step that shows each one. */
const ENGINE_STEPS: Record<string, string> = {
    decode: 'Scaling image',
    points: 'Placing points',
    grid: 'Linking points',
    connect: 'Joining regions',
    // The path grows in "expand" and closes small gaps in "holes", and the engine goes between the
    // two several times at the end. One step, with the part of the points on the path, for both.
    expand: 'Growing path',
    holes: 'Growing path',
};

export const FINITE_CURVE_STEPS = [
    'Loading engine', 'Preparing image', ...new Set(Object.values(ENGINE_STEPS)), RESULT_STEP,
];

export async function renderFiniteCurve(
    request: RequestTypes.RenderFiniteCurveRequest,
    updateStatus: updateStatusFn,
): Promise<RenderOutput> {
    const { imageData, widthMm, heightMm, homeX, homeY, resolution, contrast, whiteCutoff, invert } = request;

    updateStatus('Loading engine');
    const Module = await loadOneLine();

    updateStatus('Preparing image');
    const pngBytes = await encodePng(imageData);

    const oneLine = new Module.OneLine();
    try {
        oneLine.setImage(pngBytes);
        oneLine.setOptions(JSON.stringify({
            resolution,
            lineWidth: 2.0,
            contrast,
            whiteCutoff,
            invert,
        }));

        // build() blocks this worker until the path is done. The callback runs during it, and each
        // progress message it posts reaches the page at once.
        oneLine.setProgress((phase, fraction) => {
            updateStatus(ENGINE_STEPS[phase] ?? phase, fraction < 0 ? undefined : fraction);
        });
        oneLine.build();

        const error = oneLine.getError();
        if (error) {
            throw new Error(error);
        }

        const svg = oneLine.getResult();
        const pxW = oneLine.getWidth();
        const pxH = oneLine.getHeight();
        const segments = parseSvgSegments(svg);
        const isBlankPx = createBlankPixelChecker(imageData, pxW, pxH, whiteCutoff, invert);
        const pxStrokes = splitBridgeJumps(segments, isBlankPx);

        const toMm = (p: Point): Point => ({
            x: (p.x / pxW) * widthMm,
            y: (p.y / pxH) * heightMm,
        });

        const strokesMm = pxStrokes.map(stroke => stroke.map(toMm));
        const rawCommands = strokesToFiniteCurveCommands(strokesMm, homeX, homeY);

        return finishCommands(rawCommands, widthMm, heightMm, updateStatus);
    } finally {
        oneLine.delete?.();
    }
}
