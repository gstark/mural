// Cubic Bezier parsing and evaluation helpers shared by Paper mode, Timeline simulation,
// and DrawingSimulation rendering (matches src/cubiccurve.cpp and worker/src/curveFit.ts).

export interface CurvePt {
  x: number
  y: number
}

const GL_X = [
  0.046910077030668004,
  0.23076534494715845,
  0.5,
  0.7692346550528415,
  0.9530899229693320,
]
const GL_W = [
  0.11846344252809454,
  0.23931433524968324,
  0.28444444444444444,
  0.23931433524968324,
  0.11846344252809454,
]

export function parseCurveCommand(line: string): { c1: CurvePt; c2: CurvePt; end: CurvePt } | null {
  if (line.length < 13 || line.charCodeAt(0) !== 99 || line.charCodeAt(1) !== 32) return null
  const parts = line.slice(2).trim().split(/\s+/)
  if (parts.length !== 6) return null
  const x1 = parseFloat(parts[0])
  const y1 = parseFloat(parts[1])
  const x2 = parseFloat(parts[2])
  const y2 = parseFloat(parts[3])
  const x3 = parseFloat(parts[4])
  const y3 = parseFloat(parts[5])
  if (
    !Number.isFinite(x1) || !Number.isFinite(y1) ||
    !Number.isFinite(x2) || !Number.isFinite(y2) ||
    !Number.isFinite(x3) || !Number.isFinite(y3)
  ) {
    return null
  }
  return { c1: { x: x1, y: y1 }, c2: { x: x2, y: y2 }, end: { x: x3, y: y3 } }
}

export function evalCubic(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): CurvePt {
  const u = 1 - t
  const u2 = u * u
  const t2 = t * t
  const b0 = u2 * u
  const b1 = 3 * u2 * t
  const b2 = 3 * u * t2
  const b3 = t2 * t
  return {
    x: b0 * p0.x + b1 * c1.x + b2 * c2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * c1.y + b2 * c2.y + b3 * p3.y,
  }
}

export function evalCubicD1(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): CurvePt {
  const u = 1 - t
  const k0 = 3 * u * u
  const k1 = 6 * u * t
  const k2 = 3 * t * t
  return {
    x: k0 * (c1.x - p0.x) + k1 * (c2.x - c1.x) + k2 * (p3.x - c2.x),
    y: k0 * (c1.y - p0.y) + k1 * (c2.y - c1.y) + k2 * (p3.y - c2.y),
  }
}

export function evalCubicD2(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): CurvePt {
  const u = 1 - t
  return {
    x: 6 * u * (c2.x - 2 * c1.x + p0.x) + 6 * t * (p3.x - 2 * c2.x + c1.x),
    y: 6 * u * (c2.y - 2 * c1.y + p0.y) + 6 * t * (p3.y - 2 * c2.y + c1.y),
  }
}

export function cubicStartTangent(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt): CurvePt {
  const eps = 1e-9
  let dx = c1.x - p0.x
  let dy = c1.y - p0.y
  if (dx * dx + dy * dy > eps) return { x: dx, y: dy }
  dx = c2.x - p0.x
  dy = c2.y - p0.y
  if (dx * dx + dy * dy > eps) return { x: dx, y: dy }
  return { x: p3.x - p0.x, y: p3.y - p0.y }
}

export function cubicEndTangent(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt): CurvePt {
  const eps = 1e-9
  let dx = p3.x - c2.x
  let dy = p3.y - c2.y
  if (dx * dx + dy * dy > eps) return { x: dx, y: dy }
  dx = p3.x - c1.x
  dy = p3.y - c1.y
  if (dx * dx + dy * dy > eps) return { x: dx, y: dy }
  return { x: p3.x - p0.x, y: p3.y - p0.y }
}

export function cubicCurvature(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t: number): number {
  const d1 = evalCubicD1(p0, c1, c2, p3, t)
  const s2 = d1.x * d1.x + d1.y * d1.y
  if (s2 < 1e-12) return 0
  const d2 = evalCubicD2(p0, c1, c2, p3, t)
  return Math.abs(d1.x * d2.y - d1.y * d2.x) / (s2 * Math.sqrt(s2))
}

export function cubicSpanLength(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt, t0: number, t1: number): number {
  const dt = t1 - t0
  let sum = 0
  for (let i = 0; i < 5; i++) {
    const d = evalCubicD1(p0, c1, c2, p3, t0 + dt * GL_X[i])
    sum += GL_W[i] * Math.hypot(d.x, d.y)
  }
  return sum * dt
}

export function cubicArcLength(p0: CurvePt, c1: CurvePt, c2: CurvePt, p3: CurvePt): number {
  let total = 0
  for (let s = 0; s < 4; s++) {
    total += cubicSpanLength(p0, c1, c2, p3, s * 0.25, (s + 1) * 0.25)
  }
  return total
}

export function sampleCubicProfile(
  p0: CurvePt,
  c1: CurvePt,
  c2: CurvePt,
  p3: CurvePt,
  samples = 16,
): { arcS: Float32Array; kappa: Float32Array } {
  const arcS = new Float32Array(samples + 1)
  const kappa = new Float32Array(samples + 1)
  for (let i = 0; i <= samples; i++) {
    const t = i / samples
    if (i > 0) {
      arcS[i] = arcS[i - 1] + cubicSpanLength(p0, c1, c2, p3, (i - 1) / samples, t)
    }
    kappa[i] = cubicCurvature(p0, c1, c2, p3, t)
  }
  return { arcS, kappa }
}

/** Extracts the sub-Bezier over parameter interval [a, b] in [0, 1] via De Casteljau. */
export function subCubic(
  p0: CurvePt,
  c1: CurvePt,
  c2: CurvePt,
  p3: CurvePt,
  a: number,
  b: number,
): [CurvePt, CurvePt, CurvePt, CurvePt] {
  const split = (q0: CurvePt, q1: CurvePt, q2: CurvePt, q3: CurvePt, t: number) => {
    const lerp = (u: CurvePt, v: CurvePt): CurvePt => ({ x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t })
    const p01 = lerp(q0, q1)
    const p12 = lerp(q1, q2)
    const p23 = lerp(q2, q3)
    const p012 = lerp(p01, p12)
    const p123 = lerp(p12, p23)
    const pm = lerp(p012, p123)
    return {
      left: [q0, p01, p012, pm] as [CurvePt, CurvePt, CurvePt, CurvePt],
      right: [pm, p123, p23, q3] as [CurvePt, CurvePt, CurvePt, CurvePt],
    }
  }
  const [, r1, r2, r3] = split(p0, c1, c2, p3, a).right
  const r0 = evalCubic(p0, c1, c2, p3, a)
  if (b >= 1) return [r0, r1, r2, r3]
  const u = a < 1 ? (b - a) / (1 - a) : 1
  return split(r0, r1, r2, r3, Math.max(0, Math.min(1, u))).left
}

export function flattenCubicAdaptive(
  p0: CurvePt,
  c1: CurvePt,
  c2: CurvePt,
  p3: CurvePt,
  flatnessMm = 0.12,
  maxDepth = 8,
): CurvePt[] {
  const out: CurvePt[] = []
  const tolSq = 16 * flatnessMm * flatnessMm

  const subdivide = (
    x0: number, y0: number,
    x1: number, y1: number,
    x2: number, y2: number,
    x3: number, y3: number,
    depth: number,
  ) => {
    const ux = 3 * x1 - 2 * x0 - x3
    const uy = 3 * y1 - 2 * y0 - y3
    const vx = 3 * x2 - x0 - 2 * x3
    const vy = 3 * y2 - y0 - 2 * y3
    if (depth >= maxDepth || Math.max(ux * ux + uy * uy, vx * vx + vy * vy) <= tolSq) {
      out.push({ x: x3, y: y3 })
      return
    }
    const x01 = 0.5 * (x0 + x1), y01 = 0.5 * (y0 + y1)
    const x12 = 0.5 * (x1 + x2), y12 = 0.5 * (y1 + y2)
    const x23 = 0.5 * (x2 + x3), y23 = 0.5 * (y2 + y3)
    const x012 = 0.5 * (x01 + x12), y012 = 0.5 * (y01 + y12)
    const x123 = 0.5 * (x12 + x23), y123 = 0.5 * (y12 + y23)
    const xm = 0.5 * (x012 + x123), ym = 0.5 * (y012 + y123)
    subdivide(x0, y0, x01, y01, x012, y012, xm, ym, depth + 1)
    subdivide(xm, ym, x123, y123, x23, y23, x3, y3, depth + 1)
  }

  subdivide(p0.x, p0.y, c1.x, c1.y, c2.x, c2.y, p3.x, p3.y, 0)
  return out
}
