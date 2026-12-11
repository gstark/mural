// Worker entry point for Raster Zig-Zag (wraps pure-TS zigzagCore with optional svgJson export).

import { RequestTypes, updateStatusFn } from './types';
import { RESULT_STEP, renderCommandsToSvgJson } from './toSvgJson';
import { createLinearSourceField } from './rasterField';
import { RenderOutput, WHITE_DARKNESS } from './strokes';
import { resolvePenPhysics } from './penModel';
import { PrintScoreBreakdown, ScoreBounds, evaluatePrintScore } from './printScore';
import { generateZigZagCommands } from './zigzagCore';

export { ScanPoint, MIN_LIFT_RUN, splitOnBackground, dropFlatInterior } from './scanSplit';
export { commandByteSize, generateZigZagCommands, type ZigZagEngineParams, type GeneratedZigZag } from './zigzagCore';

const SCORE_STEP = 'Scoring perceptual quality';
export const ZIGZAG_STEPS = ['Sampling image', 'Generating lines', RESULT_STEP, SCORE_STEP];

// Retained for unit test compatibility (rasterStyles.test.ts).
const FM_MIN_WAVELENGTH_MM = 2;
const FM_MAX_WAVELENGTH_MM = 30;
export function fmWavelength(darkness: number): number {
    return FM_MAX_WAVELENGTH_MM * Math.pow(FM_MIN_WAVELENGTH_MM / FM_MAX_WAVELENGTH_MM, darkness);
}

export function renderRasterZigZag(
    request: RequestTypes.RenderRasterZigZagRequest,
    updateStatus: updateStatusFn,
): RenderOutput {
    const {
        imageData,
        widthMm,
        heightMm,
        homeX,
        homeY,
        lineSpacing,
        amplitude,
        maxAmplitudeRatio,
        minPitchScale,
        brightness,
        contrast,
        blackPoint,
        whitePoint,
        gamma,
        detailBoost,
        angle,
        continuousPath,
        liftOnBackground,
        whiteLiftThreshold,
        modulation,
        matchTones,
        penWidthMm,
        penSpec,
        maxBytes,
        paperOffsetX,
        paperOffsetY,
        paperCanvasWidth,
        paperCanvasHeight,
        skipSvgJson,
        imageLeft,
        imageTop,
        imageRight,
        imageBottom,
    } = request;

    const physics = resolvePenPhysics(penSpec, penWidthMm);
    const resolvedAmpRatio = maxAmplitudeRatio !== undefined
        ? maxAmplitudeRatio
        : Math.max(0.25, Math.min(1.0, amplitude / Math.max(0.5, lineSpacing)));

    updateStatus('Sampling image');
    const source = createLinearSourceField(imageData, widthMm, heightMm);

    const bounds: ScoreBounds = {
        left: imageLeft,
        top: imageTop,
        right: imageRight,
        bottom: imageBottom,
    };

    const generated = generateZigZagCommands(
        source,
        physics,
        {
            widthMm,
            heightMm,
            homeX,
            homeY,
            lineSpacing,
            maxAmplitudeRatio: resolvedAmpRatio,
            minPitchScale: minPitchScale ?? 1.0,
            modulation: modulation ?? 'hybrid',
            matchTones,
            angle,
            continuousPath,
            liftOnBackground,
            whiteLiftThreshold: whiteLiftThreshold ?? WHITE_DARKNESS,
            brightness,
            contrast,
            blackPoint,
            whitePoint,
            gamma,
            detailBoost: detailBoost ?? 0.15,
            maxBytes,
            paperOffsetX,
            paperOffsetY,
            paperCanvasWidth,
            paperCanvasHeight,
            bounds,
        },
        (f) => updateStatus('Generating lines', f),
    );

    const svgJson = skipSvgJson
        ? ''
        : renderCommandsToSvgJson(generated.commands, widthMm, heightMm, updateStatus);

    updateStatus(SCORE_STEP);
    const breakdown: PrintScoreBreakdown = evaluatePrintScore(generated.commands, source, physics, {
        bounds,
        maxGridPx: 640,
    });

    return {
        commands: generated.commands,
        svgJson,
        distance: generated.distance,
        drawDistance: generated.drawDistance,
        penLiftCount: generated.penLiftCount,
        toneError: breakdown.total,
        scoreBreakdown: breakdown,
        commandBytes: generated.commandBytes,
        byteLimited: generated.byteLimited,
        exceedsByteLimit: generated.exceedsByteLimit,
    };
}
