import { RequestTypes, updateStatusFn } from './types';
import { RESULT_STEP } from './toSvgJson';
import { createRasterField, RasterField } from './rasterField';
import { crossesOnlyInk, finishCommands, orderStrokes, Point, RenderOutput, Stroke, strokesToCommands } from './strokes';
import { spiralStrokes } from './spiral';
import { hatchLayers, hatchStrokes } from './hatch';
import { edgeStrokes } from './edges';
import { contourStrokes } from './contours';

export const RASTER_STYLE_STEPS = ['Sampling image', 'Making strokes', 'Ordering strokes', RESULT_STEP];

// Under the edges the hatching starts darker: the edges already show the light shapes.
const EDGE_HATCH_FIRST_THRESHOLD = 0.3;
const EDGE_HATCH_THRESHOLD_STEP = 0.25;

// Contours lift between rings unless the next ring starts this close, over ink.
const CONTOUR_JOIN_MM = 2;

/** Orders each group nearest first, and starts each group where the one before it ended. */
function orderGroups(groups: Stroke[][], home: Point): Stroke[] {
    const out: Stroke[] = [];
    let at = home;
    for (const group of groups) {
        const ordered = orderStrokes(group, at);
        if (ordered.length > 0) {
            out.push(...ordered);
            const last = ordered[ordered.length - 1];
            at = last[last.length - 1];
        }
    }
    return out;
}

function makeGroups(
    field: RasterField,
    request: RequestTypes.RenderRasterStyleRequest,
    progress: (fraction: number) => void,
): { groups: Stroke[][]; ordered: boolean; joinMm: number } {
    const { widthMm, heightMm, options } = request;
    switch (options.style) {
        case 'spiral':
            // The spiral is already in drawing order. Its gaps are background, so it never joins.
            return { groups: [spiralStrokes(field, widthMm, heightMm, options, progress)], ordered: true, joinMm: 0 };
        case 'hatch':
            return {
                groups: hatchStrokes(field, widthMm, heightMm, options.spacing, hatchLayers(options.layers), progress),
                ordered: false,
                joinMm: options.joinGap,
            };
        case 'edges': {
            const edges = edgeStrokes(field, widthMm, heightMm, options);
            progress(0.5);
            const hatch = options.layers >= 1
                ? hatchStrokes(field, widthMm, heightMm, options.spacing, hatchLayers(options.layers, EDGE_HATCH_FIRST_THRESHOLD, EDGE_HATCH_THRESHOLD_STEP))
                : [];
            return { groups: [edges, ...hatch], ordered: false, joinMm: options.joinGap };
        }
        case 'contours':
            return { groups: [contourStrokes(field, widthMm, heightMm, options, progress)], ordered: false, joinMm: CONTOUR_JOIN_MM };
    }
}

export function renderRasterStyle(
    request: RequestTypes.RenderRasterStyleRequest,
    updateStatus: updateStatusFn,
): RenderOutput {
    const { imageData, widthMm, heightMm, homeX, homeY, tone } = request;
    updateStatus('Sampling image');
    const field = createRasterField(imageData, widthMm, heightMm, tone);

    updateStatus('Making strokes', 0);
    const { groups, ordered, joinMm } = makeGroups(field, request, (f) => updateStatus('Making strokes', f));

    updateStatus('Ordering strokes');
    const home = { x: homeX, y: homeY };
    const strokes = ordered ? groups.flat() : orderGroups(groups, home);
    const raw = strokesToCommands(strokes, home, joinMm, (a, b) => crossesOnlyInk(field, a, b));
    return finishCommands(raw, widthMm, heightMm, updateStatus);
}
