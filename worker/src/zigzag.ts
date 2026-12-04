import { Command, RequestTypes, updateStatusFn } from './types';
import { RESULT_STEP } from './toSvgJson';
import { createRasterField } from './rasterField';
import { finishCommands, RenderOutput, WHITE_DARKNESS } from './strokes';
import { amplitudeCurve, wavelengthCurve } from './inkCoverage';
import { printToneError } from './printScore';

/**
 * Clip parametric line P(t) = (ox + t*dx, oy + t*dy) to the rectangle
 * [0, w] × [0, h]. Returns the [tMin, tMax] interval, or null if no intersection.
 */
function clipLine(
    ox: number, oy: number, dx: number, dy: number,
    w: number, h: number,
): { tMin: number; tMax: number } | null {
    let tMin = -Infinity, tMax = Infinity;

    if (Math.abs(dx) < 1e-9) {
        if (ox < 0 || ox > w) return null;
    } else {
        const t1 = (0 - ox) / dx;
        const t2 = (w - ox) / dx;
        tMin = Math.max(tMin, Math.min(t1, t2));
        tMax = Math.min(tMax, Math.max(t1, t2));
    }

    if (Math.abs(dy) < 1e-9) {
        if (oy < 0 || oy > h) return null;
    } else {
        const t1 = (0 - oy) / dy;
        const t2 = (h - oy) / dy;
        tMin = Math.max(tMin, Math.min(t1, t2));
        tMax = Math.min(tMax, Math.max(t1, t2));
    }

    if (tMin >= tMax - 1e-9) return null;
    return { tMin, tMax };
}

const SCORE_STEP = 'Comparing with the image';
export const ZIGZAG_STEPS = ['Sampling image', 'Generating lines', RESULT_STEP, SCORE_STEP];

// Nearly white areas get a flat line, not a zig-zag. A photo background is rarely pure white
// (a cut-out portrait measured darkness 0.04), and the zig-zag it gave was too small for the
// ~1 mm pen to show, yet the pen still moved up and down every millimetre to draw it.
// White is tested on the source image, before the tone settings: contrast -60 made that same
// background darkness 0.17, and it got a zig-zag again.
const MIN_ZIGZAG_MM = 0.3;          // a smaller displacement is drawn flat
// With liftOnBackground, a run of white samples lifts the pen only when it is at least this many
// samples (1 mm each) long, or at an end of the scan line. Sunlit skin has short white spots, and
// a lift for each one would cost many lifts and leave dashes in a face.
export const MIN_LIFT_RUN = 5;

// Frequency modulation keeps the zig-zag height fixed and packs the zig-zags closer in dark areas.
// The wavelength goes from FM_MAX_WAVELENGTH_MM (light) to FM_MIN_WAVELENGTH_MM (black) on a log
// scale. The minimum is the same 2 mm wavelength that amplitude modulation always uses.
const FM_MIN_WAVELENGTH_MM = 2;
const FM_MAX_WAVELENGTH_MM = 30;
const FM_STEP_MM = 0.25;
const FM_MIN_DARKNESS = 0.05;      // lighter samples get a flat line

export function fmWavelength(darkness: number): number {
    return FM_MAX_WAVELENGTH_MM * Math.pow(FM_MIN_WAVELENGTH_MM / FM_MAX_WAVELENGTH_MM, darkness);
}

export type ScanPoint = { x: number; y: number; flat: boolean; white: boolean };

/**
 * Splits a scan line where the pen lifts: at every transparent sample, and over each run of white
 * samples that is MIN_LIFT_RUN or longer or that touches an end of the line. Shorter white runs
 * stay in the line, drawn flat. Pieces of 1 point are dropped: they would be dots.
 */
export function splitOnBackground(points: ScanPoint[], alphas: number[]): ScanPoint[][] {
    const segments: ScanPoint[][] = [];
    let current: ScanPoint[] = [];
    const isBackground = (i: number) => alphas[i] === 0 || points[i].white;
    let i = 0;
    while (i < points.length) {
        if (!isBackground(i)) { current.push(points[i]); i++; continue; }
        let j = i;
        let transparent = false;
        while (j < points.length && isBackground(j)) { transparent ||= alphas[j] === 0; j++; }
        if (transparent || j - i >= MIN_LIFT_RUN || i === 0 || j === points.length) {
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

export function renderRasterZigZag(
    request: RequestTypes.RenderRasterZigZagRequest,
    updateStatus: updateStatusFn,
): RenderOutput {
    const { imageData, widthMm, heightMm, homeX, homeY, lineSpacing, amplitude, brightness, contrast, blackPoint, whitePoint, gamma, angle, continuousPath, liftOnBackground, modulation, matchTones, penWidthMm, imageLeft, imageTop, imageRight, imageBottom } = request;
    const fm = modulation === 'frequency';
    // With matchTones, the darkness sets the ink coverage of the zig-zag, not its height or its
    // wavelength directly (inkCoverage.ts).
    const toDisplacement = matchTones && !fm ? amplitudeCurve(amplitude, penWidthMm, lineSpacing) : null;
    const toWavelength = matchTones && fm
        ? wavelengthCurve(amplitude, penWidthMm, lineSpacing, FM_MIN_WAVELENGTH_MM, FM_MAX_WAVELENGTH_MM)
        : null;

    updateStatus('Sampling image');
    const field = createRasterField(imageData, widthMm, heightMm, { brightness, contrast, blackPoint, whitePoint, gamma });

    const angleRad = (angle * Math.PI) / 180;
    // lineDir: direction along the scan line
    // perpDir: direction between scan lines (zig-zag displacement direction)
    const lineDx = Math.cos(angleRad);
    const lineDy = Math.sin(angleRad);
    const perpDx = -Math.sin(angleRad);
    const perpDy = Math.cos(angleRad);

    // Project canvas corners onto perpDir to find the full perpendicular coverage
    const corners = [[0, 0], [widthMm, 0], [widthMm, heightMm], [0, heightMm]];
    const projections = corners.map(([cx, cy]) => cx * perpDx + cy * perpDy);
    const dMin = Math.min(...projections);
    const dMax = Math.max(...projections);

    const numLines = Math.ceil((dMax - dMin) / lineSpacing) + 1;
    const rawCommands: Command[] = [];
    let penDown = false;
    let lastPenPos: { x: number; y: number } | null = null;
    let drawnLineCount = 0; // counts only lines that survive all skips

    rawCommands.push('p0');
    rawCommands.push({ x: homeX, y: homeY });

    for (let lineIdx = 0; lineIdx < numLines; lineIdx++) {
        updateStatus('Generating lines', lineIdx / numLines);

        const d = dMin + lineIdx * lineSpacing;

        // Origin of this scan line: d * perpDir
        const ox = d * perpDx;
        const oy = d * perpDy;

        const clip = clipLine(ox, oy, lineDx, lineDy, widthMm, heightMm);
        if (!clip) continue;

        const { tMin, tMax } = clip;

        const points: ScanPoint[] = [];
        const rawPoints: { x: number; y: number }[] = []; // unclamped, used for boundary trimming

        // 1 mm footprint = the sample step, so each sample averages the ink area it covers.
        const samplePixel = (x_mm: number, y_mm: number): { darkness: number; white: boolean; alpha: number } => ({
            darkness: field.darknessAt(x_mm, y_mm, 1),
            white: field.sourceDarknessAt(x_mm, y_mm, 1) <= WHITE_DARKNESS,
            alpha: field.alphaAt(x_mm, y_mm),
        });

        const alphas: number[] = [];

        // Amplitude modulation: 1 mm steps, a peak at each step, its height set by the darkness.
        // Frequency modulation: FM_STEP_MM steps, peaks of fixed height, one each time the phase
        // passes a half wave. Only the peaks and the flat samples become points.
        const step = fm ? FM_STEP_MM : 1;
        const numSamples = Math.ceil((tMax - tMin) / step) + 1;
        let halfWaves = 0;
        let previousFlat = true;
        for (let j = 0; j < numSamples; j++) {
            const t = Math.min(tMin + j * step, tMax);
            const x_mm = ox + t * lineDx;
            const y_mm = oy + t * lineDy;
            const { darkness, white, alpha } = samplePixel(x_mm, y_mm);
            let flat: boolean;
            let displacement: number;
            if (fm) {
                const wavelength = toWavelength ? toWavelength(darkness) : fmWavelength(darkness);
                flat = white || (toWavelength ? wavelength === Infinity : darkness < FM_MIN_DARKNESS);
                if (flat) {
                    displacement = 0;
                } else {
                    const before = Math.floor(halfWaves);
                    halfWaves += step / (wavelength / 2);
                    const after = Math.floor(halfWaves);
                    if (previousFlat || j === numSamples - 1) displacement = 0;
                    else if (after !== before) displacement = (after % 2 === 0 ? 1 : -1) * amplitude;
                    else { previousFlat = false; continue; }
                }
                previousFlat = flat;
            } else {
                const sign = j % 2 === 0 ? 1 : -1;
                const height = toDisplacement ? toDisplacement(darkness) : darkness * amplitude;
                flat = white || height < MIN_ZIGZAG_MM;
                displacement = flat ? 0 : sign * height;
            }
            alphas.push(alpha);
            const rawX = x_mm + displacement * perpDx;
            const rawY = y_mm + displacement * perpDy;
            rawPoints.push({ x: rawX, y: rawY });
            points.push({
                x: Math.max(imageLeft, Math.min(imageRight, rawX)),
                y: Math.max(imageTop, Math.min(imageBottom, rawY)),
                flat,
                white,
            });
        }

        // Trim leading/trailing points where the unclamped displacement exits the image
        // bounds. Using rawPoints (not points) is essential: clamped points always satisfy
        // the bounds check, so trimming against them is a no-op — which causes clamped
        // endpoint clusters to form a visible perimeter line at non-0/90° angles.
        let bFirst = 0;
        let bLast = points.length - 1;
        while (bFirst <= bLast && (rawPoints[bFirst].x < imageLeft || rawPoints[bFirst].x > imageRight || rawPoints[bFirst].y < imageTop || rawPoints[bFirst].y > imageBottom)) bFirst++;
        while (bLast >= bFirst && (rawPoints[bLast].x < imageLeft || rawPoints[bLast].x > imageRight || rawPoints[bLast].y < imageTop || rawPoints[bLast].y > imageBottom)) bLast--;
        if (bFirst > bLast) continue; // entire line outside image — skip

        let activePoints = points.slice(bFirst, bLast + 1);
        let activeAlphas = alphas.slice(bFirst, bLast + 1);

        // Boustrophedon: reverse every other *drawn* line to minimise pen travel.
        // Must use drawnLineCount, not lineIdx — skipped lines still increment lineIdx
        // and would corrupt the even/odd pattern (especially visible at non-zero angles).
        if (drawnLineCount % 2 !== 0) {
            activePoints.reverse();
            activeAlphas.reverse();
        }
        drawnLineCount++;

        // Split the line into sub-segments where the pen lifts over the background.
        let segments = liftOnBackground ? splitOnBackground(activePoints, activeAlphas) : [activePoints];
        if (segments.length === 0) continue;
        segments = segments.map(dropFlatInterior);

        for (let si = 0; si < segments.length; si++) {
            const seg = segments[si];
            const gapTooBig = lastPenPos !== null
                && Math.hypot(seg[0].x - lastPenPos.x, seg[0].y - lastPenPos.y) > 2 * lineSpacing;

            if (continuousPath && si === 0 && penDown && !gapTooBig) {
                for (const pt of seg) rawCommands.push({ x: pt.x, y: pt.y });
            } else if (continuousPath && si === 0 && !penDown) {
                rawCommands.push({ x: seg[0].x, y: seg[0].y });
                rawCommands.push('p1');
                penDown = true;
                for (let k = 1; k < seg.length; k++) rawCommands.push({ x: seg[k].x, y: seg[k].y });
            } else {
                // Non-continuous, gap too large, or segment after a background break.
                if (penDown) { rawCommands.push('p0'); penDown = false; }
                rawCommands.push({ x: seg[0].x, y: seg[0].y });
                rawCommands.push('p1');
                penDown = true;
                for (let k = 1; k < seg.length; k++) rawCommands.push({ x: seg[k].x, y: seg[k].y });
            }
            lastPenPos = seg[seg.length - 1];
        }
    }

    rawCommands.push('p0');
    const output = finishCommands(rawCommands, widthMm, heightMm, updateStatus);
    updateStatus(SCORE_STEP);
    output.toneError = printToneError(output.commands, field, widthMm, heightMm, penWidthMm,
        { left: imageLeft, top: imageTop, right: imageRight, bottom: imageBottom });
    return output;
}
