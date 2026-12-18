// Multi-stage in-worker perceptual optimizer for Copperplate Flow (single-pen & multi-pen).
//
// Searches jointly over:
// - densityScale (line packing density)
// - Tone curve: gamma, whitePoint, blackPoint, brightness, contrast
// - detailBoost (unsharp perceptual edge detail)
// - flowSmoothness & backgroundAngleDeg (structure-tensor smoothing & fallback sweep)
// - protectHighlights (specular glint protection)
// - colorSaturation (multi-pen OKLab chroma boost)
//
// Always evaluates against the UNMODIFIED source image (never the tone-adjusted field)
// using the multi-scale perceptual score (evaluatePrintScore for single-pen,
// evaluateMultiLayerPrintScore with OKLab color error for multi-pen), while enforcing
// BOTH exact firmware drawing time and ESP32 command byte budgets.
//
// Uses structure-tensor caching + fastDraft (skipping TSP & Bezier fitting) + coarse
// working grids during Stage 1-3 search, then verifies finalists at full production
// resolution with full travel optimization, Bezier curves, and exact firmware timing.

import { LinearSourceField, createLinearSourceField } from './rasterField';
import { PenSpec, resolvePenPhysics } from './penModel';
import {
    CapturedPrintPreview,
    OptimizeFeedback,
    PrintScoreBreakdown,
    ScoreBounds,
    evaluateMultiLayerPrintScore,
    evaluatePrintScore,
} from './printScore';
import {
    CopperplateStructure,
    GeneratedCopperplateFlow,
    computeCopperplateStructure,
    fmtCoord,
    generateCopperplateFlow,
} from './copperplateFlow';
import {
    ColorStructure,
    GeneratedMultiPenCopperplate,
    computeColorStructure,
    generateMultiPenCopperplateFlow,
} from './copperplateColor';
import {
    MachineTimingConfig,
    estimateDrawingSecondsFast,
    measureDrawingSecondsExact,
} from './timing';

export interface OptimizedCopperplateParams {
    densityScale: number;
    flowSmoothness: number;
    detailBoost: number;
    backgroundAngleDeg: number;
    brightness: number;
    contrast: number;
    /** 0..90 (UI slider scale; divided by 100 for generator). */
    blackPoint: number;
    /** 10..100 (UI slider scale; divided by 100 for generator). */
    whitePoint: number;
    gamma: number;
    protectHighlights: boolean;
    plateBorder: boolean;
    /** Multi-pen only (0.5..1.6). */
    colorSaturation?: number;
}

export interface CopperplateOptimizeProgress {
    stage: string;
    evaluations: number;
    best: {
        seconds: number;
        toneError: number;
        colorError?: number;
        densityScale: number;
        flowSmoothness: number;
        backgroundAngleDeg: number;
        gamma: number;
        colorSaturation?: number;
        commandBytes: number;
    } | null;
}

export interface OptimizeCopperplateOptions {
    imageData: ImageData;
    widthMm: number;
    heightMm: number;
    homeX: number;
    homeY: number;
    bounds: ScoreBounds;
    penSpec?: Partial<PenSpec> | null;
    penWidthMm: number;
    /** Optional multi-pen kit specs for color / mixed-tip Copperplate Flow. */
    penSpecs?: Partial<PenSpec>[];
    penSelectionMode?: 'auto' | 'all';
    maxPens?: number;
    colorSaturation?: number;
    machine: MachineTimingConfig;
    /** Drawing time limit in seconds, or null for unlimited time. */
    timeLimitSec: number | null;
    /** Maximum command payload in bytes (per pass in multi-pen mode). */
    maxBytes: number;
    viewingDistanceM?: number;
    /** User's current slider values (evaluated as Stage 0 anchor; plateBorder is preserved). */
    initialParams?: Partial<OptimizedCopperplateParams>;
    /** Locked parameter overrides kept fixed during search. */
    lockedParams?: Partial<OptimizedCopperplateParams>;
    /** Optional user feedback region & issue constraints for iterative refinement. */
    feedback?: OptimizeFeedback | null;
    onProgress?: (progress: CopperplateOptimizeProgress) => void;
}

export interface OptimizeCopperplateAlternative {
    label: 'fast' | 'balanced' | 'quality';
    params: OptimizedCopperplateParams;
    seconds: number;
    commandBytes: number;
    score: PrintScoreBreakdown;
    preview?: CapturedPrintPreview;
    generatedMono?: GeneratedCopperplateFlow;
    generatedMulti?: GeneratedMultiPenCopperplate;
}

export interface OptimizeCopperplateResult {
    bestParams: OptimizedCopperplateParams;
    isMultiPen: boolean;
    generatedMono?: GeneratedCopperplateFlow;
    generatedMulti?: GeneratedMultiPenCopperplate;
    preview?: CapturedPrintPreview;
    /** Primary commands (single-pen commands or first pass commands in multi-pen). */
    commands: string[];
    distance: number;
    drawDistance: number;
    penLiftCount: number;
    commandBytes: number;
    exceedsByteLimit: boolean;
    score: PrintScoreBreakdown;
    seconds: number;
    withinTimeLimit: boolean;
    withinByteLimit: boolean;
    limitedByBudget: boolean;
    evaluations: number;
    estimatedMinPossibleSec: number;
    alternatives: OptimizeCopperplateAlternative[];
}

interface CandidateEval {
    params: OptimizedCopperplateParams;
    seconds: number;
    fastSec: number;
    exactVerified: boolean;
    scoreGridPx: number;
    commandBytes: number;
    score: PrintScoreBreakdown;
    preview?: CapturedPrintPreview;
    generatedMono?: GeneratedCopperplateFlow;
    generatedMulti?: GeneratedMultiPenCopperplate;
}

function roundStep(value: number, step: number, min: number, max: number): number {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const snapped = Math.round(value / step) * step;
    const clamped = Math.max(lo, Math.min(hi, snapped));
    return Number(clamped.toFixed(3));
}

function snapAngle15(deg: number): number {
    // Wrap into [-90, 90] and snap to 15-degree UI steps.
    let a = ((deg + 90) % 180 + 180) % 180 - 90;
    a = Math.round(a / 15) * 15;
    if (a < -90) a = -90;
    if (a > 90) a = 90;
    return a === 0 ? 0 : a;
}

function paramKey(p: OptimizedCopperplateParams, isMultiPen: boolean): string {
    return [
        p.densityScale.toFixed(2),
        p.flowSmoothness.toFixed(1),
        p.detailBoost.toFixed(2),
        p.backgroundAngleDeg,
        p.brightness,
        p.contrast,
        p.blackPoint,
        p.whitePoint,
        p.gamma.toFixed(1),
        p.protectHighlights ? 1 : 0,
        p.plateBorder ? 1 : 0,
        isMultiPen ? (p.colorSaturation ?? 1.05).toFixed(2) : '-',
    ].join('|');
}

function normalizeCandidate(
    raw: OptimizedCopperplateParams,
    lockedParams: Partial<OptimizedCopperplateParams>,
    isMultiPen: boolean,
    preservePlateBorder: boolean,
): OptimizedCopperplateParams {
    const merged: OptimizedCopperplateParams = {
        ...raw,
        ...lockedParams,
        plateBorder: preservePlateBorder,
    };

    let blackPoint = lockedParams.blackPoint !== undefined
        ? Number(lockedParams.blackPoint)
        : roundStep(merged.blackPoint, 5, 0, 90);
    let whitePoint = lockedParams.whitePoint !== undefined
        ? Number(lockedParams.whitePoint)
        : roundStep(merged.whitePoint, 5, 10, 100);

    // Maintain blackPoint <= whitePoint - 5 unless both are explicitly locked.
    if (blackPoint > whitePoint - 5) {
        if (lockedParams.blackPoint === undefined && lockedParams.whitePoint !== undefined) {
            blackPoint = Math.max(0, roundStep(whitePoint - 5, 5, 0, 90));
        } else if (lockedParams.whitePoint === undefined) {
            whitePoint = Math.min(100, roundStep(blackPoint + 5, 5, 10, 100));
        }
    }

    const out: OptimizedCopperplateParams = {
        densityScale: lockedParams.densityScale !== undefined
            ? Number(lockedParams.densityScale)
            : roundStep(merged.densityScale, 0.05, 0.6, 1.5),
        flowSmoothness: lockedParams.flowSmoothness !== undefined
            ? Number(lockedParams.flowSmoothness)
            : roundStep(merged.flowSmoothness, 0.1, 0.5, 2.0),
        detailBoost: lockedParams.detailBoost !== undefined
            ? Number(lockedParams.detailBoost)
            : roundStep(merged.detailBoost, 0.02, 0, 0.5),
        backgroundAngleDeg: lockedParams.backgroundAngleDeg !== undefined
            ? Number(lockedParams.backgroundAngleDeg)
            : snapAngle15(merged.backgroundAngleDeg),
        brightness: lockedParams.brightness !== undefined
            ? Number(lockedParams.brightness)
            : roundStep(merged.brightness, 5, -100, 100),
        contrast: lockedParams.contrast !== undefined
            ? Number(lockedParams.contrast)
            : roundStep(merged.contrast, 5, -100, 100),
        blackPoint,
        whitePoint,
        gamma: lockedParams.gamma !== undefined
            ? Number(lockedParams.gamma)
            : roundStep(merged.gamma, 0.1, 0.3, 3.0),
        protectHighlights: lockedParams.protectHighlights !== undefined
            ? Boolean(lockedParams.protectHighlights)
            : Boolean(merged.protectHighlights),
        plateBorder: preservePlateBorder,
    };

    if (isMultiPen) {
        out.colorSaturation = lockedParams.colorSaturation !== undefined
            ? Number(lockedParams.colorSaturation)
            : roundStep(merged.colorSaturation ?? 1.05, 0.05, 0.5, 1.6);
    }

    return out;
}

/**
 * Full-parameter multi-stage perceptual optimizer for Copperplate Flow (single-pen & multi-pen).
 */
export function optimizeCopperplateFlow(
    options: OptimizeCopperplateOptions,
    precomputedSource?: LinearSourceField,
): OptimizeCopperplateResult {
    const {
        imageData,
        widthMm,
        heightMm,
        homeX,
        homeY,
        bounds,
        penSpec,
        penWidthMm,
        penSpecs,
        penSelectionMode = 'auto',
        maxPens = 4,
        colorSaturation: initialColorSat,
        machine,
        timeLimitSec,
        maxBytes,
        viewingDistanceM,
        initialParams = {},
        lockedParams = {},
        feedback = null,
        onProgress,
    } = options;

    const isMultiPen = Boolean(penSpecs && penSpecs.length > 0);
    const resolvedMultiSpecs: PenSpec[] = isMultiPen
        ? penSpecs!.map((s) => resolvePenPhysics(s, penWidthMm).spec)
        : [];
    const physics = resolvePenPhysics(penSpec, penWidthMm);
    const finestWidthMm = isMultiPen
        ? resolvedMultiSpecs.reduce((m, s) => Math.min(m, s.tipWidthMm), 5.0)
        : physics.effectiveWidthMm;

    const source = precomputedSource ?? createLinearSourceField(imageData, widthMm, heightMm);

    const activeAreaMm2 = Math.max(1, (bounds.right - bounds.left) * (bounds.bottom - bounds.top));
    const cruiseMmPerSec = Math.max(10, Math.min(machine.drawSpeed, 1400) / 50);
    const layerFactor = isMultiPen ? Math.max(1, Math.min(maxPens, resolvedMultiSpecs.length) * 0.65) : 1;
    const estimatedMinPossibleSec = Math.max(
        5,
        (activeAreaMm2 * Math.max(0.05, source.meanDarkness * 0.55) * layerFactor) /
            (Math.max(0.2, finestWidthMm) * cruiseMmPerSec),
    );

    const preservePlateBorder = Boolean(lockedParams.plateBorder ?? initialParams.plateBorder ?? false);
    const applyLocks = (p: OptimizedCopperplateParams) =>
        normalizeCandidate(p, lockedParams, isMultiPen, preservePlateBorder);

    const startParams = applyLocks({
        densityScale: initialParams.densityScale ?? 1.2,
        flowSmoothness: initialParams.flowSmoothness ?? 1.0,
        detailBoost: initialParams.detailBoost ?? 0.22,
        backgroundAngleDeg: initialParams.backgroundAngleDeg ?? -30,
        brightness: initialParams.brightness ?? 0,
        contrast: initialParams.contrast ?? 0,
        blackPoint: initialParams.blackPoint ?? 5,
        whitePoint: initialParams.whitePoint ?? 90,
        gamma: initialParams.gamma ?? 0.9,
        protectHighlights: initialParams.protectHighlights ?? true,
        plateBorder: preservePlateBorder,
        ...(isMultiPen ? { colorSaturation: initialParams.colorSaturation ?? initialColorSat ?? 1.05 } : {}),
    });

    const hasTimeLimit =
        timeLimitSec !== null &&
        timeLimitSec !== undefined &&
        Number.isFinite(timeLimitSec) &&
        timeLimitSec > 0;
    const effectiveTimeLimitSec = hasTimeLimit ? timeLimitSec : Infinity;
    const effectiveMaxBytes = maxBytes;

    // Keep working grid at full production resolution during search so LiveInkCanvas /
    // LiveRgbInkCanvas ink deposition matches final output exactly (zero coarse-grid bias).
    // Score grid also stays at high resolution (560 mono / 500 multi) so SSIM preserves fine
    // facial features accurately at virtually the same cost as 360px.
    const fullWorkGridPx = isMultiPen ? 1300 : 1400;
    const coarseScoreGridPx = isMultiPen ? 500 : 560;
    const fullScoreGridPx = isMultiPen ? 560 : 640;

    // Structure-tensor caches keyed by (flowSmoothness, backgroundAngleDeg, maxGridPx) for mono
    // and (flowSmoothness, maxGridPx) for multi-pen (backgroundAngleDeg blends cheaply inside analyzeColorFields).
    const monoStructCache = new Map<string, CopperplateStructure>();
    const colorStructCache = new Map<string, ColorStructure>();

    const getMonoStructure = (flowSmoothness: number, backgroundAngleDeg: number, maxGridPx: number): CopperplateStructure => {
        const key = `${flowSmoothness.toFixed(1)}|${backgroundAngleDeg}|${maxGridPx}`;
        let st = monoStructCache.get(key);
        if (!st) {
            st = computeCopperplateStructure(
                source,
                widthMm,
                heightMm,
                bounds,
                flowSmoothness,
                backgroundAngleDeg,
                maxGridPx,
            );
            monoStructCache.set(key, st);
        }
        return st;
    };

    const getColorStructure = (flowSmoothness: number, maxGridPx: number): ColorStructure => {
        const key = `${flowSmoothness.toFixed(1)}|${maxGridPx}`;
        let st = colorStructCache.get(key);
        if (!st) {
            st = computeColorStructure(
                source,
                finestWidthMm,
                widthMm,
                heightMm,
                bounds,
                flowSmoothness,
                maxGridPx,
            );
            colorStructCache.set(key, st);
        }
        return st;
    };

    const seen = new Map<string, CandidateEval>();
    const allEvals: CandidateEval[] = [];

    // Fast-draft surrogate calibration against exact full renders (TSP + Bezier).
    // In fastDraft mode, pen-up travel and polyline vertex counts are higher than final output,
    // so we estimate draw-based time and Bezier-compressed bytes, then refine on exact verification.
    let timeScaleCalibration = 1.0;
    let timeCalibrated = false;
    let byteScaleCalibration = 0.58;
    let byteCalibrated = false;

    const estSeconds = (ev: CandidateEval) =>
        ev.exactVerified ? ev.seconds : ev.fastSec * timeScaleCalibration;

    const fitsBudget = (ev: CandidateEval, margin = 1.0) =>
        (!hasTimeLimit || estSeconds(ev) <= effectiveTimeLimitSec * margin) &&
        ev.commandBytes <= effectiveMaxBytes;

    const bestFeasible = (): CandidateEval | null => {
        let best: CandidateEval | null = null;
        for (const ev of allEvals) {
            if (!fitsBudget(ev)) continue;
            if (!best || ev.score.total < best.score.total) best = ev;
        }
        return best;
    };

    const rankQuality = (ev: CandidateEval): number => {
        const bytePenalty =
            ev.commandBytes > effectiveMaxBytes
                ? 0.5 * ((ev.commandBytes - effectiveMaxBytes) / Math.max(1, effectiveMaxBytes))
                : 0;
        return ev.score.total + bytePenalty;
    };

    // Time penalty is ONLY applied when choosing line packing density (densityScale).
    // Tone, contrast, gamma, whitePoint, detail, color saturation, and flow parameters
    // are always ranked by pure perceptual quality so the optimizer never bleaches an
    // image white to shave drawing time.
    const rankDensity = (ev: CandidateEval): number => {
        const sec = estSeconds(ev);
        const timePenalty =
            hasTimeLimit && sec > effectiveTimeLimitSec
                ? 0.45 * ((sec - effectiveTimeLimitSec) / Math.max(1, effectiveTimeLimitSec))
                : 0;
        return rankQuality(ev) + timePenalty;
    };

    const report = (stage: string) => {
        if (!onProgress) return;
        const b =
            bestFeasible() ??
            (allEvals.length > 0 ? [...allEvals].sort((a, b2) => rankQuality(a) - rankQuality(b2))[0] : null);
        onProgress({
            stage,
            evaluations: allEvals.length,
            best: b
                ? {
                    seconds: estSeconds(b),
                    toneError: b.score.total,
                    colorError: b.score.colorError,
                    densityScale: b.params.densityScale,
                    flowSmoothness: b.params.flowSmoothness,
                    backgroundAngleDeg: b.params.backgroundAngleDeg,
                    gamma: b.params.gamma,
                    colorSaturation: b.params.colorSaturation,
                    commandBytes: b.commandBytes,
                }
                : null,
        });
    };

    const fastSurrogateSeconds = (drawDistance: number, penLiftCount: number, strokeCount: number): number => {
        // drawDistance is invariant to TSP stroke ordering; estimate post-TSP travel as ~25% of drawDistance
        // and post-chaining pen lifts as ~70% of draft lifts.
        const estTravelDistance = drawDistance * 1.25;
        const estLifts = Math.max(1, Math.round(penLiftCount * 0.7));
        const estSegments = Math.max(1, Math.round(strokeCount * 4));
        return estimateDrawingSecondsFast(estTravelDistance, estSegments, estLifts, machine);
    };

    const evaluateCandidate = (
        rawParams: OptimizedCopperplateParams,
        stage: string,
        fullVerify: boolean,
    ): CandidateEval => {
        const params = applyLocks(rawParams);
        const key = paramKey(params, isMultiPen);
        const existing = seen.get(key);
        if (existing && (!fullVerify || existing.exactVerified)) {
            return existing;
        }

        const scoreGridPx = fullVerify ? fullScoreGridPx : coarseScoreGridPx;
        const workGridPx = fullWorkGridPx;

        let seconds: number;
        let fastSec: number;
        let commandBytes: number;
        let score: PrintScoreBreakdown;
        let preview: CapturedPrintPreview | undefined;
        let generatedMono: GeneratedCopperplateFlow | undefined;
        let generatedMulti: GeneratedMultiPenCopperplate | undefined;

        if (isMultiPen) {
            const preStruct = getColorStructure(params.flowSmoothness, workGridPx);
            const gen = generateMultiPenCopperplateFlow(
                source,
                resolvedMultiSpecs,
                {
                    widthMm,
                    heightMm,
                    homeX,
                    homeY,
                    bounds,
                    brightness: params.brightness,
                    contrast: params.contrast,
                    blackPoint: params.blackPoint / 100,
                    whitePoint: params.whitePoint / 100,
                    gamma: params.gamma,
                    detailBoost: params.detailBoost,
                    densityScale: params.densityScale,
                    flowSmoothness: params.flowSmoothness,
                    backgroundAngleDeg: params.backgroundAngleDeg,
                    protectHighlights: params.protectHighlights,
                    plateBorder: params.plateBorder,
                    penSelectionMode,
                    maxPens,
                    colorSaturation: params.colorSaturation ?? 1.05,
                    maxBytes: effectiveMaxBytes,
                },
                () => {},
                {
                    precomputedStructure: preStruct,
                    fastDraft: !fullVerify,
                    maxGridPx: workGridPx,
                },
            );

            const totalStrokes = gen.layers.reduce((acc, l) => acc + l.strokeCount, 0);
            fastSec = fastSurrogateSeconds(gen.drawDistance, gen.penLiftCount, totalStrokes);
            if (fullVerify) {
                seconds = gen.layers.reduce(
                    (acc, l) => acc + measureDrawingSecondsExact(l.commands, machine),
                    0,
                );
                if (fastSec > 1) {
                    const ratio = seconds / fastSec;
                    timeScaleCalibration = timeCalibrated ? 0.5 * timeScaleCalibration + 0.5 * ratio : ratio;
                    timeCalibrated = true;
                }
                commandBytes = gen.maxLayerBytes;
                if (existing && !existing.exactVerified && existing.commandBytes > 100) {
                    // Calibrate fast-draft -> full-Bezier byte ratio when upgrading a draft candidate.
                    const draftBytes = existing.commandBytes / Math.max(0.1, byteScaleCalibration);
                    if (draftBytes > 100) {
                        const br = Math.max(0.25, Math.min(1.1, commandBytes / draftBytes));
                        byteScaleCalibration = byteCalibrated ? 0.5 * byteScaleCalibration + 0.5 * br : br;
                        byteCalibrated = true;
                    }
                }
            } else {
                seconds = fastSec * timeScaleCalibration;
                commandBytes = Math.round(gen.maxLayerBytes * byteScaleCalibration);
            }

            score = evaluateMultiLayerPrintScore(
                gen.layers.map((l) => ({ commands: l.commands, physics: resolvePenPhysics(l.pen) })),
                source,
                {
                    bounds,
                    viewingDistanceM,
                    maxGridPx: scoreGridPx,
                    maxPxPerMm: fullVerify ? 1.8 : 1.5,
                    feedback,
                    ...(fullVerify
                        ? {
                              previewMaxPx: 360,
                              onPreview: (p) => {
                                  preview = p;
                              },
                          }
                        : {}),
                },
            );
            if (fullVerify) generatedMulti = gen;
        } else {
            const preStruct = getMonoStructure(params.flowSmoothness, params.backgroundAngleDeg, workGridPx);
            const gen = generateCopperplateFlow(
                source,
                physics,
                {
                    widthMm,
                    heightMm,
                    homeX,
                    homeY,
                    bounds,
                    brightness: params.brightness,
                    contrast: params.contrast,
                    blackPoint: params.blackPoint / 100,
                    whitePoint: params.whitePoint / 100,
                    gamma: params.gamma,
                    detailBoost: params.detailBoost,
                    densityScale: params.densityScale,
                    flowSmoothness: params.flowSmoothness,
                    backgroundAngleDeg: params.backgroundAngleDeg,
                    protectHighlights: params.protectHighlights,
                    plateBorder: params.plateBorder,
                    maxBytes: effectiveMaxBytes,
                },
                () => {},
                {
                    precomputedStructure: preStruct,
                    fastDraft: !fullVerify,
                    maxGridPx: workGridPx,
                },
            );

            fastSec = fastSurrogateSeconds(gen.drawDistance, gen.penLiftCount, gen.strokeCount);
            if (fullVerify) {
                seconds = measureDrawingSecondsExact(gen.commands, machine);
                if (fastSec > 1) {
                    const ratio = seconds / fastSec;
                    timeScaleCalibration = timeCalibrated ? 0.5 * timeScaleCalibration + 0.5 * ratio : ratio;
                    timeCalibrated = true;
                }
                commandBytes = gen.commandBytes;
                if (existing && !existing.exactVerified && existing.commandBytes > 100) {
                    const draftBytes = existing.commandBytes / Math.max(0.1, byteScaleCalibration);
                    if (draftBytes > 100) {
                        const br = Math.max(0.25, Math.min(1.1, commandBytes / draftBytes));
                        byteScaleCalibration = byteCalibrated ? 0.5 * byteScaleCalibration + 0.5 * br : br;
                        byteCalibrated = true;
                    }
                }
            } else {
                seconds = fastSec * timeScaleCalibration;
                commandBytes = Math.round(gen.commandBytes * byteScaleCalibration);
            }

            score = evaluatePrintScore(gen.commands, source, physics, {
                bounds,
                viewingDistanceM,
                maxGridPx: scoreGridPx,
                maxPxPerMm: fullVerify ? 2.0 : 1.75,
                feedback,
                ...(fullVerify
                    ? {
                          previewMaxPx: 360,
                          onPreview: (p) => {
                              preview = p;
                          },
                      }
                    : {}),
            });
            if (fullVerify) generatedMono = gen;
        }

        const ev: CandidateEval = {
            params,
            seconds,
            fastSec,
            exactVerified: fullVerify,
            scoreGridPx,
            commandBytes,
            score,
            preview,
            generatedMono,
            generatedMulti,
        };

        seen.set(key, ev);
        if (!existing) {
            allEvals.push(ev);
        } else {
            const idx = allEvals.indexOf(existing);
            if (idx >= 0) allEvals[idx] = ev;
        }
        report(stage);
        return ev;
    };

    // -----------------------------------------------------------------------
    // Stage 0: Anchor evaluations (starting settings + neutral baseline + auto-levels).
    // When a time limit is active, run 1 full exact calibration render on the start
    // anchor so surrogate time estimates stay accurate throughout Stage 1-3.
    // Anchors are compared by pure perceptual quality (rankQuality) so previously
    // bleached/extreme slider values are always escaped.
    // -----------------------------------------------------------------------
    report('Analyzing image');
    const startEv = evaluateCandidate(
        startParams,
        hasTimeLimit ? 'Calibrating timing' : 'Evaluating current settings',
        hasTimeLimit,
    );

    const neutralAnchor = applyLocks({
        ...startParams,
        brightness: 0,
        contrast: 0,
        blackPoint: 5,
        whitePoint: 90,
        gamma: 0.9,
        detailBoost: 0.22,
        densityScale: startParams.densityScale,
        ...(isMultiPen ? { colorSaturation: 1.05 } : {}),
    });
    const autoLevelsAnchor = applyLocks({
        ...startParams,
        brightness: 0,
        contrast: 0,
        blackPoint: roundStep(source.suggestedBlackPoint, 5, 0, 90),
        whitePoint: roundStep(source.suggestedWhitePoint, 5, 10, 100),
        gamma: 1.0,
        detailBoost: 0.30,
        densityScale: startParams.densityScale,
        ...(isMultiPen ? { colorSaturation: 1.05 } : {}),
    });
    const anchors = isMultiPen
        ? [neutralAnchor, autoLevelsAnchor]
        : [
            neutralAnchor,
            autoLevelsAnchor,
            applyLocks({
                ...startParams,
                brightness: 0,
                contrast: 0,
                blackPoint: 0,
                whitePoint: 100,
                gamma: 1.1,
                detailBoost: 0.36,
                densityScale: startParams.densityScale,
            }),
        ];

    let currentBest = startEv;
    for (const anchor of anchors) {
        const ev = evaluateCandidate(anchor, 'Testing tone baselines', false);
        if (rankQuality(ev) < rankQuality(currentBest)) currentBest = ev;
    }

    const refineCoordinate = <K extends keyof OptimizedCopperplateParams>(
        key: K,
        values: OptimizedCopperplateParams[K][],
        stageLabel: string,
        rankFn: (ev: CandidateEval) => number = rankQuality,
    ) => {
        if (lockedParams[key] !== undefined) return;
        const base = currentBest.params;
        let best = currentBest;
        for (const v of values) {
            if (base[key] === v) continue;
            const ev = evaluateCandidate({ ...base, [key]: v }, stageLabel, false);
            if (rankFn(ev) < rankFn(best)) best = ev;
        }
        currentBest = best;
    };

    // -----------------------------------------------------------------------
    // Stage 1A: Pick budget-feasible line density FIRST (only stage that trades
    // time against detail). If a tight time limit cannot be met even at 0.65,
    // test 0.60 so subsequent tone/color/flow tuning optimizes faithfully at 0.60.
    // -----------------------------------------------------------------------
    const fbIssues = new Set(feedback?.issues ?? []);
    const wantsLighterOrSofter = fbIssues.has('tooDark') || fbIssues.has('harshLines');
    const wantsDarkerOrSharper = fbIssues.has('tooLight') || fbIssues.has('moreDetail');

    const densityGrid = isMultiPen
        ? (hasTimeLimit || wantsLighterOrSofter ? [0.65, 0.85, 1.05, 1.25, 1.40] : [0.90, 1.15, 1.40])
        : (hasTimeLimit || wantsLighterOrSofter ? [0.65, 0.85, 1.05, 1.25, 1.45] : [0.85, 1.05, 1.20, 1.35, 1.50]);
    refineCoordinate('densityScale', densityGrid, 'Tuning line density', rankDensity);
    if (
        hasTimeLimit &&
        lockedParams.densityScale === undefined &&
        estSeconds(currentBest) > effectiveTimeLimitSec &&
        currentBest.params.densityScale > 0.6
    ) {
        refineCoordinate('densityScale', [0.6], 'Checking minimum density', rankDensity);
    }

    // -----------------------------------------------------------------------
    // Stage 1B: Tone Curve, Detail, Color Saturation (pure perceptual quality!)
    // -----------------------------------------------------------------------
    const gammaGrid = isMultiPen
        ? wantsLighterOrSofter
            ? [0.85, 1.05, 1.25, 1.45]
            : wantsDarkerOrSharper
                ? [0.70, 0.85, 1.00, 1.20]
                : [0.80, 1.00, 1.25]
        : [0.7, 0.9, 1.1, 1.3, 1.6];
    refineCoordinate('gamma', gammaGrid, 'Tuning tonal gamma');
    refineCoordinate(
        'detailBoost',
        isMultiPen ? [0.10, 0.28, 0.44] : [0.06, 0.24, 0.44],
        'Tuning edge detail',
    );
    if (isMultiPen) {
        refineCoordinate(
            'colorSaturation',
            [0.85, 1.05, 1.25, 1.45],
            'Tuning color saturation',
        );
    }
    const contrastGrid = isMultiPen
        ? wantsLighterOrSofter
            ? [-25, -10, 0, 15]
            : [-10, 0, 15]
        : wantsLighterOrSofter
            ? [-30, -15, 0, 15]
            : [-15, 0, 15, 30];
    refineCoordinate('contrast', contrastGrid, 'Tuning contrast');
    refineCoordinate(
        'whitePoint',
        isMultiPen ? [90, 95, 100] : [85, 90, 95, 100],
        'Tuning highlights',
    );
    if (!isMultiPen || wantsLighterOrSofter || wantsDarkerOrSharper) {
        refineCoordinate('brightness', [-10, 0, 10, 20], 'Tuning brightness');
    }
    if (!isMultiPen) {
        refineCoordinate('blackPoint', [0, 5, 15], 'Tuning shadow depth');
    }
    if (lockedParams.protectHighlights === undefined) {
        const ev = evaluateCandidate(
            { ...currentBest.params, protectHighlights: !currentBest.params.protectHighlights },
            'Checking highlight glints',
            false,
        );
        if (rankQuality(ev) < rankQuality(currentBest)) currentBest = ev;
    }

    // -----------------------------------------------------------------------
    // Stage 2: Flow Geometry (flowSmoothness & backgroundAngleDeg)
    // -----------------------------------------------------------------------
    refineCoordinate(
        'flowSmoothness',
        isMultiPen ? (wantsLighterOrSofter ? [0.8, 1.1, 1.4, 1.7] : [0.7, 1.0, 1.4]) : [0.7, 1.0, 1.3, 1.6],
        'Tuning flow smoothness',
    );

    if (lockedParams.backgroundAngleDeg === undefined) {
        const angleSet = new Set<number>();
        for (const a of source.candidateAnglesDeg) angleSet.add(snapAngle15(a));
        for (const fallback of [-30, 0, 30, 45]) angleSet.add(fallback);
        const angleList = Array.from(angleSet).slice(0, isMultiPen ? 3 : 4);
        refineCoordinate('backgroundAngleDeg', angleList, 'Tuning sweep angle');
    }

    // -----------------------------------------------------------------------
    // Stage 3: Coupled Local Polish on Winning Structure (cached structure!)
    // -----------------------------------------------------------------------
    if (!isMultiPen) {
        if (lockedParams.densityScale === undefined) {
            const d = currentBest.params.densityScale;
            const localD = [roundStep(d - 0.1, 0.05, 0.6, 1.5), roundStep(d + 0.1, 0.05, 0.6, 1.5)];
            refineCoordinate('densityScale', localD, 'Polishing density', rankDensity);
        }
        if (lockedParams.gamma === undefined) {
            const g = currentBest.params.gamma;
            const localG = [roundStep(g - 0.1, 0.1, 0.3, 3.0), roundStep(g + 0.1, 0.1, 0.3, 3.0)];
            refineCoordinate('gamma', localG, 'Polishing tone curve');
        }
        if (lockedParams.detailBoost === undefined) {
            const db = currentBest.params.detailBoost;
            const localDb = [roundStep(db - 0.06, 0.02, 0, 0.5), roundStep(db + 0.06, 0.02, 0, 0.5)];
            refineCoordinate('detailBoost', localDb, 'Polishing edge detail');
        }
    }

    // -----------------------------------------------------------------------
    // Stage 4: Full-Resolution Verification + Budget Backoff + Pareto Alternatives
    // -----------------------------------------------------------------------
    // Because Stages 1-3 already run at full working grid resolution, draft scores match
    // final scores tightly; verifying top 1 (multi-pen) or top 2 (mono) finalists avoids
    // redundant TSP + Bezier passes while still guaranteeing exact timing & byte counts.
    const maxFinalists = isMultiPen ? 1 : 2;
    const finalistMap = new Map<string, CandidateEval>();

    finalistMap.set(paramKey(currentBest.params, isMultiPen), currentBest);
    for (const ev of allEvals
        .filter((e) => fitsBudget(e))
        .sort((a, b) => a.score.total - b.score.total)) {
        if (finalistMap.size >= maxFinalists) break;
        finalistMap.set(paramKey(ev.params, isMultiPen), ev);
    }

    const verified: CandidateEval[] = [];
    for (const f of finalistMap.values()) {
        verified.push(evaluateCandidate(f.params, 'Verifying at full quality', true));
    }

    let winner =
        verified
            .filter((ev) => fitsBudget(ev))
            .sort((a, b) => a.score.total - b.score.total)[0] ?? null;

    // Smooth density backoff if verified finalist exceeds time or ESP32 byte budget.
    // Only densityScale steps down — faithful tone, color, and flow settings stay intact.
    const bestOverallVerified = verified.slice().sort((a, b) => a.score.total - b.score.total)[0];
    const needsBackoff =
        !winner ||
        (bestOverallVerified &&
            !fitsBudget(bestOverallVerified) &&
            bestOverallVerified.score.total < winner.score.total - 0.03);

    if (needsBackoff && lockedParams.densityScale === undefined) {
        const anchor = bestOverallVerified ?? currentBest;
        let curDensity = anchor.params.densityScale;
        let curSec = anchor.seconds;
        let curBytes = anchor.commandBytes;

        for (let attempt = 0; attempt < 4; attempt++) {
            if ((!hasTimeLimit || curSec <= effectiveTimeLimitSec) && curBytes <= effectiveMaxBytes) break;
            const timeRatio = hasTimeLimit ? curSec / Math.max(1, effectiveTimeLimitSec) : 0;
            const byteRatio = curBytes / Math.max(1, effectiveMaxBytes);
            const neededFactor = Math.max(timeRatio, byteRatio, 1.15);

            const scaled = curDensity / Math.min(1.45, Math.pow(neededFactor, 0.75));
            const nextDensity = roundStep(Math.min(curDensity - 0.05, scaled), 0.05, 0.6, curDensity);
            if (nextDensity >= curDensity) break;

            const cand = evaluateCandidate(
                { ...anchor.params, densityScale: nextDensity },
                'Fitting time & size budget',
                true,
            );
            verified.push(cand);
            if (fitsBudget(cand)) {
                if (!winner || cand.score.total < winner.score.total) winner = cand;
                break;
            }
            curDensity = nextDensity;
            curSec = cand.seconds;
            curBytes = cand.commandBytes;
        }
    }

    let lightestVerified: CandidateEval | null = null;
    if (!winner && lockedParams.densityScale === undefined) {
        lightestVerified = evaluateCandidate(
            { ...currentBest.params, densityScale: 0.6 },
            'Checking fastest fallback',
            true,
        );
        verified.push(lightestVerified);
        if (fitsBudget(lightestVerified)) winner = lightestVerified;
    }

    if (!winner) {
        // Time limit is physically unattainable even at minimum density (0.6).
        // Prefer the faithful high-quality render at minimum density (within byte limit)
        // rather than picking a bleached low-ink candidate.
        if (lightestVerified && lightestVerified.commandBytes <= effectiveMaxBytes) {
            winner = lightestVerified;
        } else {
            const byteOk = verified.filter((ev) => ev.commandBytes <= effectiveMaxBytes);
            const pool = byteOk.length > 0 ? byteOk : verified;
            const minDensity = pool.reduce((m, ev) => Math.min(m, ev.params.densityScale), Infinity);
            const atMinDensity = pool.filter((ev) => ev.params.densityScale <= minDensity + 0.05);
            winner = atMinDensity.reduce((a, b) => (b.score.total < a.score.total ? b : a));
        }
    }

    if (!winner.exactVerified || (!winner.generatedMono && !winner.generatedMulti)) {
        winner = evaluateCandidate(winner.params, 'Finalizing render', true);
    }

    const limitedByBudget =
        !fitsBudget(winner) ||
        allEvals.some((ev) => !fitsBudget(ev) && ev.score.total < winner!.score.total - 0.005);

    // Build up to 3 strictly verified, strictly in-budget Pareto alternatives (fast / balanced / quality).
    const verifiedFeasible = verified.filter((ev) => ev.exactVerified && fitsBudget(ev));
    let fastCandidate = allEvals
        .filter((ev) => fitsBudget(ev) && estSeconds(ev) < winner!.seconds * 0.85)
        .sort((a, b) => estSeconds(a) - estSeconds(b))[0];

    if (
        !fastCandidate &&
        fitsBudget(winner!) &&
        lockedParams.densityScale === undefined &&
        winner!.params.densityScale >= 0.90
    ) {
        const fastDensity = roundStep(
            Math.max(0.65, winner!.params.densityScale - (isMultiPen ? 0.35 : 0.30)),
            0.05,
            0.6,
            1.5,
        );
        if (fastDensity < winner!.params.densityScale - 0.1) {
            fastCandidate = {
                ...winner!,
                params: { ...winner!.params, densityScale: fastDensity },
                exactVerified: false,
            };
        }
    }

    if (
        fastCandidate &&
        !verifiedFeasible.some((v) => paramKey(v.params, isMultiPen) === paramKey(fastCandidate!.params, isMultiPen))
    ) {
        const checkedFast = evaluateCandidate(fastCandidate.params, 'Verifying fast preset', true);
        if (fitsBudget(checkedFast)) {
            verifiedFeasible.push(checkedFast);
            if (!fitsBudget(winner!)) winner = checkedFast;
        }
    }

    const alternatives: OptimizeCopperplateAlternative[] = [];
    if (verifiedFeasible.length > 0 && fitsBudget(winner!)) {
        const highestQ = winner!;
        const fastest = verifiedFeasible.reduce((a, b) => (b.seconds < a.seconds ? b : a));
        if (
            paramKey(fastest.params, isMultiPen) !== paramKey(highestQ.params, isMultiPen) &&
            fastest.seconds < highestQ.seconds * 0.92
        ) {
            alternatives.push({
                label: 'fast',
                params: fastest.params,
                seconds: fastest.seconds,
                commandBytes: fastest.commandBytes,
                score: fastest.score,
                preview: fastest.preview,
                generatedMono: fastest.generatedMono,
                generatedMulti: fastest.generatedMulti,
            });
        }

        const midTime = (fastest.seconds + highestQ.seconds) * 0.5;
        const midScale = hasTimeLimit
            ? Math.max(1, effectiveTimeLimitSec)
            : Math.max(1, highestQ.seconds - fastest.seconds);
        const balanced = verifiedFeasible
            .filter(
                (ev) =>
                    paramKey(ev.params, isMultiPen) !== paramKey(fastest.params, isMultiPen) &&
                    paramKey(ev.params, isMultiPen) !== paramKey(highestQ.params, isMultiPen) &&
                    ev.seconds < highestQ.seconds * 0.95 &&
                    ev.seconds > fastest.seconds * 1.05,
            )
            .sort(
                (a, b) =>
                    a.score.total +
                    (0.05 * Math.abs(a.seconds - midTime)) / midScale -
                    (b.score.total + (0.05 * Math.abs(b.seconds - midTime)) / midScale),
            )[0];
        if (balanced) {
            alternatives.push({
                label: 'balanced',
                params: balanced.params,
                seconds: balanced.seconds,
                commandBytes: balanced.commandBytes,
                score: balanced.score,
                preview: balanced.preview,
                generatedMono: balanced.generatedMono,
                generatedMulti: balanced.generatedMulti,
            });
        }

        alternatives.push({
            label: 'quality',
            params: highestQ.params,
            seconds: highestQ.seconds,
            commandBytes: highestQ.commandBytes,
            score: highestQ.score,
            preview: highestQ.preview,
            generatedMono: highestQ.generatedMono,
            generatedMulti: highestQ.generatedMulti,
        });
    }

    if (isMultiPen && winner.generatedMulti) {
        const gen = winner.generatedMulti;
        const primaryCommands = gen.layers[0]?.commands ?? ['d0.0', `h${fmtCoord(heightMm)}`, 'p0'];
        return {
            bestParams: winner.params,
            isMultiPen: true,
            generatedMulti: gen,
            preview: winner.preview,
            commands: primaryCommands,
            distance: gen.distance,
            drawDistance: gen.drawDistance,
            penLiftCount: gen.penLiftCount,
            commandBytes: gen.maxLayerBytes,
            exceedsByteLimit: gen.exceedsByteLimit,
            score: winner.score,
            seconds: winner.seconds,
            withinTimeLimit: !hasTimeLimit || winner.seconds <= effectiveTimeLimitSec,
            withinByteLimit: winner.commandBytes <= effectiveMaxBytes,
            limitedByBudget,
            evaluations: allEvals.length,
            estimatedMinPossibleSec,
            alternatives,
        };
    }

    const gen = winner.generatedMono!;
    return {
        bestParams: winner.params,
        isMultiPen: false,
        generatedMono: gen,
        preview: winner.preview,
        commands: gen.commands,
        distance: gen.distance,
        drawDistance: gen.drawDistance,
        penLiftCount: gen.penLiftCount,
        commandBytes: gen.commandBytes,
        exceedsByteLimit: gen.exceedsByteLimit,
        score: winner.score,
        seconds: winner.seconds,
        withinTimeLimit: !hasTimeLimit || winner.seconds <= effectiveTimeLimitSec,
        withinByteLimit: winner.commandBytes <= effectiveMaxBytes,
        limitedByBudget,
        evaluations: allEvals.length,
        estimatedMinPossibleSec,
        alternatives,
    };
}
