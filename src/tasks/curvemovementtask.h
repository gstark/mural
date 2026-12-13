#ifndef CurveMovementTask_h
#define CurveMovementTask_h

#include "movement.h"
#include "task.h"
#include "motionprofile.h"
#include "cubiccurve.h"

// Follows a cubic Bezier curve using curvature-adaptive arc-length increments, a precomputed
// curvature-limited speed profile, and Movement's pre-planned next-segment handoff.
class CurveMovementTask : public Task {
private:
    Movement *movement;
    CubicCurve::Bezier bezier;
    CubicCurve::Profile profile;
    double maxSpeed;
    double entrySpeed;
    double exitSpeed;
    MotionProfile::RampLimits limits;
    double currentS = 0.0;      // arc-length endpoint of the sub-segment currently running [mm]
    double preparedS = 0.0;     // arc-length endpoint of the pre-prepared next sub-segment [mm]
    bool hasPrepared = false;

    MotionProfile::Ramp makeSegmentRamp(double s0, double s1) const;
    void startSegmentFrom(double s0);

public:
    const static char *NAME;
    CurveMovementTask(Movement *movement, const CubicCurve::Bezier &bezier,
                      double maxSpeed, double entrySpeed, double exitSpeed,
                      const MotionProfile::RampLimits &limits = MotionProfile::RampLimits());
    bool isDone();
    void startRunning();
    void restartFromStop();
    void stopSoon();
    double arcLength() const { return double(profile.totalLengthMm); }
    const char *name() {
        return NAME;
    }
};

#endif
