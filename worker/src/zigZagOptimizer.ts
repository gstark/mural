// Multi-stage in-worker full-parameter optimizer for Raster Zig-Zag.
//
// Searches jointly over:
// - lineSpacing (pen-scaled feasible range)
// - modulation ('hybrid' | 'amplitude' | 'frequency')
// - maxAmplitudeRatio, minPitchScale
// - angle (Sobel structure-tensor candidates + 0 / 45 / -45)
// - liftOnBackground & whiteLiftThreshold
// - gamma, contrast, blackPoint, whitePoint, detailBoost
// - continuousPath
//
// Always evaluates against the UNMODIFIED source image (never the tone-adjusted field)
// using the multi-scale perceptual score (toneFar, toneNear, SSIM, stripe, highlight, soak),
// while enforcing BOTH exact firmware drawing time and ESP32 command byte budgets.

import { LinearSourceField, createLinearSourceField } from './rasterField';
import { PenPhysics, PenSpec, resolvePenPhysics } from './penModel';
import { ZigZagModulation } from './inkCoverage';
import { CapturedPrintPreview, OptimizeFeedback, PrintScoreBreakdown, ScoreBounds, evaluatePrintScore } from './printScore';
import { GeneratedZigZag, generateZigZagCommands } from './zigzagCore';
import { MachineTimingConfig, estimateDrawingSecondsFast, measureDrawingSecondsExact } from './timing';

export interface OptimizedZigZagParams {
    lineSpacing: number;
    amplitude: number;
    maxAmplitudeRatio: number;
    minPitchScale: number;
    modulation: ZigZagModulation;
    matchTones: boolean;
    angle: number;
    continuousPath: boolean;
    liftOnBackground: boolean;
    whiteLiftThreshold: number;
    brightness: number;
    contrast: number;
    blackPoint: number;
    whitePoint: number;
    gamma: number;
    detailBoost: number;
}

export interface OptimizeCandidateEval {
    params: OptimizedZigZagParams;
    seconds: number;
    exactTimed: boolean;
    scoreGridPx: number;
    commandBytes: number;
    score: PrintScoreBreakdown;
    preview?: CapturedPrintPreview;
    generated?: GeneratedZigZag;
}

export interface OptimizeProgress {
    stage: string;
    evaluations: number;
    best: {
        seconds: number;
        toneError: number;
        lineSpacing: number;
        angle: number;
        modulation: ZigZagModulation;
        commandBytes: number;
    } | null;
}

export interface OptimizeZigZagOptions {
    imageData: ImageData;
    widthMm: number;
    heightMm: number;
    homeX: number;
    homeY: number;
    bounds: ScoreBounds;
    penSpec?: Partial<PenSpec> | null;
    penWidthMm: number;
    machine: MachineTimingConfig;
    /** Drawing time limit in seconds, or null for unlimited time. */
    timeLimitSec: number | null;
    /** Maximum command payload in bytes (default ~2.45 MB for ESP32) */
    maxBytes: number;
    /** Viewing distance in meters (defaults to canvas-diagonal-scaled distance) */
    viewingDistanceM?: number;
    /** Optional initial/locked parameter overrides (e.g. from user or agent) */
    lockedParams?: Partial<OptimizedZigZagParams>;
    /** Optional user feedback region & issue constraints for iterative refinement. */
    feedback?: OptimizeFeedback | null;
    onProgress?: (progress: OptimizeProgress) => void;
}

export interface OptimizeZigZagResult {
    bestParams: OptimizedZigZagParams;
    generated: GeneratedZigZag;
    preview?: CapturedPrintPreview;
    score: PrintScoreBreakdown;
    seconds: number;
    withinTimeLimit: boolean;
    withinByteLimit: boolean;
    /** True when a higher-quality candidate existed but was rejected by time or byte limits. */
    limitedByBudget: boolean;
    evaluations: number;
    /** Analytical lower bound on time [s] for this pen & image (for user feedback). */
    estimatedMinPossibleSec: number;
    /** Up to 3 distinct trade-off points (fast / balanced / quality) for UI or agent inspection. */
    alternatives: Array<{
        label: 'fast' | 'balanced' | 'quality';
        params: OptimizedZigZagParams;
        seconds: number;
        commandBytes: number;
        score: PrintScoreBreakdown;
        preview?: CapturedPrintPreview;
        generated?: GeneratedZigZag;
    }>;
}

function roundStep(value: number, step: number, min: number, max: number): number {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    const snapped = Math.round(value / step) * step;
    const clamped = Math.max(lo, Math.min(hi, snapped));
    return Number(clamped.toFixed(3));
}

function syncAmplitude(p: OptimizedZigZagParams): OptimizedZigZagParams {
    return {
        ...p,
        amplitude: roundStep(p.lineSpacing * p.maxAmplitudeRatio, 0.25, 0.5, 12),
    };
}

function paramKey(p: OptimizedZigZagParams): string {
    return [
        p.lineSpacing.toFixed(2),
        p.maxAmplitudeRatio.toFixed(2),
        p.minPitchScale.toFixed(2),
        p.modulation,
        p.angle,
        p.liftOnBackground ? 1 : 0,
        p.whiteLiftThreshold.toFixed(3),
        p.gamma.toFixed(2),
        p.contrast,
        p.blackPoint,
        p.whitePoint,
        p.detailBoost.toFixed(2),
        p.continuousPath ? 1 : 0,
    ].join('|');
}

/**
 * Generates candidate line spacings scaled intelligently to the physical pen tip and canvas size.
 */
function feasibleSpacings(physics: PenPhysics, widthMm: number, heightMm: number): number[] {
    const wEff = physics.effectiveWidthMm;
    // Never space tighter than ~1.7x effective pen width (otherwise flat lines wash out highlights >60% ink),
    // and never looser than ~1/18 of the short side (or 20 mm).
    const minS = Math.max(1.0, Math.round(wEff * 1.8 * 2) / 2);
    const maxS = Math.min(20, Math.max(minS + 2, Math.min(widthMm, heightMm) / 14));
    const grid = [1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 10, 12, 15, 18, 20];
    const filtered = grid.filter((s) => s >= minS - 1e-6 && s <= maxS + 1e-6);
    if (filtered.length === 0) return [roundStep(minS, 0.5, 1, 20)];
    return filtered;
}

/**
 * Full-parameter multi-stage perceptual optimizer.
 */
export function optimizeRasterZigZag(
    options: OptimizeZigZagOptions,
    precomputedSource?: LinearSourceField,
): OptimizeZigZagResult {
    const {
        imageData,
        widthMm,
        heightMm,
        homeX,
        homeY,
        bounds,
        penSpec,
        penWidthMm,
        machine,
        timeLimitSec,
        maxBytes,
        viewingDistanceM,
        lockedParams = {},
        feedback = null,
        onProgress,
    } = options;

    const physics = resolvePenPhysics(penSpec, penWidthMm);
    const source = precomputedSource ?? createLinearSourceField(imageData, widthMm, heightMm);

    const activeAreaMm2 = Math.max(1, (bounds.right - bounds.left) * (bounds.bottom - bounds.top));
    // Rough physical lower bound on drawing time: ink area / (w_eff * cruiseSpeed).
    const cruiseMmPerSec = Math.max(10, Math.min(machine.drawSpeed, 1400) / 50);
    const estimatedMinPossibleSec = Math.max(
        5,
        (activeAreaMm2 * Math.max(0.05, source.meanDarkness * 0.6)) / (Math.max(0.2, physics.effectiveWidthMm) * cruiseMmPerSec),
    );

    const defaultLift = source.whiteFraction >= 0.08;
    const defaultBlackPoint = lockedParams.whitePoint !== undefined && lockedParams.blackPoint === undefined
        ? Math.min(source.suggestedBlackPoint, Math.max(0, lockedParams.whitePoint - 5))
        : source.suggestedBlackPoint;
    const defaultWhitePoint = lockedParams.blackPoint !== undefined && lockedParams.whitePoint === undefined
        ? Math.max(source.suggestedWhitePoint, Math.min(100, lockedParams.blackPoint + 5))
        : source.suggestedWhitePoint;
    const baseDefaults: OptimizedZigZagParams = syncAmplitude({
        lineSpacing: roundStep(Math.max(2.5, physics.effectiveWidthMm * 3.5), 0.5, 1, 20),
        amplitude: 2.5,
        maxAmplitudeRatio: physics.effectiveWidthMm < 0.6 ? 0.85 : 0.75,
        minPitchScale: 1.05,
        modulation: 'hybrid',
        matchTones: true,
        angle: 0,
        continuousPath: true,
        liftOnBackground: defaultLift,
        whiteLiftThreshold: 0.05,
        brightness: 0,
        contrast: 0,
        blackPoint: defaultBlackPoint,
        whitePoint: defaultWhitePoint,
        gamma: 1.0,
        detailBoost: 0.15,
        ...lockedParams,
    });

    const applyLocks = (p: OptimizedZigZagParams): OptimizedZigZagParams =>
        syncAmplitude({ ...p, ...lockedParams });

    const seen = new Map<string, OptimizeCandidateEval>();
    const allEvals: OptimizeCandidateEval[] = [];
    // Running calibration factor between fast surrogate timing and exact firmware timing.
    let timeScaleCalibration = 1.0;
    let calibrated = false;
    // Post-translation Paper-mode byte expansion is measured directly by generateZigZagCommands
    // via paperOffsetX/paperOffsetY so optimizer and renderer enforce the exact same byte budget.
    const effectiveMaxBytes = maxBytes;

    const hasTimeLimit = timeLimitSec !== null && timeLimitSec !== undefined && Number.isFinite(timeLimitSec) && timeLimitSec > 0;
    const effectiveTimeLimitSec = hasTimeLimit ? timeLimitSec : Infinity;

    const fitsBudget = (ev: OptimizeCandidateEval, margin = 1.0) =>
        (!hasTimeLimit || ev.seconds <= effectiveTimeLimitSec * margin) && ev.commandBytes <= effectiveMaxBytes;

    const bestFeasible = (): OptimizeCandidateEval | null => {
        let best: OptimizeCandidateEval | null = null;
        for (const ev of allEvals) {
            if (!fitsBudget(ev)) continue;
            if (!best || ev.score.total < best.score.total) best = ev;
        }
        return best;
    };

    const report = (stage: string) => {
        if (!onProgress) return;
        const b = bestFeasible();
        onProgress({
            stage,
            evaluations: allEvals.length,
            best: b
                ? {
                    seconds: b.seconds,
                    toneError: b.score.total,
                    lineSpacing: b.params.lineSpacing,
                    angle: b.params.angle,
                    modulation: b.params.modulation,
                    commandBytes: b.commandBytes,
                }
                : null,
        });
    };

    const evaluateCandidate = (
        rawParams: OptimizedZigZagParams,
        stage: string,
        exact: boolean,
        scoreGridPx: number,
    ): OptimizeCandidateEval => {
        const params = applyLocks(rawParams);
        const key = paramKey(params);
        const existing = seen.get(key);
        if (existing && (!exact || existing.exactTimed) && existing.scoreGridPx >= scoreGridPx) {
            return existing;
        }

        const generated = generateZigZagCommands(source, physics, {
            widthMm,
            heightMm,
            homeX,
            homeY,
            lineSpacing: params.lineSpacing,
            maxAmplitudeRatio: params.maxAmplitudeRatio,
            minPitchScale: params.minPitchScale,
            modulation: params.modulation,
            matchTones: params.matchTones,
            angle: params.angle,
            continuousPath: params.continuousPath,
            liftOnBackground: params.liftOnBackground,
            whiteLiftThreshold: params.whiteLiftThreshold,
            brightness: params.brightness,
            contrast: params.contrast,
            blackPoint: params.blackPoint / 100,
            whitePoint: params.whitePoint / 100,
            gamma: params.gamma,
            detailBoost: params.detailBoost,
            maxBytes: effectiveMaxBytes,
            paperOffsetX: machine.paperOffsetX,
            paperOffsetY: machine.paperOffsetY,
            paperCanvasWidth: machine.paperCanvasWidth,
            paperCanvasHeight: machine.paperCanvasHeight,
            bounds,
        });

        const moveCount = Math.max(1, generated.commands.length - 2 - generated.penLiftCount * 2);
        const fastSec = estimateDrawingSecondsFast(generated.distance, moveCount, generated.penLiftCount, machine);
        let seconds: number;
        if (exact) {
            seconds = measureDrawingSecondsExact(generated.commands, machine);
            if (fastSec > 1) {
                const ratio = seconds / fastSec;
                timeScaleCalibration = calibrated ? 0.5 * timeScaleCalibration + 0.5 * ratio : ratio;
                calibrated = true;
            }
        } else {
            seconds = fastSec * timeScaleCalibration;
        }

        let preview: CapturedPrintPreview | undefined;
        const score = evaluatePrintScore(generated.commands, source, physics, {
            bounds,
            viewingDistanceM,
            maxGridPx: scoreGridPx,
            maxPxPerMm: exact ? 2.0 : 1.5,
            feedback,
            ...(exact
                ? {
                      previewMaxPx: 360,
                      onPreview: (p) => {
                          preview = p;
                      },
                  }
                : {}),
        });

        const ev: OptimizeCandidateEval = {
            params,
            seconds,
            exactTimed: exact,
            scoreGridPx,
            commandBytes: generated.commandBytes,
            score,
            preview,
            generated: exact ? generated : undefined,
        };

        seen.set(key, ev);
        if (!existing) allEvals.push(ev);
        else {
            const idx = allEvals.indexOf(existing);
            if (idx >= 0) allEvals[idx] = ev;
        }
        report(stage);
        return ev;
    };

    // -----------------------------------------------------------------------
    // Stage 0: Calibrate fast time surrogate with 1 quick exact anchor render.
    // -----------------------------------------------------------------------
    report('Analyzing image');
    const spacings = feasibleSpacings(physics, widthMm, heightMm);
    const midSpacing = spacings[Math.floor(spacings.length * 0.45)];
    evaluateCandidate({ ...baseDefaults, lineSpacing: midSpacing }, 'Calibrating timing', true, 360);

    // -----------------------------------------------------------------------
    // Stage 1A: Coarse sweep over pen-scaled spacings, candidate angles, and lift mode.
    // -----------------------------------------------------------------------
    const pickIndices = (len: number, count: number): number[] => {
        if (len <= count) return Array.from({ length: len }, (_, i) => i);
        const out = new Set<number>();
        for (let k = 0; k < count; k++) out.add(Math.round((k * (len - 1)) / (count - 1)));
        return Array.from(out);
    };
    const coarseSpacings = lockedParams.lineSpacing !== undefined
        ? [lockedParams.lineSpacing]
        : pickIndices(spacings.length, 5).map((i) => spacings[i]);

    const stage1Results: OptimizeCandidateEval[] = [];
    for (const s of coarseSpacings) {
        const ev = evaluateCandidate({ ...baseDefaults, lineSpacing: s }, 'Searching spacing', false, 340);
        stage1Results.push(ev);
    }

    // Pick best spacing that fits (or is close to fitting) budget, then test neighbor spacings.
    const rankCandidate = (ev: OptimizeCandidateEval) => {
        const timePenalty = hasTimeLimit && ev.seconds > effectiveTimeLimitSec
            ? 0.4 * ((ev.seconds - effectiveTimeLimitSec) / Math.max(1, effectiveTimeLimitSec))
            : 0;
        const bytePenalty = ev.commandBytes > effectiveMaxBytes
            ? 0.5 * ((ev.commandBytes - effectiveMaxBytes) / Math.max(1, effectiveMaxBytes))
            : 0;
        return ev.score.total + timePenalty + bytePenalty;
    };

    stage1Results.sort((a, b) => rankCandidate(a) - rankCandidate(b));
    let currentBest = stage1Results[0];

    // Refine spacing to immediate neighbors in the full spacing table.
    if (lockedParams.lineSpacing === undefined) {
        const bestIdx = spacings.indexOf(currentBest.params.lineSpacing);
        for (const delta of [-1, 1]) {
            const ni = bestIdx + delta;
            if (ni >= 0 && ni < spacings.length) {
                const ev = evaluateCandidate({ ...currentBest.params, lineSpacing: spacings[ni] }, 'Refining spacing', false, 360);
                if (rankCandidate(ev) < rankCandidate(currentBest)) currentBest = ev;
            }
        }
    }

    // Test candidate angles (from Sobel structure tensor + 0 / 45 / -45) at winning spacing.
    if (lockedParams.angle === undefined) {
        const angleBase = currentBest.params;
        for (const ang of source.candidateAnglesDeg.slice(0, 3)) {
            if (ang === angleBase.angle) continue;
            const ev = evaluateCandidate({ ...angleBase, angle: ang }, 'Testing scan angles', false, 360);
            if (rankCandidate(ev) < rankCandidate(currentBest)) currentBest = ev;
        }
    }

    // Test background lifting on/off if image has meaningful bright areas.
    if (lockedParams.liftOnBackground === undefined && source.whiteFraction >= 0.04) {
        const ev = evaluateCandidate(
            { ...currentBest.params, liftOnBackground: !currentBest.params.liftOnBackground },
            'Testing background lift',
            false,
            360,
        );
        if (rankCandidate(ev) < rankCandidate(currentBest)) currentBest = ev;
    }

    // Test modulation styles (hybrid vs amplitude vs frequency).
    if (lockedParams.modulation === undefined) {
        const modBase = currentBest.params;
        for (const mod of ['hybrid', 'amplitude', 'frequency'] as ZigZagModulation[]) {
            if (mod === modBase.modulation) continue;
            const ev = evaluateCandidate({ ...modBase, modulation: mod }, 'Testing modulation', false, 360);
            if (rankCandidate(ev) < rankCandidate(currentBest)) currentBest = ev;
        }
    }

    // -----------------------------------------------------------------------
    // Stage 1B: Coordinate refinement of geometry & tone parameters.
    // -----------------------------------------------------------------------
    const refineCoordinate = <K extends keyof OptimizedZigZagParams>(
        key: K,
        values: OptimizedZigZagParams[K][],
        stageLabel: string,
    ) => {
        if (lockedParams[key] !== undefined) return;
        const base = currentBest.params;
        let best = currentBest;
        for (const v of values) {
            if (base[key] === v) continue;
            const ev = evaluateCandidate({ ...base, [key]: v }, stageLabel, false, 380);
            if (rankCandidate(ev) < rankCandidate(best)) best = ev;
        }
        currentBest = best;
    };

    refineCoordinate('maxAmplitudeRatio', [0.45, 0.60, 0.75, 0.90], 'Tuning amplitude');
    refineCoordinate('minPitchScale', [0.9, 1.05, 1.25, 1.5], 'Tuning pitch density');
    refineCoordinate('gamma', [0.7, 0.9, 1.1, 1.4, 1.7], 'Tuning tonal curve');
    refineCoordinate('contrast', [-15, 0, 15, 30], 'Tuning contrast');
    refineCoordinate('detailBoost', [0, 0.15, 0.30, 0.45], 'Tuning edge detail');
    if (currentBest.params.liftOnBackground) {
        refineCoordinate('whiteLiftThreshold', [0.03, 0.06, 0.10], 'Tuning highlight lift');
    }

    // -----------------------------------------------------------------------
    // Stage 2: Exact firmware timing, exact byte check & full-resolution scoring on top finalists.
    // -----------------------------------------------------------------------
    const finalistMap = new Map<string, OptimizeCandidateEval>();
    // Always include top feasible Stage 1 candidates AND top overall near-feasible candidates.
    for (const ev of allEvals.filter((e) => fitsBudget(e)).sort((a, b) => a.score.total - b.score.total).slice(0, 3)) {
        finalistMap.set(paramKey(ev.params), ev);
    }
    for (const ev of [...allEvals].sort((a, b) => rankCandidate(a) - rankCandidate(b)).slice(0, 3)) {
        finalistMap.set(paramKey(ev.params), ev);
    }

    const verified: OptimizeCandidateEval[] = [];
    for (const f of finalistMap.values()) {
        verified.push(evaluateCandidate(f.params, 'Verifying top candidates', true, 640));
    }

    let winner = verified
        .filter((ev) => fitsBudget(ev))
        .sort((a, b) => a.score.total - b.score.total)[0] ?? null;

    // Targeted smooth backoff: runs whenever no verified finalist fits, OR when the only feasible
    // candidate is substantially worse than an over-budget finalist. Reduces maxAmplitudeRatio and
    // widens minPitchScale + lineSpacing together so thin pens save time without jumping straight to 20 mm stripes.
    const bestOverallVerified = verified.slice().sort((a, b) => a.score.total - b.score.total)[0];
    const needsBackoff = !winner || (bestOverallVerified && !fitsBudget(bestOverallVerified) && bestOverallVerified.score.total < winner.score.total - 0.04);

    const canBackoffAny =
        lockedParams.lineSpacing === undefined ||
        lockedParams.minPitchScale === undefined ||
        lockedParams.maxAmplitudeRatio === undefined;

    if (needsBackoff && canBackoffAny) {
        const anchor = bestOverallVerified ?? currentBest;
        let curSpacing = anchor.params.lineSpacing;
        let curPitch = anchor.params.minPitchScale;
        let curAmp = anchor.params.maxAmplitudeRatio;
        let curSec = anchor.seconds;
        let curBytes = anchor.commandBytes;

        for (let attempt = 0; attempt < 5; attempt++) {
            if ((!hasTimeLimit || curSec <= effectiveTimeLimitSec) && curBytes <= effectiveMaxBytes) break;
            const timeRatio = hasTimeLimit ? curSec / Math.max(1, effectiveTimeLimitSec) : 0;
            const byteRatio = curBytes / Math.max(1, effectiveMaxBytes);
            const neededFactor = Math.max(timeRatio, byteRatio, 1.15);

            const nextAmp = lockedParams.maxAmplitudeRatio !== undefined
                ? curAmp
                : roundStep(curAmp / Math.min(1.35, Math.pow(neededFactor, 0.3)), 0.05, 0.35, curAmp);
            const nextPitch = lockedParams.minPitchScale !== undefined
                ? curPitch
                : roundStep(curPitch * Math.min(1.5, Math.pow(neededFactor, 0.45)), 0.05, Math.min(2.2, curPitch + 0.1), 2.2);
            const nextSpacing = lockedParams.lineSpacing !== undefined
                ? curSpacing
                : roundStep(curSpacing * Math.min(1.6, Math.pow(neededFactor, 0.35)), 0.5, Math.min(20, curSpacing + 0.5), 20);

            if (nextAmp === curAmp && nextPitch === curPitch && nextSpacing === curSpacing) break;

            const cand = evaluateCandidate(
                { ...anchor.params, lineSpacing: nextSpacing, minPitchScale: nextPitch, maxAmplitudeRatio: nextAmp },
                'Fitting time & size budget',
                true,
                640,
            );
            verified.push(cand);
            if (fitsBudget(cand)) {
                if (!winner || cand.score.total < winner.score.total) winner = cand;
                break;
            }
            curSpacing = nextSpacing;
            curPitch = nextPitch;
            curAmp = nextAmp;
            curSec = cand.seconds;
            curBytes = cand.commandBytes;
        }
    }

    if (!winner && canBackoffAny) {
        // Last-resort fastest UI-bound candidate so we return the fastest feasible option possible.
        const coarsestSpacing = lockedParams.lineSpacing ?? spacings[spacings.length - 1];
        const coarseCand = evaluateCandidate(
            {
                ...currentBest.params,
                lineSpacing: coarsestSpacing,
                minPitchScale: lockedParams.minPitchScale ?? 2.2,
                maxAmplitudeRatio: lockedParams.maxAmplitudeRatio ?? 0.35,
            },
            'Checking fastest fallback',
            true,
            640,
        );
        verified.push(coarseCand);
        if (fitsBudget(coarseCand)) winner = coarseCand;
    }

    if (!winner) {
        const byteOk = verified.filter((ev) => ev.commandBytes <= effectiveMaxBytes);
        const pool = byteOk.length > 0 ? byteOk : verified;
        winner = pool.reduce((a, b) => (b.seconds < a.seconds ? b : a));
    }

    if (!winner.generated) {
        winner = evaluateCandidate(winner.params, 'Finalizing render', true, 640);
    }

    const limitedByBudget = allEvals.some(
        (ev) => (!fitsBudget(ev)) && ev.score.total < winner!.score.total - 0.005,
    );

    // Build up to 3 strictly verified, strictly in-budget, meaningfully distinct Pareto alternatives.
    const verifiedFeasible = verified.filter((ev) => ev.exactTimed && fitsBudget(ev));
    const stage1Fastest = allEvals
        .filter((ev) => fitsBudget(ev) && ev.seconds < winner!.seconds * 0.85)
        .sort((a, b) => a.seconds - b.seconds)[0];
    if (stage1Fastest && !verifiedFeasible.some((v) => paramKey(v.params) === paramKey(stage1Fastest.params))) {
        const checkedFast = evaluateCandidate(stage1Fastest.params, 'Verifying fast preset', true, 640);
        if (fitsBudget(checkedFast)) {
            verifiedFeasible.push(checkedFast);
            // If winner was infeasible, promote checkedFast so we never publish an infeasible winner.
            if (!fitsBudget(winner!)) {
                winner = checkedFast;
            }
        }
    }

    const alternatives: OptimizeZigZagResult['alternatives'] = [];
    if (verifiedFeasible.length > 0 && fitsBudget(winner!)) {
        const highestQ = winner!;
        const fastest = verifiedFeasible.reduce((a, b) => (b.seconds < a.seconds ? b : a));
        if (paramKey(fastest.params) !== paramKey(highestQ.params) && fastest.seconds < highestQ.seconds * 0.92) {
            alternatives.push({
                label: 'fast',
                params: fastest.params,
                seconds: fastest.seconds,
                commandBytes: fastest.commandBytes,
                score: fastest.score,
                preview: fastest.preview,
                generated: fastest.generated,
            });
        }
        const midTime = (fastest.seconds + highestQ.seconds) * 0.5;
        const midScale = hasTimeLimit
            ? Math.max(1, effectiveTimeLimitSec)
            : Math.max(1, highestQ.seconds - fastest.seconds);
        const balanced = verifiedFeasible
            .filter((ev) =>
                paramKey(ev.params) !== paramKey(fastest.params) &&
                paramKey(ev.params) !== paramKey(highestQ.params) &&
                ev.seconds < highestQ.seconds * 0.95 &&
                ev.seconds > fastest.seconds * 1.05,
            )
            .sort((a, b) =>
                (a.score.total + 0.05 * Math.abs(a.seconds - midTime) / midScale) -
                (b.score.total + 0.05 * Math.abs(b.seconds - midTime) / midScale),
            )[0];
        if (balanced) {
            alternatives.push({
                label: 'balanced',
                params: balanced.params,
                seconds: balanced.seconds,
                commandBytes: balanced.commandBytes,
                score: balanced.score,
                preview: balanced.preview,
                generated: balanced.generated,
            });
        }
        alternatives.push({
            label: 'quality',
            params: highestQ.params,
            seconds: highestQ.seconds,
            commandBytes: highestQ.commandBytes,
            score: highestQ.score,
            preview: highestQ.preview,
            generated: highestQ.generated,
        });
    }

    return {
        bestParams: winner.params,
        generated: winner.generated!,
        preview: winner.preview,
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
