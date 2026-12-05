// A port of the kinematic model in src/movement.cpp (see KinematicModel.md). The simulation uses
// the same equations as the firmware, so the tilt of the bot and the belt lengths, and with them
// the time of each move, are the values that Mural computes when it draws.

export const PULLEY_AXIS_DISTANCE = 89.5 // [mm] between the two pulley axes
const AXES_TO_CENTER_OF_MASS = 10.0 // [mm]
const MASS_BOT = 0.55 // [kg]
const G = 9.81
const BELT_ELONGATION = 5e-5 // [m/N]
const STEPS_PER_ROTATION = 200 * 8
export const DEFAULT_PULLEY_DIAMETER = 10.14926 // [mm]
/** The variants put the pulleys 29.5 mm and 41 mm from the wall. It changes the belt length by
 *  less than 0.1 % at a normal distance, so the board does not need to report it. */
const MID_PULLEY_TO_WALL = 35
export const HOME_Y = 350 // [mm] in image coordinates
export const SAFE_X_FRACTION = 0.2
export const SAFE_Y_FRACTION = 0.25

const DEG = Math.PI / 180
const GAMMA_STEP = 0.2 * DEG
const GAMMA_WINDOW = 2 * DEG
const GAMMA_LIMIT = 90 * DEG
const GAMMA_DONE = 0.25 * DEG

export interface Geometry {
  topDistance: number
  midPulleyToWall: number
  /** [mm] q: offset of each belt tangent point from its pulley center, in x and in y. */
  q: number
  /** [mm] distance between the tangent points. */
  dt: number
  /** [mm] from the tangent line down to the pen. */
  dp: number
  /** [mm] from the tangent line down to the center of mass. */
  dm: number
  circumference: number
  offsetX: number
  offsetY: number
  /** Width of the drawing area. */
  width: number
}

export function makeGeometry(
  topDistance: number,
  pulleyDiameter = DEFAULT_PULLEY_DIAMETER,
  midPulleyToWall = MID_PULLEY_TO_WALL,
): Geometry {
  const q = pulleyDiameter / (2 * Math.SQRT2)
  const offsetX = SAFE_X_FRACTION * topDistance
  return {
    topDistance,
    midPulleyToWall,
    q,
    dt: PULLEY_AXIS_DISTANCE - 2 * q,
    dp: q,
    dm: AXES_TO_CENTER_OF_MASS + q,
    circumference: pulleyDiameter * Math.PI,
    offsetX,
    offsetY: SAFE_Y_FRACTION * topDistance,
    width: topDistance - 2 * offsetX,
  }
}

/** Belt tangent points in frame coordinates (origin at the left nail, y down). */
export function tangentPoints(g: Geometry, fx: number, fy: number, gamma: number) {
  const s = g.dt / 2
  const c = Math.cos(gamma)
  const sn = Math.sin(gamma)
  return {
    lx: fx - (s * c - g.dp * sn),
    ly: fy - (s * sn + g.dp * c),
    rx: fx + (s * c + g.dp * sn),
    ry: fy + (s * sn - g.dp * c),
  }
}

function solveTorque(g: Geometry, phiL: number, phiR: number, fL: number, fR: number, gammaInit: number): number {
  const s = g.dt / 2
  const fG = MASS_BOT * G
  let best = 99999999
  let bestT = 99999999
  for (
    let gamma = gammaInit - GAMMA_WINDOW;
    gamma > -GAMMA_LIMIT && gamma < GAMMA_LIMIT && gamma <= gammaInit + GAMMA_WINDOW;
    gamma += GAMMA_STEP
  ) {
    const tL = s * Math.sin(phiL - gamma) * fL
    const tR = s * Math.sin(phiR + gamma) * fR
    const tM = g.dm * Math.tan(gamma) * fG * Math.cos(gamma)
    const t = tR - tL + tM
    if (Math.abs(t) < Math.abs(bestT)) {
      bestT = t
      best = gamma
    } else {
      return best
    }
  }
  return best
}

export interface Solution {
  /** Target motor positions, in steps, as the firmware truncates them. */
  left: number
  right: number
  gamma: number
  /** Belt force as a fraction of the weight of the bot. */
  leftLoad: number
  rightLoad: number
}

/** The firmware keeps the last tilt between calls, and so must the caller: pass the last gamma. */
export function beltLengths(g: Geometry, x: number, y: number, lastGamma: number): Solution {
  const fx = x + g.offsetX
  const fy = y + g.offsetY
  let gamma = lastGamma
  let fL = 0
  let fR = 0
  const fG = MASS_BOT * G
  for (let i = 0; i < 20; i++) {
    const t = tangentPoints(g, fx, fy, gamma)
    const phiL = Math.atan2(t.ly, t.lx)
    const phiR = Math.atan2(t.ry, g.topDistance - t.rx)
    fR = (fG * Math.cos(phiL)) / Math.sin(phiL + phiR)
    fL = (fG * Math.cos(phiR)) / Math.sin(phiL + phiR)
    const last = gamma
    gamma = solveTorque(g, phiL, phiR, fL, fR, gamma)
    if (Math.abs(last - gamma) < GAMMA_DONE) break
  }
  const t = tangentPoints(g, fx, fy, gamma)
  const leftFlat = Math.hypot(t.lx, t.ly)
  const rightFlat = Math.hypot(g.topDistance - t.rx, t.ry)
  const left = Math.hypot(leftFlat, g.midPulleyToWall) / (1 + BELT_ELONGATION * fL)
  const right = Math.hypot(rightFlat, g.midPulleyToWall) / (1 + BELT_ELONGATION * fR)
  return {
    left: Math.trunc((left / g.circumference) * STEPS_PER_ROTATION),
    right: Math.trunc((right / g.circumference) * STEPS_PER_ROTATION),
    gamma,
    leftLoad: fL / fG,
    rightLoad: fR / fG,
  }
}

/** Kinematics::getMaxBeltLoad: the larger belt load at (x, y) with the tilt `gamma`, as a fraction
 *  of the weight of the bot. It does not run the tilt solver. */
export function maxBeltLoad(g: Geometry, x: number, y: number, gamma: number): number {
  const t = tangentPoints(g, x + g.offsetX, y + g.offsetY, gamma)
  const phiL = Math.atan2(t.ly, t.lx)
  const phiR = Math.atan2(t.ry, g.topDistance - t.rx)
  return Math.max(Math.cos(phiL), Math.cos(phiR)) / Math.sin(phiL + phiR)
}

/** Motor steps for each mm of belt. */
export function stepsPerMm(g: Geometry): number {
  return STEPS_PER_ROTATION / g.circumference
}

export function stepsToMm(g: Geometry, steps: number): number {
  return (steps / STEPS_PER_ROTATION) * g.circumference
}
