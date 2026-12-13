#ifndef CubicCurve_h
#define CubicCurve_h

#include "motionprofile.h"

// Pure C++ cubic Bezier geometry and curvature-limited speed planning for drawing moves.
// Free of Arduino headers so PlatformIO native tests can verify it on the host.
namespace CubicCurve {

struct Vec2 {
    double x;
    double y;
    Vec2() : x(0.0), y(0.0) {}
    Vec2(double x, double y) : x(x), y(y) {}
};

struct Bezier {
    double x0, y0;
    double x1, y1;
    double x2, y2;
    double x3, y3;
    Bezier() : x0(0), y0(0), x1(0), y1(0), x2(0), y2(0), x3(0), y3(0) {}
    Bezier(double x0, double y0, double x1, double y1, double x2, double y2, double x3, double y3)
        : x0(x0), y0(y0), x1(x1), y1(y1), x2(x2), y2(y2), x3(x3), y3(y3) {}

    Vec2 pointAt(double t) const;
    Vec2 derivativeAt(double t) const;
    Vec2 secondDerivativeAt(double t) const;

    // Non-zero start/end direction vectors for junction speed checks, handling collapsed handles.
    Vec2 startTangent() const;
    Vec2 endTangent() const;

    // Curvature kappa(t) in [1/mm], 0 when degenerate.
    double curvatureAt(double t) const;

    // Total arc length [mm] approximated via uniform chord table.
    double arcLength() const;
};

// Maximum path speed [steps/s] for a given curvature kappa [1/mm] such that centripetal
// acceleration v^2 * kappa does not exceed `acceleration` [steps/s^2].
// Returns at least min(maxSpeed, startSpeed) and at most maxSpeed.
double curvatureSpeedLimit(double kappaMm, double stepsPerMm, double maxSpeed,
                           const MotionProfile::RampLimits &limits);

// Recommended chord step [mm] at curvature kappa [1/mm] keeping sagitta deviation <= maxSagittaMm,
// clamped to [minStepMm, maxStepMm].
double adaptiveStepMm(double kappaMm, double minStepMm = 0.25, double maxStepMm = 1.0,
                      double maxSagittaMm = 0.05);

// Precomputed arc-length and curvature-aware speed profile along a cubic Bezier.
// Uses KNOTS uniform parameter samples with forward and backward acceleration passes so the
// plotter smoothly slows before tight bends inside the curve and accelerates out of them.
struct Profile {
    static constexpr int SAMPLES = 16;
    static constexpr int KNOTS = SAMPLES + 1;

    Bezier curve;
    float arcS[KNOTS] = {};       // cumulative arc length at knot i [mm]
    float speed[KNOTS] = {};      // planned speed at knot i [steps/s]
    float kappa[KNOTS] = {};      // curvature at knot i [1/mm]
    float totalLengthMm = 0.0f;   // active end arc length [mm] (may be shortened by stopSoonFrom)
    float restartSMm = -1.0f;     // >= 0 after restartFrom()
    float stepsPerMm = 50.0f;
    float maxSpeed = 0.0f;
    MotionProfile::RampLimits limits;

    void build(const Bezier &b, double stepsPerMm, double maxSpeed,
               double entrySpeed, double exitSpeed,
               const MotionProfile::RampLimits &limits);

    // Maps arc distance s [mm] in [0, totalLengthMm] to parameter t in [0, 1].
    double tAtArcLength(double sMm) const;

    // Evaluates the point at arc distance s [mm].
    Vec2 pointAtArcLength(double sMm) const;

    // Local planned speed [steps/s] at arc distance s [mm].
    float speedAtArcLength(double sMm) const;

    // Local curvature [1/mm] at arc distance s [mm].
    double curvatureAtArcLength(double sMm) const;

    // Computes the next arc-length position [mm] after `currentSMm` using adaptive curvature
    // stepping, snapping cleanly to totalLengthMm when within one step of the end.
    double nextArcLength(double currentSMm) const;

    // Replans the speed profile from `currentSMm` onward after a mid-curve stop/pause.
    void restartFrom(double currentSMm);

    // Truncates the remaining profile so the plotter decelerates smoothly to startSpeed
    // starting from `currentSMm` (used by stopSoon).
    void stopSoonFrom(double currentSMm);
};

}  // namespace CubicCurve

#endif
