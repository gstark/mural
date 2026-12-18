import { renderCommandsToSvgJson } from "./toSvgJson";
import { renderSvgJsonToCommands } from "./toCommands";
import { vectorizeImageData } from './vectorizer';
import { renderRasterZigZag, ZIGZAG_STEPS } from './zigzag';
import { optimizeRasterZigZag } from './zigZagOptimizer';
import {
    ParsedCommandStrokes,
    parseCommandStrokes,
    renderCommandPreview,
    renderMultiLayerCommandPreview,
} from './commandRasterizer';
import { resolvePenPhysics } from './penModel';
import { renderFiniteCurve, FINITE_CURVE_STEPS } from './finiteCurve';
import { renderCopperplateFlow, COPPERPLATE_STEPS } from './copperplateFlow';
import { COPPERPLATE_COLOR_STEPS } from './copperplateColor';
import { optimizeCopperplateFlow } from './copperplateOptimizer';
import { RASTER_STYLE_STEPS, renderRasterStyle } from './rasterStyles';
import { svgSteps } from "./toCommands";
import { RESULT_STEP } from "./toSvgJson";
import { InfillDensities, RequestTypes, updateStatusFn } from "./types";
import { RenderOutput } from "./strokes";

// A step that counts its work reports it this often, at most. [ms]
const PROGRESS_INTERVAL_MS = 100;

/** Sends the progress of one request to the page: the step, its number in the list of steps, and
 *  the part of the step that is done (null for a step that cannot count its work). */
function progressReporter(steps: string[]): updateStatusFn {
    let current = '';
    let lastPost = 0;
    return (status, fraction) => {
        const now = performance.now();
        if (status === current && now - lastPost < PROGRESS_INTERVAL_MS) return;
        current = status;
        lastPost = now;
        self.postMessage({
            type: "progress",
            payload: { label: status, step: steps.indexOf(status) + 1, steps: steps.length, fraction: fraction ?? null },
        });
    };
}

// Cache the most recently parsed command strokes in this worker so switching preview modes,
// pen styles, viewing distances, or panning 1:1 close-up doesn't re-parse 200k command strings.
let cachedPreviewKey: string | null = null;
let cachedParsedStrokes: ParsedCommandStrokes | null = null;
let cachedMultiLayerKey: string | null = null;
let cachedLayerStrokes: Map<string, ParsedCommandStrokes> = new Map();

self.onmessage = async (e: MessageEvent<any>) => {
    if (isVectorizeRequest(e.data)) {
        vectorize(e.data);
    } else if (isRenderSvgRequest(e.data)) {
        await render(e.data);
    } else if (isRenderRasterZigZagRequest(e.data)) {
        renderZigZag(e.data);
    } else if (isOptimizeRasterZigZagRequest(e.data)) {
        runOptimizeZigZag(e.data);
    } else if (isRenderCommandPreviewRequest(e.data)) {
        runCommandPreview(e.data);
    } else if (isRenderFiniteCurveRequest(e.data)) {
        await renderFiniteCurveRequest(e.data);
    } else if (isRenderCopperplateFlowRequest(e.data)) {
        renderCopperplateFlowRequest(e.data);
    } else if (isOptimizeCopperplateFlowRequest(e.data)) {
        runOptimizeCopperplate(e.data);
    } else if (isRenderRasterStyleRequest(e.data)) {
        postResult(renderRasterStyle(e.data, progressReporter(RASTER_STYLE_STEPS)));
    } else {
        throw new Error("Bad request");
    }
};

function vectorize(request: RequestTypes.VectorizeRequest) {
    progressReporter(["Vectorizing"])("Vectorizing");
    const svgString = vectorizeImageData(request.raster, request.turdSize);
    self.postMessage({
        type: "vectorizer",
        payload: {
            svg: svgString,
        }
    });
}

async function render(request: RequestTypes.RenderSVGRequest) {
    const updateStatusFn = progressReporter([...svgSteps(request.flattenPaths), RESULT_STEP]);
    const renderResult = await renderSvgJsonToCommands(
        request,
        updateStatusFn,
    );
    const resultSvgJson = renderCommandsToSvgJson(renderResult.commands, request.width, request.height, updateStatusFn);
    self.postMessage({
        type: "renderer",
        payload: {
            commands: renderResult.commands,
            svgJson: resultSvgJson,
            distance: renderResult.distance,
            drawDistance: renderResult.drawDistance,
            penLiftCount: renderResult.penLiftCount,
        }
    });
}

function postResult(result: RenderOutput) {
    self.postMessage({
        type: "renderer",
        payload: {
            commands: result.commands,
            svgJson: result.svgJson,
            distance: result.distance,
            drawDistance: result.drawDistance,
            penLiftCount: result.penLiftCount,
            layers: result.layers,
            toneError: result.toneError,
            scoreBreakdown: result.scoreBreakdown,
            commandBytes: result.commandBytes,
            byteLimited: result.byteLimited,
            exceedsByteLimit: result.exceedsByteLimit,
        }
    });
}

function renderZigZag(request: RequestTypes.RenderRasterZigZagRequest) {
    postResult(renderRasterZigZag(request, progressReporter(ZIGZAG_STEPS)));
}

function runOptimizeZigZag(request: RequestTypes.OptimizeRasterZigZagRequest) {
    const result = optimizeRasterZigZag({
        imageData: request.imageData,
        widthMm: request.widthMm,
        heightMm: request.heightMm,
        homeX: request.homeX,
        homeY: request.homeY,
        bounds: {
            left: request.imageLeft,
            top: request.imageTop,
            right: request.imageRight,
            bottom: request.imageBottom,
        },
        penSpec: request.penSpec,
        penWidthMm: request.penWidthMm,
        machine: request.machine,
        timeLimitSec: request.timeLimitSec,
        maxBytes: request.maxBytes,
        viewingDistanceM: request.viewingDistanceM,
        lockedParams: request.lockedParams,
        feedback: request.feedback,
        onProgress: (progress) => {
            self.postMessage({
                type: 'optimizeProgress',
                payload: progress,
            });
        },
    });

    const transfers = new Set<ArrayBuffer>();
    const serializePreview = (p?: { width: number; height: number; rgba: Uint8ClampedArray }) => {
        if (!p) return undefined;
        transfers.add(p.rgba.buffer as ArrayBuffer);
        return { width: p.width, height: p.height, rgba: p.rgba.buffer };
    };

    const winnerPreview = serializePreview(result.preview);
    const serializedAlternatives = result.alternatives.map((alt) => {
        const sameAsWinner = alt.generated === result.generated;
        return {
            label: alt.label,
            params: alt.params,
            seconds: alt.seconds,
            commandBytes: alt.commandBytes,
            score: alt.score,
            sameAsWinner,
            preview: alt.preview === result.preview ? undefined : serializePreview(alt.preview),
            renderResult:
                !sameAsWinner && alt.generated
                    ? {
                          commands: alt.generated.commands,
                          svgJson: '',
                          distance: alt.generated.distance,
                          drawDistance: alt.generated.drawDistance,
                          penLiftCount: alt.generated.penLiftCount,
                          toneError: alt.score.total,
                          scoreBreakdown: alt.score,
                          commandBytes: alt.generated.commandBytes,
                          byteLimited: alt.generated.byteLimited,
                          exceedsByteLimit: alt.generated.exceedsByteLimit,
                      }
                    : undefined,
        };
    });

    (self as unknown as { postMessage(msg: unknown, transfer: Transferable[]): void }).postMessage(
        {
            type: 'optimizeResult',
            payload: {
                bestParams: result.bestParams,
                preview: winnerPreview,
                renderResult: {
                    commands: result.generated.commands,
                    svgJson: '',
                    distance: result.generated.distance,
                    drawDistance: result.generated.drawDistance,
                    penLiftCount: result.generated.penLiftCount,
                    toneError: result.score.total,
                    scoreBreakdown: result.score,
                    commandBytes: result.generated.commandBytes,
                    byteLimited: result.generated.byteLimited,
                    exceedsByteLimit: result.generated.exceedsByteLimit,
                },
                score: result.score,
                seconds: result.seconds,
                withinTimeLimit: result.withinTimeLimit,
                withinByteLimit: result.withinByteLimit,
                limitedByBudget: result.limitedByBudget,
                evaluations: result.evaluations,
                estimatedMinPossibleSec: result.estimatedMinPossibleSec,
                alternatives: serializedAlternatives,
            },
        },
        Array.from(transfers),
    );
}

function runCommandPreview(request: RequestTypes.RenderCommandPreviewRequest) {
    try {
        if (request.layers && request.layers.length > 0) {
            if (request.cacheKey !== cachedMultiLayerKey) {
                cachedLayerStrokes = new Map();
                cachedMultiLayerKey = request.cacheKey;
            }
            const visibleInputs: { parsed: ParsedCommandStrokes; physics: ReturnType<typeof resolvePenPhysics> }[] = [];
            for (const layer of request.layers) {
                let parsed = cachedLayerStrokes.get(layer.id);
                if (!parsed) {
                    if (!layer.commands) {
                        self.postMessage({
                            type: 'previewError',
                            payload: { requestId: request.requestId, error: `Preview cache miss for layer ${layer.id}` },
                        });
                        return;
                    }
                    parsed = parseCommandStrokes(layer.commands);
                    cachedLayerStrokes.set(layer.id, parsed);
                }
                if (layer.visible !== false) {
                    visibleInputs.push({
                        parsed,
                        physics: resolvePenPhysics(layer.penSpec, layer.penWidthMm),
                    });
                }
            }

            const rendered = renderMultiLayerCommandPreview(
                visibleInputs,
                request.widthMm,
                request.heightMm,
                {
                    outWidth: request.outWidth,
                    outHeight: request.outHeight,
                    background: request.background,
                    mode: request.mode,
                    viewingDistanceM: request.viewingDistanceM,
                    viewport: request.viewport,
                },
            );

            const buffer = rendered.rgba.buffer;
            (self as unknown as { postMessage(msg: unknown, transfer: Transferable[]): void }).postMessage(
                {
                    type: 'commandPreview',
                    payload: {
                        requestId: request.requestId,
                        width: rendered.width,
                        height: rendered.height,
                        rgba: buffer,
                        maxDose: rendered.maxDose,
                        soakFraction: rendered.soakFraction,
                    },
                },
                [buffer],
            );
            return;
        }

        if (request.commands && request.cacheKey !== cachedPreviewKey) {
            cachedParsedStrokes = parseCommandStrokes(request.commands);
            cachedPreviewKey = request.cacheKey;
        }
        if (!cachedParsedStrokes || request.cacheKey !== cachedPreviewKey) {
            if (!request.commands) {
                self.postMessage({
                    type: 'previewError',
                    payload: { requestId: request.requestId, error: 'Preview cache miss: commands required' },
                });
                return;
            }
            cachedParsedStrokes = parseCommandStrokes(request.commands);
            cachedPreviewKey = request.cacheKey;
        }

        const physics = resolvePenPhysics(request.penSpec, request.penWidthMm);
        const rendered = renderCommandPreview(
            cachedParsedStrokes,
            request.widthMm,
            request.heightMm,
            physics,
            {
                outWidth: request.outWidth,
                outHeight: request.outHeight,
                background: request.background,
                mode: request.mode,
                viewingDistanceM: request.viewingDistanceM,
                viewport: request.viewport,
            },
        );

        const buffer = rendered.rgba.buffer;
        (self as unknown as { postMessage(msg: unknown, transfer: Transferable[]): void }).postMessage(
            {
                type: 'commandPreview',
                payload: {
                    requestId: request.requestId,
                    width: rendered.width,
                    height: rendered.height,
                    rgba: buffer,
                    maxDose: rendered.maxDose,
                    soakFraction: rendered.soakFraction,
                },
            },
            [buffer],
        );
    } catch (err) {
        if (request.commands) {
            cachedParsedStrokes = null;
            cachedPreviewKey = null;
        }
        if (request.layers) {
            cachedLayerStrokes = new Map();
            cachedMultiLayerKey = null;
        }
        self.postMessage({
            type: 'previewError',
            payload: { requestId: request.requestId, error: err instanceof Error ? err.message : String(err) },
        });
    }
}

async function renderFiniteCurveRequest(request: RequestTypes.RenderFiniteCurveRequest) {
    postResult(await renderFiniteCurve(request, progressReporter(FINITE_CURVE_STEPS)));
}

function renderCopperplateFlowRequest(request: RequestTypes.RenderCopperplateFlowRequest) {
    const steps = request.penSpecs && request.penSpecs.length > 0 ? COPPERPLATE_COLOR_STEPS : COPPERPLATE_STEPS;
    postResult(renderCopperplateFlow(request, progressReporter(steps)));
}

function runOptimizeCopperplate(request: RequestTypes.OptimizeCopperplateFlowRequest) {
    const result = optimizeCopperplateFlow({
        imageData: request.imageData,
        widthMm: request.widthMm,
        heightMm: request.heightMm,
        homeX: request.homeX,
        homeY: request.homeY,
        bounds: {
            left: request.imageLeft,
            top: request.imageTop,
            right: request.imageRight,
            bottom: request.imageBottom,
        },
        penSpec: request.penSpec,
        penWidthMm: request.penWidthMm,
        penSpecs: request.penSpecs,
        penSelectionMode: request.penSelectionMode,
        maxPens: request.maxPens,
        colorSaturation: request.colorSaturation,
        machine: request.machine,
        timeLimitSec: request.timeLimitSec,
        maxBytes: request.maxBytes,
        viewingDistanceM: request.viewingDistanceM,
        initialParams: request.initialParams,
        lockedParams: request.lockedParams,
        feedback: request.feedback,
        onProgress: (progress) => {
            self.postMessage({
                type: 'optimizeProgress',
                payload: progress,
            });
        },
    });

    const transfers = new Set<ArrayBuffer>();
    const serializePreview = (p?: { width: number; height: number; rgba: Uint8ClampedArray }) => {
        if (!p) return undefined;
        transfers.add(p.rgba.buffer as ArrayBuffer);
        return { width: p.width, height: p.height, rgba: p.rgba.buffer };
    };

    const winnerPreview = serializePreview(result.preview);
    const serializedAlternatives = result.alternatives.map((alt) => {
        const sameAsWinner =
            (result.isMultiPen && alt.generatedMulti === result.generatedMulti) ||
            (!result.isMultiPen && alt.generatedMono === result.generatedMono);
        let renderResult;
        if (!sameAsWinner) {
            if (result.isMultiPen && alt.generatedMulti) {
                const g = alt.generatedMulti;
                renderResult = {
                    commands: g.layers[0]?.commands ?? ['d0.0', `h${request.heightMm.toFixed(1)}`, 'p0'],
                    svgJson: '',
                    distance: g.distance,
                    drawDistance: g.drawDistance,
                    penLiftCount: g.penLiftCount,
                    layers: g.layers,
                    toneError: alt.score.total,
                    scoreBreakdown: alt.score,
                    commandBytes: g.maxLayerBytes,
                    exceedsByteLimit: g.exceedsByteLimit,
                };
            } else if (!result.isMultiPen && alt.generatedMono) {
                const g = alt.generatedMono;
                renderResult = {
                    commands: g.commands,
                    svgJson: '',
                    distance: g.distance,
                    drawDistance: g.drawDistance,
                    penLiftCount: g.penLiftCount,
                    toneError: alt.score.total,
                    scoreBreakdown: alt.score,
                    commandBytes: g.commandBytes,
                    exceedsByteLimit: g.exceedsByteLimit,
                };
            }
        }
        return {
            label: alt.label,
            params: alt.params,
            seconds: alt.seconds,
            commandBytes: alt.commandBytes,
            score: alt.score,
            sameAsWinner,
            preview: alt.preview === result.preview ? undefined : serializePreview(alt.preview),
            renderResult,
        };
    });

    (self as unknown as { postMessage(msg: unknown, transfer: Transferable[]): void }).postMessage(
        {
            type: 'optimizeResult',
            payload: {
                bestParams: result.bestParams,
                isMultiPen: result.isMultiPen,
                preview: winnerPreview,
                renderResult: {
                    commands: result.commands,
                    svgJson: '',
                    distance: result.distance,
                    drawDistance: result.drawDistance,
                    penLiftCount: result.penLiftCount,
                    layers: result.generatedMulti?.layers,
                    toneError: result.score.total,
                    scoreBreakdown: result.score,
                    commandBytes: result.commandBytes,
                    exceedsByteLimit: result.exceedsByteLimit,
                },
                score: result.score,
                seconds: result.seconds,
                withinTimeLimit: result.withinTimeLimit,
                withinByteLimit: result.withinByteLimit,
                limitedByBudget: result.limitedByBudget,
                evaluations: result.evaluations,
                estimatedMinPossibleSec: result.estimatedMinPossibleSec,
                alternatives: serializedAlternatives,
            },
        },
        Array.from(transfers),
    );
}

function isVectorizeRequest(obj: any): obj is RequestTypes.VectorizeRequest {
    return typeof obj === 'object' && obj !== null
        && obj.type === 'vectorize'
        && typeof obj.raster === 'object'
        && typeof obj.turdSize === 'number';
}

function isRenderRasterZigZagRequest(obj: any): obj is RequestTypes.RenderRasterZigZagRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'renderRasterZigZag'
        && typeof obj.widthMm === 'number'
        && typeof obj.heightMm === 'number'
        && typeof obj.homeX === 'number'
        && typeof obj.homeY === 'number'
        && typeof obj.lineSpacing === 'number'
        && typeof obj.amplitude === 'number'
        && typeof obj.brightness === 'number'
        && typeof obj.contrast === 'number'
        && typeof obj.blackPoint === 'number'
        && typeof obj.whitePoint === 'number'
        && typeof obj.gamma === 'number'
        && typeof obj.angle === 'number'
        && typeof obj.continuousPath === 'boolean'
        && (obj.modulation === 'hybrid' || obj.modulation === 'amplitude' || obj.modulation === 'frequency')
        && typeof obj.matchTones === 'boolean'
        && typeof obj.penWidthMm === 'number' && obj.penWidthMm > 0
        && typeof obj.imageLeft === 'number'
        && typeof obj.imageTop === 'number'
        && typeof obj.imageRight === 'number'
        && typeof obj.imageBottom === 'number';
}

function isOptimizeCopperplateFlowRequest(obj: any): obj is RequestTypes.OptimizeCopperplateFlowRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'optimizeCopperplateFlow'
        && typeof obj.imageData === 'object' && obj.imageData !== null
        && typeof obj.widthMm === 'number' && Number.isFinite(obj.widthMm) && obj.widthMm > 0
        && typeof obj.heightMm === 'number' && Number.isFinite(obj.heightMm) && obj.heightMm > 0
        && typeof obj.homeX === 'number' && Number.isFinite(obj.homeX)
        && typeof obj.homeY === 'number' && Number.isFinite(obj.homeY)
        && typeof obj.penWidthMm === 'number' && Number.isFinite(obj.penWidthMm) && obj.penWidthMm > 0
        && (obj.timeLimitSec === null || (typeof obj.timeLimitSec === 'number' && Number.isFinite(obj.timeLimitSec) && obj.timeLimitSec > 0))
        && typeof obj.maxBytes === 'number' && Number.isFinite(obj.maxBytes) && obj.maxBytes > 0
        && typeof obj.imageLeft === 'number' && Number.isFinite(obj.imageLeft)
        && typeof obj.imageTop === 'number' && Number.isFinite(obj.imageTop)
        && typeof obj.imageRight === 'number' && Number.isFinite(obj.imageRight)
        && typeof obj.imageBottom === 'number' && Number.isFinite(obj.imageBottom)
        && typeof obj.machine === 'object' && obj.machine !== null
        && typeof obj.machine.topDistance === 'number' && Number.isFinite(obj.machine.topDistance) && obj.machine.topDistance > 0
        && typeof obj.machine.drawSpeed === 'number' && Number.isFinite(obj.machine.drawSpeed) && obj.machine.drawSpeed > 0;
}

function isOptimizeRasterZigZagRequest(obj: any): obj is RequestTypes.OptimizeRasterZigZagRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'optimizeRasterZigZag'
        && typeof obj.imageData === 'object' && obj.imageData !== null
        && typeof obj.widthMm === 'number' && Number.isFinite(obj.widthMm) && obj.widthMm > 0
        && typeof obj.heightMm === 'number' && Number.isFinite(obj.heightMm) && obj.heightMm > 0
        && typeof obj.homeX === 'number' && Number.isFinite(obj.homeX)
        && typeof obj.homeY === 'number' && Number.isFinite(obj.homeY)
        && typeof obj.penWidthMm === 'number' && Number.isFinite(obj.penWidthMm) && obj.penWidthMm > 0
        && (obj.timeLimitSec === null || (typeof obj.timeLimitSec === 'number' && Number.isFinite(obj.timeLimitSec) && obj.timeLimitSec > 0))
        && typeof obj.maxBytes === 'number' && Number.isFinite(obj.maxBytes) && obj.maxBytes > 0
        && typeof obj.imageLeft === 'number' && Number.isFinite(obj.imageLeft)
        && typeof obj.imageTop === 'number' && Number.isFinite(obj.imageTop)
        && typeof obj.imageRight === 'number' && Number.isFinite(obj.imageRight)
        && typeof obj.imageBottom === 'number' && Number.isFinite(obj.imageBottom)
        && typeof obj.machine === 'object' && obj.machine !== null
        && typeof obj.machine.topDistance === 'number' && Number.isFinite(obj.machine.topDistance) && obj.machine.topDistance > 0
        && typeof obj.machine.drawSpeed === 'number' && Number.isFinite(obj.machine.drawSpeed) && obj.machine.drawSpeed > 0;
}

function isRenderCommandPreviewRequest(obj: any): obj is RequestTypes.RenderCommandPreviewRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'renderCommandPreview'
        && typeof obj.requestId === 'number'
        && typeof obj.cacheKey === 'string'
        && typeof obj.widthMm === 'number'
        && typeof obj.heightMm === 'number'
        && typeof obj.outWidth === 'number'
        && typeof obj.outHeight === 'number'
        && typeof obj.penWidthMm === 'number' && obj.penWidthMm > 0;
}

function isRenderFiniteCurveRequest(obj: any): obj is RequestTypes.RenderFiniteCurveRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'renderFiniteCurve'
        && typeof obj.widthMm === 'number'
        && typeof obj.heightMm === 'number'
        && typeof obj.homeX === 'number'
        && typeof obj.homeY === 'number'
        && typeof obj.resolution === 'number'
        && typeof obj.contrast === 'number'
        && typeof obj.whiteCutoff === 'number'
        && typeof obj.invert === 'boolean';
}

function isRenderCopperplateFlowRequest(obj: any): obj is RequestTypes.RenderCopperplateFlowRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'renderCopperplateFlow'
        && typeof obj.widthMm === 'number' && obj.widthMm > 0
        && typeof obj.heightMm === 'number' && obj.heightMm > 0
        && typeof obj.homeX === 'number'
        && typeof obj.homeY === 'number'
        && typeof obj.brightness === 'number'
        && typeof obj.contrast === 'number'
        && typeof obj.blackPoint === 'number'
        && typeof obj.whitePoint === 'number'
        && typeof obj.gamma === 'number'
        && typeof obj.detailBoost === 'number'
        && typeof obj.densityScale === 'number'
        && typeof obj.flowSmoothness === 'number'
        && typeof obj.backgroundAngleDeg === 'number'
        && typeof obj.protectHighlights === 'boolean'
        && typeof obj.plateBorder === 'boolean'
        && typeof obj.penWidthMm === 'number' && obj.penWidthMm > 0
        && typeof obj.imageLeft === 'number'
        && typeof obj.imageTop === 'number'
        && typeof obj.imageRight === 'number'
        && typeof obj.imageBottom === 'number';
}

function isOptimizeCopperplateFlowRequest(obj: any): obj is RequestTypes.OptimizeCopperplateFlowRequest {
    return typeof obj === 'object' && obj !== null && obj.type === 'optimizeCopperplateFlow'
        && typeof obj.imageData === 'object' && obj.imageData !== null
        && typeof obj.widthMm === 'number' && Number.isFinite(obj.widthMm) && obj.widthMm > 0
        && typeof obj.heightMm === 'number' && Number.isFinite(obj.heightMm) && obj.heightMm > 0
        && typeof obj.homeX === 'number' && Number.isFinite(obj.homeX)
        && typeof obj.homeY === 'number' && Number.isFinite(obj.homeY)
        && typeof obj.penWidthMm === 'number' && Number.isFinite(obj.penWidthMm) && obj.penWidthMm > 0
        && (obj.timeLimitSec === null || (typeof obj.timeLimitSec === 'number' && Number.isFinite(obj.timeLimitSec) && obj.timeLimitSec > 0))
        && typeof obj.maxBytes === 'number' && Number.isFinite(obj.maxBytes) && obj.maxBytes > 0
        && typeof obj.imageLeft === 'number' && Number.isFinite(obj.imageLeft)
        && typeof obj.imageTop === 'number' && Number.isFinite(obj.imageTop)
        && typeof obj.imageRight === 'number' && Number.isFinite(obj.imageRight)
        && typeof obj.imageBottom === 'number' && Number.isFinite(obj.imageBottom)
        && typeof obj.machine === 'object' && obj.machine !== null
        && typeof obj.machine.topDistance === 'number' && Number.isFinite(obj.machine.topDistance) && obj.machine.topDistance > 0
        && typeof obj.machine.drawSpeed === 'number' && Number.isFinite(obj.machine.drawSpeed) && obj.machine.drawSpeed > 0;
}

const RASTER_STYLES = ['spiral', 'hatch', 'edges', 'contours'];

function isRenderRasterStyleRequest(obj: any): obj is RequestTypes.RenderRasterStyleRequest {
    const numbersIn = (o: any, keys: string[]) => keys.every((k) => typeof o?.[k] === 'number');
    if (!(typeof obj === 'object' && obj !== null && obj.type === 'renderRasterStyle'
        && numbersIn(obj, ['widthMm', 'heightMm', 'homeX', 'homeY'])
        && numbersIn(obj.tone, ['brightness', 'contrast', 'blackPoint', 'whitePoint', 'gamma'])
        && typeof obj.options === 'object' && obj.options !== null
        && RASTER_STYLES.includes(obj.options.style))) {
        return false;
    }
    const o = obj.options;
    switch (o.style) {
        case 'spiral': return numbersIn(o, ['spacing', 'amplitude', 'centerX', 'centerY']) && typeof o.autoCenter === 'boolean';
        case 'hatch': return numbersIn(o, ['spacing', 'layers', 'joinGap']);
        case 'edges': return numbersIn(o, ['edgeThreshold', 'edgeSmoothing', 'minEdgeLength', 'spacing', 'layers', 'joinGap']);
        case 'contours': return numbersIn(o, ['levels', 'smoothing', 'minLength']);
    }
    return false;
}

function isRenderSvgRequest(obj: any): obj is RequestTypes.RenderSVGRequest {
    if (!('type' in obj) || obj.type !== 'renderSvg') return false;
    if (!('svgJson' in obj) || typeof obj.svgJson !== 'string') return false;
    if (!('width' in obj) || typeof obj.width !== 'number') return false;
    if (!('height' in obj) || typeof obj.height !== 'number') return false;
    if (!('svgWidth' in obj) || typeof obj.svgWidth !== 'number') return false;
    if (!('svgHeight' in obj) || typeof obj.svgHeight !== 'number') return false;
    if (!('homeX' in obj) || typeof obj.homeX !== 'number') return false;
    if (!('homeY' in obj) || typeof obj.homeY !== 'number') return false;
    if (!('infillDensity' in obj) || typeof obj.infillDensity !== 'number' || !InfillDensities.includes(obj.infillDensity)) return false;
    if (!('flattenPaths' in obj) || typeof obj.flattenPaths !== 'boolean') return false;
    return true;
}
