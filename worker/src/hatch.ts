import { RasterField } from './rasterField';
import { isBackground, Stroke } from './strokes';

export type HatchOptions = {
    style: 'hatch';
    /** Distance between the lines of one layer (mm) */
    spacing: number;
    /** 1 to 4. Each layer covers a darker part of the image, at a new angle. */
    layers: number;
    /** The pen stays down across a gap up to this long (mm), if the gap is not background */
    joinGap: number;
};

/** Layer angles, lightest layer first. */
export const HATCH_ANGLES = [45, 135, 0, 90];
const FIRST_THRESHOLD = 0.15;
const THRESHOLD_STEP = 0.2;
const SAMPLE_MM = 0.5;
const MIN_LINE_MM = 2;


/**
 * Parallel lines over the parts of the image darker than the layer threshold. The tone sample
 * covers one line spacing, so the lines do not follow detail smaller than the spacing.
 * Returns one list of strokes per layer. Every second line runs the other way.
 */
export function hatchStrokes(
    field: RasterField,
    widthMm: number,
    heightMm: number,
    spacing: number,
    thresholds: { angle: number; threshold: number }[],
    onProgress: (fraction: number) => void = () => {},
): Stroke[][] {
    const diagonal = Math.hypot(widthMm, heightMm);
    const cx = widthMm / 2, cy = heightMm / 2;
    return thresholds.map(({ angle, threshold }, layerIndex) => {
        onProgress(layerIndex / thresholds.length);
        const a = (angle * Math.PI) / 180;
        const ux = Math.cos(a), uy = Math.sin(a);   // along the line
        const nx = -uy, ny = ux;                     // from one line to the next
        const strokes: Stroke[] = [];
        let lineIndex = 0;
        for (let s = -diagonal / 2; s <= diagonal / 2; s += spacing) {
            const line: Stroke[] = [];
            let run: { t0: number; t1: number } | null = null;
            const close = () => {
                if (run && run.t1 - run.t0 >= MIN_LINE_MM) {
                    line.push([
                        { x: cx + nx * s + ux * run.t0, y: cy + ny * s + uy * run.t0 },
                        { x: cx + nx * s + ux * run.t1, y: cy + ny * s + uy * run.t1 },
                    ]);
                }
                run = null;
            };
            for (let t = -diagonal / 2; t <= diagonal / 2; t += SAMPLE_MM) {
                const x = cx + nx * s + ux * t, y = cy + ny * s + uy * t;
                const inside = x >= 0 && y >= 0 && x <= widthMm && y <= heightMm;
                const on = inside && !isBackground(field, x, y) && field.darknessAt(x, y, spacing) > threshold;
                if (on) {
                    if (run) run.t1 = t; else run = { t0: t, t1: t };
                } else {
                    close();
                }
            }
            close();
            if (line.length > 0) {
                if (lineIndex % 2 === 1) {
                    line.reverse();
                    for (const st of line) st.reverse();
                }
                strokes.push(...line);
                lineIndex++;
            }
        }
        return strokes;
    });
}

/** The angle and the darkness above which each layer draws. */
export function hatchLayers(
    layers: number,
    firstThreshold = FIRST_THRESHOLD,
    thresholdStep = THRESHOLD_STEP,
): { angle: number; threshold: number }[] {
    const n = Math.max(1, Math.min(HATCH_ANGLES.length, Math.round(layers)));
    return HATCH_ANGLES.slice(0, n).map((angle, i) => ({ angle, threshold: firstThreshold + i * thresholdStep }));
}
