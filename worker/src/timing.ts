// Worker-side firmware motion timing model (exact port of ui/src/simulation/kinematics.ts,
// motionProfile.ts, and timeline.ts) plus a fast surrogate for Stage 1 optimizer sweeps.

import {
    cubicArcLength,
    cubicCurvature,
    cubicEndTangent,
    cubicSpanLength,
    cubicStartTangent,
    evalCubic,
    parseCurveCommand,
} from './curveFit';

export interface MachineTimingConfig {
    topDistance: number;
    pulleyDiameter?: number;
    pusherPen?: boolean;
    penDownAngle?: number;
    /** Steps/s of the Draw step (default 2000). */
    drawSpeed: number;
    /** Optional Paper-mode translation offset and printable canvas size [mm]. */
    paperOffsetX?: number;
    paperOffsetY?: number;
    paperCanvasWidth?: number;
    paperCanvasHeight?: number;
}

const PULLEY_AXIS_DISTANCE = 89.5;
const AXES_TO_CENTER_OF_MASS = 10.0;
const MASS_BOT = 0.55;
const G = 9.81;
const BELT_ELONGATION = 5e-5;
const STEPS_PER_ROTATION = 200 * 8;
const DEFAULT_PULLEY_DIAMETER = 10.14926;
const HOME_Y = 350;
const SAFE_X_FRACTION = 0.2;
const SAFE_Y_FRACTION = 0.25;

const DEG = Math.PI / 180;
const GAMMA_STEP = 0.2 * DEG;
const GAMMA_WINDOW = 2 * DEG;
const GAMMA_LIMIT = 90 * DEG;
const GAMMA_DONE = 0.25 * DEG;

const START_SPEED = 400;
const ACCELERATION = 16000;
const LOAD_RAMP = {
    lightLoad: 0.65,
    heavyLoad: 0.75,
    startSpeed: 1000,
    acceleration: 50000,
    heavyStartSpeed: 700,
    heavyAcceleration: 32000,
    heavySpeed: 1500,
    longLine: 20,
};
const LOAD_LIMIT = { freeLoad: 0.85, fullLoad: 0.95, freeSpeed: 650, loadedSpeed: 650 };
const SEGMENT_PLAN_SEC = 0.00083;
const LINE_PLAN_SEC = 0.002;

const SERVO_DEG_PER_SEC = 90;
const SERVO_SETTLE_SEC = 0.2;
const GEAR_UP_ANGLE = 90;
const GEAR_DEFAULT_TRAVEL_DEGREES = 60;
const PUSHER_UP_SEC = (175 - 5) / 500 + 0.15;
const PUSHER_DOWN_SEC = (63 - 5) / 500 + 20 / 60 + (175 - 83) / 500 + 0.15;

interface Geometry {
    topDistance: number;
    midPulleyToWall: number;
    q: number;
    dt: number;
    dp: number;
    dm: number;
    circumference: number;
    offsetX: number;
    offsetY: number;
    width: number;
    stepsPerMm: number;
}

function makeGeometry(topDistance: number, pulleyDiameter = DEFAULT_PULLEY_DIAMETER, midPulleyToWall = 35): Geometry {
    const q = pulleyDiameter / (2 * Math.SQRT2);
    const offsetX = SAFE_X_FRACTION * topDistance;
    const circumference = pulleyDiameter * Math.PI;
    return {
        topDistance,
        midPulleyToWall,
        q,
        dt: PULLEY_AXIS_DISTANCE - 2 * q,
        dp: q,
        dm: AXES_TO_CENTER_OF_MASS + q,
        circumference,
        offsetX,
        offsetY: SAFE_Y_FRACTION * topDistance,
        width: topDistance - 2 * offsetX,
        stepsPerMm: STEPS_PER_ROTATION / circumference,
    };
}

function tangentPoints(g: Geometry, fx: number, fy: number, gamma: number) {
    const s = g.dt * 0.5;
    const c = Math.cos(gamma);
    const sn = Math.sin(gamma);
    return {
        lx: fx - (s * c - g.dp * sn),
        ly: fy - (s * sn + g.dp * c),
        rx: fx + (s * c + g.dp * sn),
        ry: fy + (s * sn - g.dp * c),
    };
}

function solveTorque(g: Geometry, phiL: number, phiR: number, fL: number, fR: number, gammaInit: number): number {
    const s = g.dt * 0.5;
    const fG = MASS_BOT * G;
    let best = 99999999;
    let bestT = 99999999;
    for (
        let gamma = gammaInit - GAMMA_WINDOW;
        gamma > -GAMMA_LIMIT && gamma < GAMMA_LIMIT && gamma <= gammaInit + GAMMA_WINDOW;
        gamma += GAMMA_STEP
    ) {
        const tL = s * Math.sin(phiL - gamma) * fL;
        const tR = s * Math.sin(phiR + gamma) * fR;
        const tM = g.dm * Math.tan(gamma) * fG * Math.cos(gamma);
        const t = tR - tL + tM;
        if (Math.abs(t) < Math.abs(bestT)) {
            bestT = t;
            best = gamma;
        } else {
            return best;
        }
    }
    return best;
}

function beltLengths(g: Geometry, x: number, y: number, lastGamma: number) {
    const fx = x + g.offsetX;
    const fy = y + g.offsetY;
    let gamma = lastGamma;
    let fL = 0;
    let fR = 0;
    const fG = MASS_BOT * G;
    for (let i = 0; i < 20; i++) {
        const t = tangentPoints(g, fx, fy, gamma);
        const phiL = Math.atan2(t.ly, t.lx);
        const phiR = Math.atan2(t.ry, g.topDistance - t.rx);
        fR = (fG * Math.cos(phiL)) / Math.sin(phiL + phiR);
        fL = (fG * Math.cos(phiR)) / Math.sin(phiL + phiR);
        const last = gamma;
        gamma = solveTorque(g, phiL, phiR, fL, fR, gamma);
        if (Math.abs(last - gamma) < GAMMA_DONE) break;
    }
    const t = tangentPoints(g, fx, fy, gamma);
    const leftFlat = Math.hypot(t.lx, t.ly);
    const rightFlat = Math.hypot(g.topDistance - t.rx, t.ry);
    const left = Math.hypot(leftFlat, g.midPulleyToWall) / (1 + BELT_ELONGATION * fL);
    const right = Math.hypot(rightFlat, g.midPulleyToWall) / (1 + BELT_ELONGATION * fR);
    return {
        left: Math.trunc((left / g.circumference) * STEPS_PER_ROTATION),
        right: Math.trunc((right / g.circumference) * STEPS_PER_ROTATION),
        gamma,
        leftLoad: fL / fG,
        rightLoad: fR / fG,
    };
}

function maxBeltLoad(g: Geometry, x: number, y: number, gamma: number): number {
    const t = tangentPoints(g, x + g.offsetX, y + g.offsetY, gamma);
    const phiL = Math.atan2(t.ly, t.lx);
    const phiR = Math.atan2(t.ry, g.topDistance - t.rx);
    return Math.max(Math.cos(phiL), Math.cos(phiR)) / Math.sin(phiL + phiR);
}

function loadSpeedLimit(load: number): number {
    if (!(load > LOAD_LIMIT.freeLoad)) return 1e9;
    if (load >= LOAD_LIMIT.fullLoad) return LOAD_LIMIT.loadedSpeed;
    return LOAD_LIMIT.freeSpeed + ((load - LOAD_LIMIT.freeLoad) / (LOAD_LIMIT.fullLoad - LOAD_LIMIT.freeLoad)) * (LOAD_LIMIT.loadedSpeed - LOAD_LIMIT.freeSpeed);
}

function limitsAt(load: number, speed: number, net: number) {
    let light = (LOAD_RAMP.heavyLoad - load) / (LOAD_RAMP.heavyLoad - LOAD_RAMP.lightLoad);
    if (!(light > 0)) light = 0;
    if (light > 1) light = 1;
    if (!(net <= 1)) net = 1;
    if (net < 1e-3) net = 1e-3;
    const netTop = Math.min(speed, LOAD_RAMP.heavySpeed);
    const capStart = LOAD_RAMP.heavyStartSpeed + light * (LOAD_RAMP.startSpeed - LOAD_RAMP.heavyStartSpeed);
    const capAcceleration = LOAD_RAMP.heavyAcceleration + light * (LOAD_RAMP.acceleration - LOAD_RAMP.heavyAcceleration);
    return {
        maxSpeed: Math.min(netTop + light * (speed - netTop), netTop / net),
        startSpeed: Math.max(START_SPEED, Math.min(capStart, START_SPEED / net)),
        acceleration: Math.max(ACCELERATION, Math.min(capAcceleration, ACCELERATION / net)),
    };
}

function netFraction(px: number, py: number, dx: number, dy: number, nx: number, ny: number): number {
    const length = Math.hypot(dx, dy);
    if (!(length > 0)) return 1;
    const netX = 0.5 * px + dx + 0.5 * nx;
    const netY = 0.5 * py + dy + 0.5 * ny;
    const netLength = Math.hypot(netX, netY);
    const along = netLength > 0 ? Math.abs(dx * netX + dy * netY) / (length * netLength) : 0;
    return Math.min(1, Math.max(along, length / LOAD_RAMP.longLine, 0));
}

function junctionSpeed(maxSpeed: number, ux: number, uy: number, vx: number, vy: number, startSpeed: number): number {
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu === 0 || lv === 0 || maxSpeed <= startSpeed) return Math.min(maxSpeed, startSpeed);
    const cosAngle = Math.min(1, Math.max(-1, (ux * vx + uy * vy) / (lu * lv)));
    const sinHalf = Math.sqrt((1 - cosAngle) / 2);
    if (sinHalf * 2 * maxSpeed <= startSpeed) return maxSpeed;
    return Math.min(maxSpeed, Math.max(startSpeed, startSpeed / (2 * sinHalf)));
}

function curveLimitsAt(load: number, speed: number) {
    let light = (LOAD_RAMP.heavyLoad - load) / (LOAD_RAMP.heavyLoad - LOAD_RAMP.lightLoad);
    if (!(light > 0)) light = 0;
    if (light > 1) light = 1;
    const heavyTop = Math.min(speed, LOAD_RAMP.heavySpeed);
    return {
        maxSpeed: heavyTop + light * (speed - heavyTop),
        startSpeed: START_SPEED,
        acceleration: ACCELERATION,
    };
}

function curveProfileSeconds(
    arcS: Float32Array,
    kappa: Float32Array,
    stepsPerMm: number,
    entrySpeed: number,
    exitSpeed: number,
    maxSpeed: number,
    startSpeed: number,
    acceleration: number,
): number {
    const samples = arcS.length - 1;
    if (samples <= 0 || !(arcS[samples] > 0)) return 0;
    const lowest = Math.min(startSpeed, maxSpeed);
    const twoA = 2 * acceleration;
    const v = new Float64Array(samples + 1);
    for (let i = 0; i <= samples; i++) {
        const k = kappa[i];
        const cap = k > 1e-9 ? Math.sqrt((acceleration * stepsPerMm) / k) : maxSpeed;
        v[i] = Math.max(lowest, Math.min(maxSpeed, cap));
    }
    v[0] = Math.max(lowest, Math.min(v[0], entrySpeed, maxSpeed));
    v[samples] = Math.max(lowest, Math.min(v[samples], exitSpeed, maxSpeed));
    for (let i = 1; i <= samples; i++) {
        const dsSteps = Math.max(0, (arcS[i] - arcS[i - 1]) * stepsPerMm);
        const reach = Math.sqrt(v[i - 1] * v[i - 1] + twoA * dsSteps);
        if (reach < v[i]) v[i] = reach;
    }
    for (let i = samples - 1; i >= 0; i--) {
        const dsSteps = Math.max(0, (arcS[i + 1] - arcS[i]) * stepsPerMm);
        const reach = Math.sqrt(v[i + 1] * v[i + 1] + twoA * dsSteps);
        if (reach < v[i]) v[i] = reach;
    }
    let sec = 0;
    for (let i = 0; i < samples; i++) {
        const dsSteps = Math.max(0, (arcS[i + 1] - arcS[i]) * stepsPerMm);
        if (dsSteps <= 0) continue;
        sec += dsSteps / Math.max(lowest, 0.5 * (v[i] + v[i + 1]));
    }
    return sec;
}

function rampSeconds(lineSteps: number, entrySpeed: number, exitSpeed: number, maxSpeed: number, startSpeed: number, acceleration: number): number {
    if (!(lineSteps > 0)) return 0;
    const top = maxSpeed;
    const lowest = Math.min(startSpeed, top);
    const a = acceleration;
    const v0 = Math.min(top, Math.max(entrySpeed, lowest));
    const v1 = Math.min(top, Math.max(exitSpeed, lowest));
    const up = (top * top - v0 * v0) / (2 * a);
    const down = (top * top - v1 * v1) / (2 * a);
    if (up + down <= lineSteps) return (top - v0) / a + (top - v1) / a + (lineSteps - up - down) / top;
    if (v0 * v0 + 2 * a * lineSteps <= v1 * v1) return (Math.sqrt(v0 * v0 + 2 * a * lineSteps) - v0) / a;
    if (v1 * v1 + 2 * a * lineSteps <= v0 * v0) return (Math.sqrt(v1 * v1 + 2 * a * lineSteps) - v1) / a;
    const peak = Math.sqrt((2 * a * lineSteps + v0 * v0 + v1 * v1) / 2);
    return (peak - v0) / a + (peak - v1) / a;
}

function penTimingOf(cfg: MachineTimingConfig): { upSec: number; downSec: number } {
    if (cfg.pusherPen) return { upSec: PUSHER_UP_SEC, downSec: PUSHER_DOWN_SEC };
    const travel = cfg.penDownAngle !== undefined && cfg.penDownAngle >= 0
        ? Math.abs(GEAR_UP_ANGLE - cfg.penDownAngle)
        : GEAR_DEFAULT_TRAVEL_DEGREES;
    const sec = travel === 0 ? 0 : travel / SERVO_DEG_PER_SEC + SERVO_SETTLE_SEC;
    return { upSec: sec, downSec: sec };
}

/**
 * Exact synchronous firmware drawing duration [seconds], matching ui/src/simulation/timeline.ts.
 */
export function measureDrawingSecondsExact(commands: string[], cfg: MachineTimingConfig): number {
    const g = makeGeometry(cfg.topDistance, cfg.pulleyDiameter, cfg.pusherPen ? 49 : 41);
    const penTiming = penTimingOf(cfg);
    const homeX = g.width * 0.5;
    const homeY = HOME_Y;
    const startSol = beltLengths(g, homeX, homeY, 0);

    const cap = commands.length + 2;
    const kind = new Uint8Array(cap); // 0 = MOVE, 1 = PEN, 2 = CURVE
    const dxArr = new Float32Array(cap);      // outgoing vector (or line vector)
    const dyArr = new Float32Array(cap);
    const inDxArr = new Float32Array(cap);    // incoming tangent vector
    const inDyArr = new Float32Array(cap);
    const lenArr = new Float32Array(cap);     // path length [mm] (chord for MOVE, arc length for CURVE)
    const stepsArr = new Float32Array(cap);
    const loadArr = new Float32Array(cap);
    const capArr = new Float32Array(cap);
    const penSecArr = new Float32Array(cap);
    const curveProfiles = new Map<number, { arcS: Float32Array; kappa: Float32Array }>();

    let count = 0;
    let wx = homeX;
    let wy = homeY;
    let gamma = startSol.gamma;
    let leftSteps = startSol.left;
    let rightSteps = startSol.right;
    let penDown = false;

    const offsetX = Number.isFinite(cfg.paperOffsetX) ? cfg.paperOffsetX! : 0;
    const offsetY = Number.isFinite(cfg.paperOffsetY) ? cfg.paperOffsetY! : 0;

    const addMove = (rawTx: number, rawTy: number) => {
        if (!Number.isFinite(rawTx) || !Number.isFinite(rawTy)) return;
        const tx = rawTx + offsetX;
        const ty = rawTy + offsetY;
        const i = count++;
        kind[i] = 0;
        const dx = tx - wx;
        const dy = ty - wy;
        dxArr[i] = dx;
        dyArr[i] = dy;
        inDxArr[i] = dx;
        inDyArr[i] = dy;
        lenArr[i] = Math.hypot(dx, dy);
        loadArr[i] = maxBeltLoad(g, tx, ty, gamma);

        let steps = 0;
        let speedCap = 1e9;
        let guard = 0;
        const maxSteps = Math.ceil(Math.hypot(tx - wx, ty - wy)) + 16;
        while (!(wx === tx && wy === ty) && guard++ < maxSteps) {
            const d = Math.hypot(tx - wx, ty - wy);
            if (d <= 1) {
                wx = tx;
                wy = ty;
            } else {
                wx += (1 / d) * (tx - wx);
                wy += (1 / d) * (ty - wy);
            }
            const s = beltLengths(g, wx, wy, gamma);
            gamma = s.gamma;
            const dLeft = Math.abs(leftSteps - s.left);
            const dRight = Math.abs(rightSteps - s.right);
            const lead = Math.max(dLeft, dRight);
            steps += lead;
            if (lead > 0) {
                const leftLimit = s.left < leftSteps ? loadSpeedLimit(s.leftLoad) * (lead / Math.max(dLeft, 1e-9)) : 1e9;
                const rightLimit = s.right < rightSteps ? loadSpeedLimit(s.rightLoad) * (lead / Math.max(dRight, 1e-9)) : 1e9;
                speedCap = Math.min(speedCap, leftLimit, rightLimit);
            }
            leftSteps = s.left;
            rightSteps = s.right;
        }
        stepsArr[i] = steps;
        capArr[i] = speedCap;
    };

    const addCurve = (c1x: number, c1y: number, c2x: number, c2y: number, endX: number, endY: number) => {
        const p0 = { x: wx, y: wy };
        const c1 = { x: c1x + offsetX, y: c1y + offsetY };
        const c2 = { x: c2x + offsetX, y: c2y + offsetY };
        const p3 = { x: endX + offsetX, y: endY + offsetY };
        const arcLen = cubicArcLength(p0, c1, c2, p3);
        const i = count++;
        kind[i] = 2;
        const st = cubicStartTangent(p0, c1, c2, p3);
        const et = cubicEndTangent(p0, c1, c2, p3);
        const stL = Math.hypot(st.x, st.y);
        const etL = Math.hypot(et.x, et.y);
        inDxArr[i] = stL > 1e-9 ? (st.x / stL) * arcLen : p3.x - p0.x;
        inDyArr[i] = stL > 1e-9 ? (st.y / stL) * arcLen : p3.y - p0.y;
        dxArr[i] = etL > 1e-9 ? (et.x / etL) * arcLen : p3.x - p0.x;
        dyArr[i] = etL > 1e-9 ? (et.y / etL) * arcLen : p3.y - p0.y;
        lenArr[i] = arcLen;
        const mid = evalCubic(p0, c1, c2, p3, 0.5);
        loadArr[i] = Math.max(maxBeltLoad(g, p3.x, p3.y, gamma), maxBeltLoad(g, mid.x, mid.y, gamma));

        const samples = Math.max(1, Math.ceil(arcLen));
        let steps = 0;
        let speedCap = 1e9;
        for (let k = 1; k <= samples; k++) {
            const t = k / samples;
            const pt = evalCubic(p0, c1, c2, p3, t);
            wx = pt.x;
            wy = pt.y;
            const s = beltLengths(g, wx, wy, gamma);
            gamma = s.gamma;
            const dLeft = Math.abs(leftSteps - s.left);
            const dRight = Math.abs(rightSteps - s.right);
            const lead = Math.max(dLeft, dRight);
            steps += lead;
            if (lead > 0) {
                const leftLimit = s.left < leftSteps ? loadSpeedLimit(s.leftLoad) * (lead / Math.max(dLeft, 1e-9)) : 1e9;
                const rightLimit = s.right < rightSteps ? loadSpeedLimit(s.rightLoad) * (lead / Math.max(dRight, 1e-9)) : 1e9;
                speedCap = Math.min(speedCap, leftLimit, rightLimit);
            }
            leftSteps = s.left;
            rightSteps = s.right;
        }
        const profSamples = 16;
        const arcS = new Float32Array(profSamples + 1);
        const kappa = new Float32Array(profSamples + 1);
        for (let k = 0; k <= profSamples; k++) {
            const t = k / profSamples;
            if (k > 0) arcS[k] = arcS[k - 1] + cubicSpanLength(p0, c1, c2, p3, (k - 1) / profSamples, t);
            kappa[k] = cubicCurvature(p0, c1, c2, p3, t);
        }
        curveProfiles.set(i, { arcS, kappa });
        stepsArr[i] = steps;
        capArr[i] = speedCap;
    };

    const addPen = (lower: boolean) => {
        const i = count++;
        kind[i] = 1;
        penSecArr[i] = lower === penDown ? 0 : lower ? penTiming.downSec : penTiming.upSec;
        penDown = lower;
    };

    for (let li = 0; li < commands.length; li++) {
        const line = commands[li];
        if (!line) continue;
        const c = line.charCodeAt(0);
        if (c === 100 || c === 104) continue; // d, h
        if (c === 112) {
            addPen(line.charCodeAt(1) === 49);
            continue;
        }
        if (c === 99) {
            const curve = parseCurveCommand(line);
            if (curve) {
                addCurve(curve.c1.x, curve.c1.y, curve.c2.x, curve.c2.y, curve.end.x, curve.end.y);
            }
            continue;
        }
        const space = line.indexOf(' ');
        if (space < 0) continue;
        addMove(parseFloat(line.slice(0, space)), parseFloat(line.slice(space + 1)));
    }
    // Return home in wall safe-zone coordinates (homeX, homeY already in wall coordinates).
    const returnTx = homeX - offsetX;
    const returnTy = homeY - offsetY;
    addMove(returnTx, returnTy);

    let lastExitSpeed = 0;
    let lastX = 0;
    let lastY = 0;
    let positionLoad = maxBeltLoad(g, homeX, homeY, startSol.gamma);
    const homeIdx = count - 1;
    let time = 0;

    for (let i = 0; i < count; i++) {
        if (kind[i] === 1) {
            lastExitSpeed = 0;
            lastX = 0;
            lastY = 0;
            time += penSecArr[i];
            continue;
        }
        const isCurve = kind[i] === 2;
        const dx = dxArr[i];
        const dy = dyArr[i];
        const load = loadArr[i];
        const n = i + 1;
        const hasNext = n < homeIdx && kind[n] !== 1;
        const nx = hasNext ? inDxArr[n] : 0;
        const ny = hasNext ? inDyArr[n] : 0;
        const nLoad = hasNext ? loadArr[n] : 0;

        const line = isCurve
            ? curveLimitsAt(Math.max(positionLoad, load), cfg.drawSpeed)
            : limitsAt(Math.max(positionLoad, load), cfg.drawSpeed, netFraction(lastX, lastY, dx, dy, nx, ny));
        let exitSpeed = line.startSpeed;
        if (hasNext) {
            const after = kind[n] === 2
                ? curveLimitsAt(Math.max(load, nLoad), cfg.drawSpeed)
                : limitsAt(Math.max(load, nLoad), cfg.drawSpeed, netFraction(dx, dy, nx, ny, dx, dy));
            exitSpeed = junctionSpeed(
                Math.min(line.maxSpeed, after.maxSpeed),
                dx, dy, nx, ny,
                Math.min(line.startSpeed, after.startSpeed),
            );
        }
        const entrySpeed = Math.max(lastExitSpeed, line.startSpeed);
        lastExitSpeed = exitSpeed;
        lastX = dx;
        lastY = dy;
        positionLoad = load;

        const length = lenArr[i];
        if (!(length > 0)) continue;
        const leadRatio = stepsArr[i] / (length * g.stepsPerMm);
        const maxSpeed = Math.min(line.maxSpeed, capArr[i]);
        const curveProf = isCurve ? curveProfiles.get(i) : undefined;
        if (curveProf) {
            time += leadRatio * curveProfileSeconds(curveProf.arcS, curveProf.kappa, g.stepsPerMm, entrySpeed, exitSpeed, maxSpeed, line.startSpeed, line.acceleration)
                + SEGMENT_PLAN_SEC
                + LINE_PLAN_SEC;
        } else {
            time += leadRatio * rampSeconds(length * g.stepsPerMm, entrySpeed, exitSpeed, maxSpeed, line.startSpeed, line.acceleration)
                + Math.ceil(length) * SEGMENT_PLAN_SEC
                + LINE_PLAN_SEC;
        }
    }

    return time;
}

/**
 * Fast surrogate timing [seconds] (~0.1 ms) for Stage 1 coarse optimizer sweeps.
 * Uses approximate average belt lead ratio + per-vertex planning & junction cost + exact pen lift time.
 */
export function estimateDrawingSecondsFast(
    distanceMm: number,
    moveCount: number,
    penLiftCount: number,
    cfg: MachineTimingConfig,
): number {
    const g = makeGeometry(cfg.topDistance, cfg.pulleyDiameter, cfg.pusherPen ? 49 : 41);
    const penTiming = penTimingOf(cfg);
    // Average effective step rate along zig-zag segments is bounded by startSpeed / heavySpeed and drawSpeed.
    const effSpeed = Math.min(cfg.drawSpeed, 1350);
    const mmPerSec = effSpeed / (g.stepsPerMm * 0.92);
    const travelSec = distanceMm / Math.max(5, mmPerSec);
    const planSec = distanceMm * SEGMENT_PLAN_SEC + moveCount * (LINE_PLAN_SEC + 0.004);
    const liftSec = penLiftCount * (penTiming.upSec + penTiming.downSec);
    return travelSec + planSec + liftSec;
}
