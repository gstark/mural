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

bool RampLimits::isValid() const {
    return startSpeed > 0.0 && startSpeed <= MAX_START_SPEED &&
           acceleration > 0.0 && acceleration <= MAX_ACCELERATION;
}

double junctionSpeed(double maxSpeed, double ux, double uy, double vx, double vy, double startSpeed) {
    const double lu = std::hypot(ux, uy);
    const double lv = std::hypot(vx, vy);
    if (lu == 0.0 || lv == 0.0 || maxSpeed <= startSpeed) {
        return std::min(maxSpeed, startSpeed);
    }
    const double cosAngle = clampTo((ux * vx + uy * vy) / (lu * lv), -1.0, 1.0);
    const double sinHalf = std::sqrt((1.0 - cosAngle) / 2.0);
    if (sinHalf * 2.0 * maxSpeed <= startSpeed) {
        return maxSpeed;
    }
    return clampTo(startSpeed / (2.0 * sinHalf), startSpeed, maxSpeed);
}

bool LoadLimit::isValid() const {
    return freeLoad > 0.0 && freeLoad < fullLoad && loadedSpeed > 0.0 && loadedSpeed <= freeSpeed;
}

double loadSpeedLimit(double load, const LoadLimit &limit) {
    if (!(load > limit.freeLoad)) {
        return 1e9;
    }
    if (load >= limit.fullLoad) {
        return limit.loadedSpeed;
    }
    const double f = (load - limit.freeLoad) / (limit.fullLoad - limit.freeLoad);
    return limit.freeSpeed + f * (limit.loadedSpeed - limit.freeSpeed);
}

float Ramp::speedAt(float position) const {
    const float twoA = 2.0f * acceleration;
    const float fromStart = std::max(position, 0.0f);
    const float toEnd = std::max(lineSteps - position, 0.0f);
    const float up = std::sqrt(entrySpeed * entrySpeed + twoA * fromStart);
    const float down = std::sqrt(exitSpeed * exitSpeed + twoA * toEnd);
    const float lowest = std::min(startSpeed, maxSpeed);
    return std::max(lowest, std::min(maxSpeed, std::min(up, down)));
}

}  // namespace MotionProfile
