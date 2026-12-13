#include "curvemovementtask.h"
#include <algorithm>
#include <cmath>

const char *CurveMovementTask::NAME = "CurveMovementTask";

CurveMovementTask::CurveMovementTask(Movement *movement, const CubicCurve::Bezier &bezier,
                                     double maxSpeed, double entrySpeed, double exitSpeed,
                                     const MotionProfile::RampLimits &limits)
    : movement(movement),
      bezier(bezier),
      maxSpeed(maxSpeed),
      entrySpeed(entrySpeed),
      exitSpeed(exitSpeed),
      limits(limits) {}

MotionProfile::Ramp CurveMovementTask::makeSegmentRamp(double s0, double s1) const {
    const float v0 = profile.speedAtArcLength(s0);
    const float v1 = profile.speedAtArcLength(s1);
    const float vMid = profile.speedAtArcLength(0.5 * (s0 + s1));
    const float localMax = std::max(v0, std::max(v1, vMid));
    const float segSteps = std::max(0.0f, float((s1 - s0) * double(profile.stepsPerMm)));
    return MotionProfile::Ramp(localMax, v0, v1, segSteps, limits);
}

void CurveMovementTask::startSegmentFrom(double s0) {
    const double nextS = profile.nextArcLength(s0);
    const CubicCurve::Vec2 pt = profile.pointAtArcLength(nextS);
    const MotionProfile::Ramp segRamp = makeSegmentRamp(s0, nextS);
    const float segSteps = std::max(0.0f, float((nextS - s0) * double(profile.stepsPerMm)));
    currentS = nextS;
    hasPrepared = false;
    movement->beginLinearTravel(pt.x, pt.y, segRamp, 0.0f, segSteps);
}

void CurveMovementTask::startRunning() {
    profile.build(bezier, movement->getStepsPerMm(), maxSpeed, entrySpeed, exitSpeed, limits);
    currentS = 0.0;
    preparedS = 0.0;
    hasPrepared = false;
    if (profile.totalLengthMm <= 1e-6f) {
        return;
    }
    startSegmentFrom(0.0);
}

void CurveMovementTask::restartFromStop() {
    movement->clearPreparedTravel();
    hasPrepared = false;
    profile.restartFrom(currentS);
}

void CurveMovementTask::stopSoon() {
    movement->clearPreparedTravel();
    hasPrepared = false;
    profile.stopSoonFrom(currentS);
}

bool IRAM_ATTR CurveMovementTask::isDone() {
    if (hasPrepared) {
        if (movement->consumePreparedCommit()) {
            currentS = preparedS;
            hasPrepared = false;
        } else if (!movement->hasPreparedTravel()) {
            // Prepared segment was cancelled (e.g. pause or stop requested).
            hasPrepared = false;
        }
    }

    if (movement->isMoving()) {
        if (!hasPrepared &&
            currentS < double(profile.totalLengthMm) - 1e-6 &&
            movement->canPrepareNextSegment()) {
            const double nextS = profile.nextArcLength(currentS);
            const CubicCurve::Vec2 pt = profile.pointAtArcLength(nextS);
            const MotionProfile::Ramp segRamp = makeSegmentRamp(currentS, nextS);
            const float segSteps = std::max(0.0f, float((nextS - currentS) * double(profile.stepsPerMm)));
            movement->prepareLinearTravel(pt.x, pt.y, segRamp, 0.0f, segSteps);
            preparedS = nextS;
            hasPrepared = true;
        }
        return false;
    }

    if (currentS >= double(profile.totalLengthMm) - 1e-6) {
        return true;
    }

    startSegmentFrom(currentS);
    return false;
}
