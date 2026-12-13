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

bool LoadRamp::isValid() const {
    RampLimits light;
    light.startSpeed = startSpeed;
    light.acceleration = acceleration;
    RampLimits heavy;
    heavy.startSpeed = heavyStartSpeed;
    heavy.acceleration = heavyAcceleration;
    return lightLoad > 0.0 && lightLoad < heavyLoad && heavySpeed > 0.0 && longLine > 0.0 &&
           light.isValid() && heavy.isValid();
}

LineLimits LoadRamp::limitsAt(double load, double speed, const RampLimits &base, double net) const {
    // 1 at lightLoad and below, 0 at heavyLoad and above. A load that is not a number counts as heavy.
    double light = (heavyLoad - load) / (heavyLoad - lightLoad);
    if (!(light > 0.0)) light = 0.0;
    if (light > 1.0) light = 1.0;
    // A net fraction that is not a number counts as a straight path.
    if (!(net <= 1.0)) net = 1.0;
    if (net < 1e-3) net = 1e-3;
    const double netTop = std::min(speed, heavySpeed);
    LineLimits out;
    out.maxSpeed = std::min(netTop + light * (speed - netTop), netTop / net);
    const double capStart = heavyStartSpeed + light * (startSpeed - heavyStartSpeed);
    const double capAcceleration = heavyAcceleration + light * (acceleration - heavyAcceleration);
    out.ramp.startSpeed = std::max(base.startSpeed, std::min(capStart, base.startSpeed / net));
    out.ramp.acceleration = std::max(base.acceleration, std::min(capAcceleration, base.acceleration / net));
    return out;
}

LineLimits LoadRamp::curveLimitsAt(double load, double speed, const RampLimits &base) const {
    // 1 at lightLoad and below, 0 at heavyLoad and above. A load that is not a number counts as heavy.
    double light = (heavyLoad - load) / (heavyLoad - lightLoad);
    if (!(light > 0.0)) light = 0.0;
    if (light > 1.0) light = 1.0;
    const double heavyTop = std::min(speed, heavySpeed);
    LineLimits out;
    out.maxSpeed = heavyTop + light * (speed - heavyTop);
    out.ramp = base;
    return out;
}

double netFraction(double px, double py, double dx, double dy, double nx, double ny, double longLine) {
    const double length = std::hypot(dx, dy);
    if (!(length > 0.0)) {
        return 1.0;
    }
    const double netX = 0.5 * px + dx + 0.5 * nx;
    const double netY = 0.5 * py + dy + 0.5 * ny;
    const double netLength = std::hypot(netX, netY);
    const double along = netLength > 0.0 ? std::fabs(dx * netX + dy * netY) / (length * netLength) : 0.0;
    return clampTo(std::max(along, length / longLine), 0.0, 1.0);
}

double stoppingSteps(double speed, const RampLimits &limits) {
    if (speed <= limits.startSpeed) return 0.0;
    return (speed * speed - limits.startSpeed * limits.startSpeed) / (2.0 * limits.acceleration);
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
