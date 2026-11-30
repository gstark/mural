#include "motionprofile.h"
#include <algorithm>
#include <cmath>

namespace MotionProfile {

namespace {
// std::clamp is C++17; the ESP32 build uses an older standard.
double clampTo(double v, double lo, double hi) {
    return std::max(lo, std::min(v, hi));
}
}  // namespace

double junctionSpeed(double maxSpeed, double ux, double uy, double vx, double vy) {
    const double lu = std::hypot(ux, uy);
    const double lv = std::hypot(vx, vy);
    if (lu == 0.0 || lv == 0.0 || maxSpeed <= START_SPEED) {
        return std::min(maxSpeed, START_SPEED);
    }
    const double cosAngle = clampTo((ux * vx + uy * vy) / (lu * lv), -1.0, 1.0);
    const double sinHalf = std::sqrt((1.0 - cosAngle) / 2.0);
    if (sinHalf * 2.0 * maxSpeed <= START_SPEED) {
        return maxSpeed;
    }
    return clampTo(START_SPEED / (2.0 * sinHalf), START_SPEED, maxSpeed);
}

double loadSpeedLimit(double load) {
    if (!(load > FREE_LOAD)) {
        return 1e9;
    }
    if (load >= FULL_LOAD) {
        return LOADED_SPEED;
    }
    const double f = (load - FREE_LOAD) / (FULL_LOAD - FREE_LOAD);
    return FREE_SPEED + f * (LOADED_SPEED - FREE_SPEED);
}

double segmentSpeed(double maxSpeed, double entrySpeed, double exitSpeed,
                    double lineSteps, double segmentStart, double segmentEnd) {
    const double lowest = std::min(START_SPEED, maxSpeed);
    const double fromStart = std::max(segmentStart, 0.0);
    const double toEnd = std::max(lineSteps - segmentEnd, 0.0);
    const double up = std::sqrt(entrySpeed * entrySpeed + 2.0 * ACCELERATION * fromStart);
    const double down = std::sqrt(exitSpeed * exitSpeed + 2.0 * ACCELERATION * toEnd);
    return clampTo(std::min(maxSpeed, std::min(up, down)), lowest, maxSpeed);
}

}  // namespace MotionProfile
