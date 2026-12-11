import { RasterField } from './rasterField';
import { ScanPoint, splitOnBackground } from './scanSplit';
import { isBackground, Point, simplify, Stroke, WHITE_DARKNESS } from './strokes';

export type SpiralOptions = {
    style: 'spiral';
    /** Distance between turns (mm) */
    spacing: number;
    /** Zig-zag height at full black (mm) */
    amplitude: number;
    /** Put the center on the middle of the subject, not at centerX, centerY */
    autoCenter: boolean;
    /** Center as a fraction of the canvas width and height */
    centerX: number;
    centerY: number;
};

const MIN_ZIGZAG_MM = 0.3;   // a smaller zig-zag is drawn flat, as in zigzag.ts
const STEP_MM = 1;           // one zig-zag peak per mm of spiral, as in zigzag.ts
const SIMPLIFY_MM = 0.1;     // removes points on the flat arcs, keeps their curve
const CENTROID_STEP_MM = 4;

/** The middle of the parts that are not background, or the canvas middle if there are none. */
export function subjectCenter(field: RasterField, widthMm: number, heightMm: number): Point {
    let sx = 0, sy = 0, n = 0;
    for (let y = CENTROID_STEP_MM / 2; y < heightMm; y += CENTROID_STEP_MM) {
        for (let x = CENTROID_STEP_MM / 2; x < widthMm; x += CENTROID_STEP_MM) {
            if (!isBackground(field, x, y, CENTROID_STEP_MM)) { sx += x; sy += y; n++; }
        }
    }
    return n > 0 ? { x: sx / n, y: sy / n } : { x: widthMm / 2, y: heightMm / 2 };
}

/**
 * An Archimedean spiral from the center out, with a zig-zag across the line whose height follows
 * the darkness. The pen lifts over the background and outside the canvas, as zig-zag does.
 */
export function spiralStrokes(
    field: RasterField,
    widthMm: number,
    heightMm: number,
    options: SpiralOptions,
    onProgress: (fraction: number) => void = () => {},
): Stroke[] {
    const { spacing, amplitude } = options;
    const center = options.autoCenter
        ? subjectCenter(field, widthMm, heightMm)
        : { x: options.centerX * widthMm, y: options.centerY * heightMm };
    const rMax = Math.max(
        Math.hypot(center.x, center.y),
        Math.hypot(widthMm - center.x, center.y),
        Math.hypot(center.x, heightMm - center.y),
        Math.hypot(widthMm - center.x, heightMm - center.y),
    );
    const b = spacing / (2 * Math.PI);   // r = b * theta

    const points: ScanPoint[] = [];
    const alphas: number[] = [];
    let theta = Math.PI;                  // starts half a turn out, at r = spacing / 2
    let sign = 1;
    let r = b * theta;
    let lastReport = 0;
    while (r < rMax) {
        const nx = Math.cos(theta), ny = Math.sin(theta);
        const x = center.x + r * nx, y = center.y + r * ny;
        const inside = x >= 0 && y >= 0 && x <= widthMm && y <= heightMm;
        const darkness = inside ? field.darknessAt(x, y, STEP_MM) : 0;
        const white = !inside || field.sourceDarknessAt(x, y, STEP_MM) <= WHITE_DARKNESS;
        const flat = white || darkness * amplitude < MIN_ZIGZAG_MM;
        const d = flat ? 0 : sign * darkness * amplitude;
        points.push({ x: x + nx * d, y: y + ny * d, flat, white });
        alphas.push(inside ? field.alphaAt(x, y) : 0);
        sign = -sign;
        theta += STEP_MM / r;
        r = b * theta;
        if (r - lastReport > rMax / 50) { lastReport = r; onProgress(r / rMax); }
    }

    // The canvas edge clamps a point that a zig-zag pushes out.
    const clamp = (p: Point): Point => ({
        x: Math.max(0, Math.min(widthMm, p.x)),
        y: Math.max(0, Math.min(heightMm, p.y)),
    });
    // Not dropFlatInterior: on a spiral it would cut each flat arc with a chord. simplify removes
    // the flat points that the curve does not need.
    return splitOnBackground(points, alphas).map((seg) => simplify(seg.map(clamp), SIMPLIFY_MM));
}
