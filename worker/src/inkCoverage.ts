// Physics-calibrated zig-zag ink coverage and tone inversion curves.
// Uses the unified PenPhysics model (effective directional width, bleed, reversal dwell pooling,
// Beer-Lambert multi-pass overlap, and inter-line overlap) so the LUT matches the actual
// commandRasterizer output.

import {
    PenPhysics,
    linearToSrgb,
    resolvePenPhysics,
    srgbToLinear,
} from './penModel';
import { coverageToOpticalDose } from './commandRasterizer';

export type ZigZagModulation = 'hybrid' | 'amplitude' | 'frequency';

/** sRGB value (0..1) of a linear reflectance (0..1). Close to perceived lightness. */
export function lightnessOf(reflectance: number): number {
    return linearToSrgb(reflectance);
}

/** Linear reflectance (0..1) of an sRGB value (0..1). */
export function reflectanceOf(lightness: number): number {
    return srgbToLinear(lightness);
}

function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

function smoothProfile(dist: number, coreR: number, featherR: number): number {
    if (dist <= coreR) return 1;
    if (dist >= coreR + featherR) return 0;
    const t = (dist - coreR) / featherR;
    return 1 - t * t * (3 - 2 * t);
}

// Grid cell budget for periodic cell simulation.
const PERIODIC_CELLS = 1400;
const LEGACY_COVERAGE_CELLS = 12000;

export interface PeriodicCellStats {
    /** Mean normalized linear reflectance (0 = black, 1 = bare white paper) */
    reflectance: number;
    /** Peak accumulated ink passes in the cell */
    maxDose: number;
}

/**
 * Simulates one periodic tile [0, 2*h] x [-s/2, +s/2] of parallel zig-zag lines using the
 * unified PenPhysics model (half-open capsules, directional chisel width, bleed, reversal
 * dwell pooling, Beer-Lambert multi-pass transmittance).
 */
export function periodicZigZagReflectance(
    halfWaveMm: number,
    displacementMm: number,
    spacingMm: number,
    physics: PenPhysics,
    scanAngleRad = 0,
    phaseStagger = false,
): PeriodicCellStats {
    const h = Math.max(0.2, halfWaveMm);
    const a = Math.max(0, displacementMm);
    const s = Math.max(0.5, spacingMm);

    // Compute exact directional widths for the two alternating leg directions (up-stroke & down-stroke).
    const legAnglePos = scanAngleRad + Math.atan2(2 * a, h);
    const legAngleNeg = scanAngleRad + Math.atan2(-2 * a, h);
    const halfWPos = physics.coreWidthAtAngle(legAnglePos) * 0.5 + physics.bleedMm;
    const halfWNeg = physics.coreWidthAtAngle(legAngleNeg) * 0.5 + physics.bleedMm;
    const maxHalfW = Math.max(halfWPos, halfWNeg);

    const soft = Math.max(0.03, physics.edgeSoftnessMm + physics.bleedMm * 0.45);
    const corePos = Math.max(0, halfWPos - soft * 0.5);
    const coreNeg = Math.max(0, halfWNeg - soft * 0.5);
    const feather = Math.max(0.04, soft);
    const maxR = Math.max(corePos, coreNeg) + feather;

    // Reversal dwell weight at each apex (0 for flat straight line, ~0.85 for hairpin).
    const h2 = h * h;
    const fourA2 = 4 * a * a;
    const cosTurn = a < 1e-4 ? 1 : (h2 - fourA2) / (h2 + fourA2);
    const turnWeight = cosTurn < 0.35 ? Math.pow((1 - cosTurn) * 0.5, 1.4) * 0.85 : 0;
    const poolAmp = physics.dwellDose * turnWeight;
    const poolR = physics.effectiveWidthMm * 0.5 + physics.dwellPoolMm * turnWeight;

    // Choose vertical resolution ny strictly from spacing & stroke width (independent of h!),
    // so flat-line reflectance is invariant to half-wave h even when h >> s.
    const targetCy = Math.min(s / 20, Math.max(0.04, Math.min(maxHalfW, soft) / 3));
    const ny = Math.max(20, Math.min(96, Math.round(s / targetCy)));
    // Flat horizontal lines (a === 0) are translationally invariant along x.
    const nx = a < 1e-4 ? 4 : Math.max(12, Math.min(64, Math.round(PERIODIC_CELLS / ny)));
    const cx = (2 * h) / nx;
    const cy = s / ny;

    const lines = Math.ceil((a + maxR + poolR) / s) + 1;
    const reach = Math.ceil((maxR + poolR) / h) + 1;

    const alpha = physics.singlePassOpacity;
    const logOneMinusAlpha = Math.log(Math.max(1e-6, 1 - alpha));
    const invLogOneMinusAlpha = 1 / logOneMinusAlpha;
    const inkR = physics.inkReflectance;

    let reflSum = 0;
    let maxDose = 0;

    for (let iy = 0; iy < ny; iy++) {
        const y = -s * 0.5 + (iy + 0.5) * cy;
        for (let ix = 0; ix < nx; ix++) {
            const x = (ix + 0.5) * cx;
            const i0 = Math.floor(x / h);
            let optDose = 0;
            let physPasses = 0;

            for (let k = -lines; k <= lines; k++) {
                const lineY = k * s;
                if (Math.abs(y - lineY) > a + Math.max(maxR, poolR)) continue;
                const phaseFlip = phaseStagger && (k & 1) !== 0 ? -1 : 1;

                for (let i = i0 - reach; i <= i0 + reach; i++) {
                    const signA = ((i & 1) === 0 ? 1 : -1) * phaseFlip;
                    const ax = i * h;
                    const ay = lineY + signA * a;
                    const bx = (i + 1) * h;
                    const by = lineY - signA * a;

                    const isGoingPos = by >= ay;
                    const cR = isGoingPos ? corePos : coreNeg;
                    const prevCR = isGoingPos ? coreNeg : corePos;
                    const segMaxR = cR + feather;

                    const dSeg = distanceToSegment(x, y, ax, ay, bx, by);
                    if (dSeg < segMaxR) {
                        const cSeg = smoothProfile(dSeg, cR, feather);
                        let segOpt = coverageToOpticalDose(cSeg, alpha, invLogOneMinusAlpha);
                        let segPass = cSeg;
                        const dStart = Math.hypot(x - ax, y - ay);
                        if (dStart < prevCR + feather) {
                            const cPrev = smoothProfile(dStart, prevCR, feather);
                            segOpt = Math.max(0, segOpt - coverageToOpticalDose(cPrev, alpha, invLogOneMinusAlpha));
                            segPass = Math.max(0, segPass - cPrev);
                        }
                        optDose += segOpt;
                        physPasses += segPass;
                    }

                    if (poolAmp > 0.01) {
                        const dApex = Math.hypot(x - ax, y - ay);
                        if (dApex < poolR) {
                            const u = dApex / poolR;
                            const falloff = 1 - u * u * (3 - 2 * u);
                            optDose += coverageToOpticalDose(falloff, alpha, invLogOneMinusAlpha) * poolAmp;
                            physPasses += poolAmp * falloff;
                        }
                    }
                }
            }

            if (physPasses > maxDose) maxDose = physPasses;
            const trans = optDose <= 0 ? 1 : Math.exp(logOneMinusAlpha * optDose);
            reflSum += inkR + (1 - inkR) * trans;
        }
    }

    return {
        reflectance: reflSum / (nx * ny),
        maxDose,
    };
}

export interface ZigZagLut {
    mode: ZigZagModulation;
    spacingMm: number;
    maxAmplitudeMm: number;
    minHalfWaveMm: number;
    midHalfWaveMm: number;
    maxHalfWaveMm: number;
    /** Deadzone amplitude [mm]: smaller displacements snap flat to avoid invisible chatter. */
    deadzoneMm: number;
    /** Linear reflectance of a flat straight line (tau = 0). */
    flatReflectance: number;
    /** Darkest achievable linear reflectance (tau = 1). */
    darkReflectance: number;
    /** Maximum ink passes at darkest setting. */
    maxDoseAtDark: number;
    /** LUT sample arrays indexed by i = 0..N (tau = i/N). */
    taus: Float32Array;
    amplitudes: Float32Array;
    halfWaves: Float32Array;
    reflectances: Float32Array;
    lightnesses: Float32Array;
    /** Maps a desired linear reflectance [0..1] to calibrated (amplitude, halfWave, predictedReflectance). */
    solve(targetReflectance: number): { amplitude: number; halfWave: number; predictedReflectance: number };
}

const LUT_STEPS = 24;
const LUT_CACHE_LIMIT = 64;
const lutCache = new Map<string, ZigZagLut>();

export interface BuildZigZagLutOptions {
    physics: PenPhysics;
    spacingMm: number;
    maxAmplitudeRatio: number;
    minPitchScale: number;
    mode: ZigZagModulation;
    scanAngleRad?: number;
    phaseStagger?: boolean;
    /** Optional lower bound on half-wave [mm] (e.g. from ESP32 command byte budget). */
    minHalfWaveFloorMm?: number;
}

/**
 * Builds (and caches) a physics-calibrated coupled AM+FM LUT for a given pen, spacing,
 * modulation mode, and pitch/amplitude bounds.
 */
export function buildZigZagLut(opts: BuildZigZagLutOptions): ZigZagLut {
    const {
        physics,
        spacingMm,
        maxAmplitudeRatio,
        minPitchScale,
        mode,
        scanAngleRad = 0,
        phaseStagger = false,
        minHalfWaveFloorMm = 0,
    } = opts;

    const s = Math.max(0.8, spacingMm);
    const ampRatio = Math.max(0.25, Math.min(1.0, maxAmplitudeRatio));
    const aCap = ampRatio * s;
    const pitchScale = Math.max(0.75, Math.min(2.5, minPitchScale));

    // Geometric fill half-wave scaled to the actual pen tip & scanline spacing.
    const perpAngle = scanAngleRad + Math.PI * 0.5;
    const hFill = physics.fillHalfWaveMm(s, perpAngle);
    const hMin = Math.max(physics.minHalfWaveMm, pitchScale * hFill * 0.82, minHalfWaveFloorMm, 0.32);
    const hMid = Math.max(hMin * 1.45, Math.min(s * 0.75, hMin * 2.3));
    const hMax = Math.max(hMid * 1.35, Math.min(Math.max(s * 1.4, hMin * 3.0), hMin * 4.8));

    // Deadzone: displacements smaller than ~30% of effective pen width are hidden inside the stroke.
    const deadzoneMm = Math.min(aCap * 0.35, Math.max(0.22, 0.30 * physics.effectiveWidthMm));

    const cacheKey = [
        physics.style,
        physics.coreWidthMm.toFixed(2),
        physics.minorCoreWidthMm.toFixed(2),
        physics.nibAngleRad.toFixed(2),
        physics.spec.surface,
        s.toFixed(2),
        ampRatio.toFixed(3),
        hMin.toFixed(3),
        hMax.toFixed(3),
        mode,
        physics.anisotropic ? scanAngleRad.toFixed(2) : '0',
        phaseStagger ? '1' : '0',
    ].join('|');

    const cached = lutCache.get(cacheKey);
    if (cached) return cached;

    const n = LUT_STEPS;
    const taus = new Float32Array(n + 1);
    const amplitudes = new Float32Array(n + 1);
    const halfWaves = new Float32Array(n + 1);
    const reflectances = new Float32Array(n + 1);
    const lightnesses = new Float32Array(n + 1);

    const knee = 0.55;
    let maxDoseAtDark = 0;

    for (let i = 0; i <= n; i++) {
        const tau = i / n;
        taus[i] = tau;

        let a: number;
        let h: number;
        if (i === 0) {
            a = 0;
            h = hMax;
        } else if (mode === 'amplitude') {
            a = aCap * tau;
            h = hMin;
        } else if (mode === 'frequency') {
            a = aCap;
            h = hMax * Math.pow(hMin / hMax, tau);
        } else {
            // Hybrid coupled AM+FM:
            // Light-to-midtones: amplitude ramps smoothly 0 -> aCap while half-wave gently tightens.
            // Mid-to-darktones: amplitude stays cleanly inside band at aCap while half-wave packs to hMin.
            if (tau <= knee) {
                const u = tau / knee;
                a = aCap * u;
                h = hMax * Math.pow(hMid / hMax, u);
            } else {
                const u = (tau - knee) / (1 - knee);
                a = aCap;
                h = hMid * Math.pow(hMin / hMid, u);
            }
        }

        amplitudes[i] = a;
        halfWaves[i] = h;
        const stats = periodicZigZagReflectance(h, a, s, physics, scanAngleRad, phaseStagger);
        // Enforce strict monotonicity (non-increasing reflectance as tau rises).
        const r = i > 0 ? Math.min(reflectances[i - 1], stats.reflectance) : stats.reflectance;
        reflectances[i] = r;
        lightnesses[i] = linearToSrgb(r);
        if (i === n) maxDoseAtDark = stats.maxDose;
    }

    const flatReflectance = reflectances[0];
    const darkReflectance = reflectances[n];
    const flatL = lightnesses[0];
    const darkL = lightnesses[n];

    // Absolute-anchored lightness mapping with soft shadow-toe compression:
    // - Highlights above flatL remain at flat (or lifted by the generator), eliminating gray wash.
    // - Midtones [kneeL, flatL] map 1:1 to exact physical print lightness.
    // - Deep shadows [0, kneeL] compress smoothly into [darkL, kneeL] so fine pens never clip
    //   all shadow detail into a flat gray slab.
    const kneeL = Math.min(flatL, darkL + 0.16);

    const mapTargetLightness = (reqL: number): number => {
        if (reqL >= flatL) return flatL;
        if (reqL <= 0) return darkL;
        if (kneeL <= darkL + 1e-4) return Math.max(darkL, reqL);
        if (reqL >= kneeL) return reqL;
        // Smooth linear compression of [0, kneeL] into [darkL, kneeL].
        return darkL + (reqL / kneeL) * (kneeL - darkL);
    };

    const solve = (targetReflectance: number) => {
        const reqL = linearToSrgb(Math.max(0, Math.min(1, targetReflectance)));
        const mappedL = mapTargetLightness(reqL);

        // Guard degenerate LUT (e.g. extreme byte-budget hMin >> s where flatL ≈ darkL):
        // fall back to smooth parametric amplitude/pitch modulation instead of collapsing to flat lines.
        if (lightnesses[0] - lightnesses[n] < 1e-4) {
            const d = Math.max(0, Math.min(1, 1 - reqL));
            if (d < 0.04) {
                return { amplitude: 0, halfWave: hMax, predictedReflectance: flatReflectance };
            }
            const idx = Math.min(n, Math.max(1, Math.round(d * n)));
            return { amplitude: amplitudes[idx], halfWave: halfWaves[idx], predictedReflectance: reflectances[idx] };
        }

        if (mappedL <= lightnesses[n]) {
            return { amplitude: amplitudes[n], halfWave: halfWaves[n], predictedReflectance: darkReflectance };
        }
        if (mappedL >= lightnesses[0]) {
            return { amplitude: 0, halfWave: hMax, predictedReflectance: flatReflectance };
        }

        // Binary search on non-increasing lightnesses[].
        let lo = 0;
        let hi = n;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (lightnesses[mid] >= mappedL) lo = mid;
            else hi = mid;
        }
        const span = lightnesses[lo] - lightnesses[hi];
        const frac = span > 1e-6 ? (lightnesses[lo] - mappedL) / span : 0;

        const a = amplitudes[lo] + frac * (amplitudes[hi] - amplitudes[lo]);
        // Interpolate half-wave logarithmically for smooth wavelength transitions.
        const h = halfWaves[lo] * Math.pow(halfWaves[hi] / halfWaves[lo], frac);
        const r = reflectances[lo] + frac * (reflectances[hi] - reflectances[lo]);
        return { amplitude: a, halfWave: h, predictedReflectance: r };
    };

    const lut: ZigZagLut = {
        mode,
        spacingMm: s,
        maxAmplitudeMm: aCap,
        minHalfWaveMm: hMin,
        midHalfWaveMm: hMid,
        maxHalfWaveMm: hMax,
        deadzoneMm,
        flatReflectance,
        darkReflectance,
        maxDoseAtDark,
        taus,
        amplitudes,
        halfWaves,
        reflectances,
        lightnesses,
        solve,
    };

    if (lutCache.size >= LUT_CACHE_LIMIT) {
        const firstKey = lutCache.keys().next().value;
        if (firstKey !== undefined) lutCache.delete(firstKey);
    }
    lutCache.set(cacheKey, lut);
    return lut;
}

// ---------------------------------------------------------------------------
// Legacy geometric helpers (retained for unit test compatibility & comparisons)
// ---------------------------------------------------------------------------

/**
 * Geometric ink coverage (0..1) for parallel zig-zag lines with an ideal opaque round pen.
 */
export function zigZagCoverage(halfWaveMm: number, displacementMm: number, penWidthMm: number, spacingMm: number): number {
    const h = halfWaveMm;
    const a = displacementMm;
    const r = penWidthMm / 2;
    const s = spacingMm;
    const cell = Math.max(penWidthMm / 12, Math.sqrt((2 * h * s) / LEGACY_COVERAGE_CELLS));
    const nx = Math.max(2, Math.round((2 * h) / cell));
    const ny = Math.max(2, Math.round(s / cell));
    const cx = (2 * h) / nx;
    const cy = s / ny;
    const edge = Math.max(cx, cy);
    const lines = Math.ceil((a + r) / s) + 1;
    const reach = Math.ceil(r / h) + 1;
    let sum = 0;
    for (let iy = 0; iy < ny; iy++) {
        const y = -s / 2 + (iy + 0.5) * cy;
        for (let ix = 0; ix < nx; ix++) {
            const x = (ix + 0.5) * cx;
            const i0 = Math.floor(x / h);
            let best = Infinity;
            for (let k = -lines; k <= lines; k++) {
                for (let i = i0 - reach; i <= i0 + reach; i++) {
                    const ya = k * s + (i % 2 === 0 ? a : -a);
                    const d = distanceToSegment(x, y, i * h, ya, (i + 1) * h, 2 * k * s - ya);
                    if (d < best) best = d;
                }
            }
            sum += Math.max(0, Math.min(1, 0.5 + (r - best) / edge));
        }
    }
    return sum / (nx * ny);
}

const CURVE_POINTS = 24;

function inverse(xs: number[], ys: number[], target: number): number {
    if (target <= ys[0]) return xs[0];
    for (let i = 1; i < ys.length; i++) {
        if (target <= ys[i]) {
            const span = ys[i] - ys[i - 1];
            return span > 0 ? xs[i - 1] + ((target - ys[i - 1]) / span) * (xs[i] - xs[i - 1]) : xs[i];
        }
    }
    return xs[xs.length - 1];
}

function coverageFor(darkness: number, lightest: number, darkest: number): number {
    const high = lightnessOf(1 - lightest);
    const low = lightnessOf(1 - darkest);
    const d = Math.max(0, Math.min(1, darkness));
    return 1 - reflectanceOf(high - d * (high - low));
}

export function amplitudeCurve(amplitudeMm: number, penWidthMm: number, spacingMm: number): (darkness: number) => number {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i <= CURVE_POINTS; i++) {
        const a = (amplitudeMm * i) / CURVE_POINTS;
        xs.push(a);
        ys.push(Math.max(zigZagCoverage(1, a, penWidthMm, spacingMm), i > 0 ? ys[i - 1] : 0));
    }
    return (darkness) => inverse(xs, ys, coverageFor(darkness, ys[0], ys[CURVE_POINTS]));
}

export function wavelengthCurve(
    amplitudeMm: number,
    penWidthMm: number,
    spacingMm: number,
    minWavelengthMm: number,
    maxWavelengthMm: number,
): (darkness: number) => number {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i <= CURVE_POINTS; i++) {
        const wavelength = maxWavelengthMm * Math.pow(minWavelengthMm / maxWavelengthMm, i / CURVE_POINTS);
        xs.push(wavelength);
        ys.push(Math.max(zigZagCoverage(wavelength / 2, amplitudeMm, penWidthMm, spacingMm), i > 0 ? ys[i - 1] : 0));
    }
    const straight = zigZagCoverage(1, 0, penWidthMm, spacingMm);
    return (darkness) => {
        const target = coverageFor(darkness, straight, ys[CURVE_POINTS]);
        return target < (straight + ys[0]) / 2 ? Infinity : inverse(xs, ys, target);
    };
}

/** Convenience helper to check how well a default pen covers a spacing. */
export function estimateFlatCoverage(penWidthMm: number, spacingMm: number): number {
    const physics = resolvePenPhysics(null, penWidthMm);
    return 1 - periodicZigZagReflectance(Math.max(1, physics.effectiveWidthMm * 2), 0, spacingMm, physics).reflectance;
}
