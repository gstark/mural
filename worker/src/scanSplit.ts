// Shared scanline splitting helpers used by spiral.ts and legacy callers.

export type ScanPoint = { x: number; y: number; flat: boolean; white: boolean };

// Minimum run of white samples (1 mm each) that warrants a pen lift inside a scan line.
export const MIN_LIFT_RUN = 5;

/**
 * Splits a scan line where the pen lifts: at every transparent sample, and over each run of white
 * samples that is MIN_LIFT_RUN or longer or that touches an end of the line. Shorter white runs
 * stay in the line, drawn flat. Pieces of 1 point are dropped: they would be dots.
 */
export function splitOnBackground(points: ScanPoint[], alphas: number[], minLiftRun = MIN_LIFT_RUN): ScanPoint[][] {
    const segments: ScanPoint[][] = [];
    let current: ScanPoint[] = [];
    const isBackground = (i: number) => alphas[i] === 0 || points[i].white;
    let i = 0;
    while (i < points.length) {
        if (!isBackground(i)) { current.push(points[i]); i++; continue; }
        let j = i;
        let transparent = false;
        while (j < points.length && isBackground(j)) { transparent ||= alphas[j] === 0; j++; }
        if (transparent || j - i >= minLiftRun || i === 0 || j === points.length) {
            if (current.length > 0) segments.push(current);
            current = [];
        } else {
            current.push(...points.slice(i, j));
        }
        i = j;
    }
    if (current.length > 0) segments.push(current);
    return segments.filter((seg) => seg.length > 1);
}

/** Drops the inner points of each run of flat points, so a flat run is one straight move. */
export function dropFlatInterior(seg: ScanPoint[]): ScanPoint[] {
    return seg.filter((p, i) => !(p.flat && i > 0 && i < seg.length - 1 && seg[i - 1].flat && seg[i + 1].flat));
}
