#include "cubiccurve.h"
#include <algorithm>
#include <cmath>

namespace CubicCurve {

namespace {
double clamp01(double v) {
    return std::max(0.0, std::min(1.0, v));
}

// 5-point Gauss-Legendre quadrature on [0, 1] for accurate arc length of each parameter span.
constexpr double GL_X[5] = {
    0.046910077030668004,
    0.23076534494715845,
    0.5,
    0.7692346550528415,
    0.9530899229693320,
};
constexpr double GL_W[5] = {
    0.11846344252809454,
    0.23931433524968324,
    0.28444444444444444,
    0.23931433524968324,
    0.11846344252809454,
};

double spanArcLength(const Bezier &b, double t0, double t1) {
    const double dt = t1 - t0;
    double sum = 0.0;
    for (int i = 0; i < 5; i++) {
        const Vec2 d = b.derivativeAt(t0 + dt * GL_X[i]);
        sum += GL_W[i] * std::hypot(d.x, d.y);
    }
    return sum * dt;
}
}  // namespace

Vec2 Bezier::pointAt(double t) const {
    const double u = 1.0 - t;
    const double u2 = u * u;
    const double t2 = t * t;
    const double b0 = u2 * u;
    const double b1 = 3.0 * u2 * t;
    const double b2 = 3.0 * u * t2;
    const double b3 = t2 * t;
    return {
        b0 * x0 + b1 * x1 + b2 * x2 + b3 * x3,
        b0 * y0 + b1 * y1 + b2 * y2 + b3 * y3,
    };
}

Vec2 Bezier::derivativeAt(double t) const {
    const double u = 1.0 - t;
    const double c0 = 3.0 * u * u;
    const double c1 = 6.0 * u * t;
    const double c2 = 3.0 * t * t;
    return {
        c0 * (x1 - x0) + c1 * (x2 - x1) + c2 * (x3 - x2),
        c0 * (y1 - y0) + c1 * (y2 - y1) + c2 * (y3 - y2),
    };
}

Vec2 Bezier::secondDerivativeAt(double t) const {
    const double u = 1.0 - t;
    return {
        6.0 * u * (x2 - 2.0 * x1 + x0) + 6.0 * t * (x3 - 2.0 * x2 + x1),
        6.0 * u * (y2 - 2.0 * y1 + y0) + 6.0 * t * (y3 - 2.0 * y2 + y1),
    };
}

Vec2 Bezier::startTangent() const {
    constexpr double eps = 1e-9;
    Vec2 v{x1 - x0, y1 - y0};
    if (v.x * v.x + v.y * v.y > eps) return v;
    v = {x2 - x0, y2 - y0};
    if (v.x * v.x + v.y * v.y > eps) return v;
    return {x3 - x0, y3 - y0};
}

Vec2 Bezier::endTangent() const {
    constexpr double eps = 1e-9;
    Vec2 v{x3 - x2, y3 - y2};
    if (v.x * v.x + v.y * v.y > eps) return v;
    v = {x3 - x1, y3 - y1};
    if (v.x * v.x + v.y * v.y > eps) return v;
    return {x3 - x0, y3 - y0};
}

double Bezier::curvatureAt(double t) const {
    const Vec2 d1 = derivativeAt(t);
    const double speed2 = d1.x * d1.x + d1.y * d1.y;
    if (speed2 < 1e-12) return 0.0;
    const Vec2 d2 = secondDerivativeAt(t);
    const double cross = std::fabs(d1.x * d2.y - d1.y * d2.x);
    return cross / (speed2 * std::sqrt(speed2));
}

double Bezier::arcLength() const {
    double total = 0.0;
    constexpr int spans = 4;
    for (int i = 0; i < spans; i++) {
        total += spanArcLength(*this, double(i) / spans, double(i + 1) / spans);
    }
    return total;
}

double curvatureSpeedLimit(double kappaMm, double stepsPerMm, double maxSpeed,
                           const MotionProfile::RampLimits &limits) {
    const double lowest = std::min(limits.startSpeed, maxSpeed);
    if (!(kappaMm > 1e-9) || !(stepsPerMm > 0.0) || !(limits.acceleration > 0.0)) {
        return maxSpeed;
    }
    // Centripetal acceleration a_lat = v_mm^2 * kappa <= a_mm
    // => (v / stepsPerMm)^2 * kappa <= acceleration / stepsPerMm
    // => v <= sqrt(acceleration * stepsPerMm / kappa).
    const double v = std::sqrt((limits.acceleration * stepsPerMm) / kappaMm);
    return std::max(lowest, std::min(maxSpeed, v));
}

double adaptiveStepMm(double kappaMm, double minStepMm, double maxStepMm, double maxSagittaMm) {
    if (!(kappaMm > 1e-9) || !(maxSagittaMm > 0.0)) {
        return maxStepMm;
    }
    // Sagitta of chord ds on radius R = 1/kappa is ds^2 * kappa / 8 <= maxSagittaMm.
    const double ds = std::sqrt((8.0 * maxSagittaMm) / kappaMm);
    return std::max(minStepMm, std::min(maxStepMm, ds));
}

void Profile::build(const Bezier &b, double spm, double maxSpd,
                    double entrySpeed, double exitSpeed,
                    const MotionProfile::RampLimits &lim) {
    curve = b;
    stepsPerMm = float(spm);
    maxSpeed = float(maxSpd);
    limits = lim;

    const float lowest = float(std::min(lim.startSpeed, maxSpd));
    const float top = float(maxSpd);
    const float twoA = float(2.0 * lim.acceleration);

    arcS[0] = 0.0f;
    for (int i = 0; i < KNOTS; i++) {
        const double t = double(i) / SAMPLES;
        if (i > 0) {
            const double tPrev = double(i - 1) / SAMPLES;
            arcS[i] = arcS[i - 1] + float(spanArcLength(b, tPrev, t));
        }
        const double k = b.curvatureAt(t);
        kappa[i] = float(k);
        speed[i] = float(curvatureSpeedLimit(k, spm, maxSpd, lim));
    }
    totalLengthMm = arcS[SAMPLES];
    restartSMm = -1.0f;

    speed[0] = std::max(lowest, std::min(speed[0], float(std::min(entrySpeed, maxSpd))));
    speed[SAMPLES] = std::max(lowest, std::min(speed[SAMPLES], float(std::min(exitSpeed, maxSpd))));

    // Forward acceleration pass: v[i]^2 <= v[i-1]^2 + 2 a ds_steps.
    for (int i = 1; i < KNOTS; i++) {
        const float dsSteps = std::max(0.0f, (arcS[i] - arcS[i - 1]) * stepsPerMm);
        const float reachable = std::sqrt(speed[i - 1] * speed[i - 1] + twoA * dsSteps);
        if (reachable < speed[i]) speed[i] = reachable;
        speed[i] = std::max(lowest, std::min(top, speed[i]));
    }

    // Backward deceleration pass: v[i]^2 <= v[i+1]^2 + 2 a ds_steps.
    for (int i = SAMPLES - 1; i >= 0; i--) {
        const float dsSteps = std::max(0.0f, (arcS[i + 1] - arcS[i]) * stepsPerMm);
        const float reachable = std::sqrt(speed[i + 1] * speed[i + 1] + twoA * dsSteps);
        if (reachable < speed[i]) speed[i] = reachable;
        speed[i] = std::max(lowest, std::min(top, speed[i]));
    }
}

double Profile::tAtArcLength(double sMm) const {
    const double fullLen = double(arcS[SAMPLES]);
    if (fullLen <= 1e-9 || sMm <= 0.0) return 0.0;
    if (sMm >= fullLen) return 1.0;

    int lo = 0;
    int hi = SAMPLES;
    while (lo + 1 < hi) {
        const int mid = (lo + hi) >> 1;
        if (double(arcS[mid]) <= sMm) lo = mid;
        else hi = mid;
    }
    const double s0 = arcS[lo];
    const double s1 = arcS[hi];
    const double frac = (s1 > s0) ? clamp01((sMm - s0) / (s1 - s0)) : 0.0;
    return (lo + frac) / SAMPLES;
}

Vec2 Profile::pointAtArcLength(double sMm) const {
    if (sMm <= 0.0) return {curve.x0, curve.y0};
    if (sMm >= double(arcS[SAMPLES])) return {curve.x3, curve.y3};
    return curve.pointAt(tAtArcLength(sMm));
}

float Profile::speedAtArcLength(double sMm) const {
    const double fullLen = double(arcS[SAMPLES]);
    const float lowest = float(std::min(limits.startSpeed, double(maxSpeed)));
    const float twoA = float(2.0 * limits.acceleration);
    float v = speed[0];
    if (fullLen <= 1e-9 || sMm <= 0.0) {
        v = speed[0];
    } else if (sMm >= fullLen) {
        v = speed[SAMPLES];
    } else {
        int lo = 0;
        int hi = SAMPLES;
        while (lo + 1 < hi) {
            const int mid = (lo + hi) >> 1;
            if (double(arcS[mid]) <= sMm) lo = mid;
            else hi = mid;
        }
        const double s0 = arcS[lo];
        const double s1 = arcS[hi];
        const double frac = (s1 > s0) ? clamp01((sMm - s0) / (s1 - s0)) : 0.0;
        const float v0Sq = speed[lo] * speed[lo];
        const float v1Sq = speed[hi] * speed[hi];
        v = std::sqrt(std::max(0.0f, v0Sq + float(frac) * (v1Sq - v0Sq)));
    }
    if (restartSMm >= 0.0f) {
        const float dsSteps = std::max(0.0f, float(sMm - double(restartSMm)) * stepsPerMm);
        const float up = std::sqrt(lowest * lowest + twoA * dsSteps);
        if (up < v) v = up;
    }
    if (totalLengthMm < arcS[SAMPLES]) {
        const float remSteps = std::max(0.0f, float(double(totalLengthMm) - sMm) * stepsPerMm);
        const float down = std::sqrt(lowest * lowest + twoA * remSteps);
        if (down < v) v = down;
    }
    return std::max(lowest, std::min(maxSpeed, v));
}

double Profile::curvatureAtArcLength(double sMm) const {
    const double fullLen = double(arcS[SAMPLES]);
    if (fullLen <= 1e-9) return 0.0;
    if (sMm <= 0.0) return kappa[0];
    if (sMm >= fullLen) return kappa[SAMPLES];

    int lo = 0;
    int hi = SAMPLES;
    while (lo + 1 < hi) {
        const int mid = (lo + hi) >> 1;
        if (double(arcS[mid]) <= sMm) lo = mid;
        else hi = mid;
    }
    return std::max(double(kappa[lo]), double(kappa[hi]));
}

double Profile::nextArcLength(double currentSMm) const {
    const double rem = double(totalLengthMm) - currentSMm;
    if (rem <= 1e-9) return double(totalLengthMm);
    const double kNow = curvatureAtArcLength(currentSMm);
    const double probeStep = adaptiveStepMm(kNow);
    const double kAhead = curvatureAtArcLength(std::min(double(totalLengthMm), currentSMm + probeStep));
    const double step = adaptiveStepMm(std::max(kNow, kAhead));
    // Avoid leaving a tiny sliver (< 0.15 mm) on the final hop.
    if (rem <= step * 1.15) {
        return double(totalLengthMm);
    }
    return currentSMm + step;
}

void Profile::restartFrom(double currentSMm) {
    restartSMm = float(std::max(0.0, currentSMm));
}

void Profile::stopSoonFrom(double currentSMm) {
    const double curSpeed = speedAtArcLength(currentSMm);
    const double stopMm = (stepsPerMm > 0.0f)
        ? MotionProfile::stoppingSteps(curSpeed, limits) / double(stepsPerMm)
        : 0.0;
    const double stopAt = std::min(double(totalLengthMm), currentSMm + stopMm);
    totalLengthMm = float(stopAt);
}

}  // namespace CubicCurve
