#include "movement.h"
#include "motionprofile.h"
#include "interpolatingmovementtask.h"
const char* InterpolatingMovementTask::NAME = "InterpolatingMovementTask";

Movement::Point getNextIncrement(Movement::Point currentPosition, Movement::Point target) {
    auto distanceBetween = Movement::distanceBetweenPoints(currentPosition, target);
    if (distanceBetween <= INCREMENT) {
        return target;
    }

    auto nextX = currentPosition.x + (INCREMENT / distanceBetween) * (target.x - currentPosition.x);
    auto nextY = currentPosition.y + (INCREMENT / distanceBetween) * (target.y - currentPosition.y);

    return Movement::Point(nextX, nextY);
}

bool arePointsEqual(Movement::Point point1, Movement::Point point2) {
    return point1.x == point2.x && point1.y == point2.y;
}

InterpolatingMovementTask::InterpolatingMovementTask(Movement *movement, Movement::Point target, double maxSpeed,
                                                     double entrySpeed, double exitSpeed,
                                                     const MotionProfile::RampLimits &limits) {
    this->target = target;
    this->movement = movement;
    this->maxSpeed = maxSpeed;
    this->entrySpeed = entrySpeed;
    this->exitSpeed = exitSpeed;
    this->limits = limits;
}

void InterpolatingMovementTask::beginSegment() {
    const auto current = movement->getCoordinates();
    const auto next = getNextIncrement(current, target);
    const double stepsPerMm = movement->getStepsPerMm();
    const double lineSteps = Movement::distanceBetweenPoints(lineStart, target) * stepsPerMm;
    const double segmentStart = Movement::distanceBetweenPoints(lineStart, current) * stepsPerMm;
    const double segmentEnd = Movement::distanceBetweenPoints(lineStart, next) * stepsPerMm;
    const MotionProfile::Ramp ramp(maxSpeed, entrySpeed, exitSpeed, lineSteps, limits);
    movement->beginLinearTravel(next.x, next.y, ramp, segmentStart, segmentEnd);
}

void InterpolatingMovementTask::startRunning() {
    lineStart = movement->getCoordinates();
    beginSegment();
}

void InterpolatingMovementTask::restartFromStop() {
    movement->clearPreparedTravel();
    lineStart = movement->getCoordinates();
    entrySpeed = limits.startSpeed;
}

void InterpolatingMovementTask::stopSoon() {
    movement->clearPreparedTravel();
    const auto current = movement->getCoordinates();
    const double stepsPerMm = movement->getStepsPerMm();
    const double lineSteps = Movement::distanceBetweenPoints(lineStart, target) * stepsPerMm;
    const double position = Movement::distanceBetweenPoints(lineStart, current) * stepsPerMm;
    const double remaining = lineSteps - position;
    const double speed = MotionProfile::Ramp(maxSpeed, entrySpeed, exitSpeed, lineSteps, limits).speedAt(position);
    const double stopSteps = MotionProfile::stoppingSteps(speed, limits);
    if (remaining <= 0 || stopSteps >= remaining) {
        return;   // the line ends within the stopping distance anyway
    }
    const double f = stopSteps / remaining;
    target = Movement::Point(current.x + f * (target.x - current.x), current.y + f * (target.y - current.y));
    exitSpeed = limits.startSpeed;
}

bool IRAM_ATTR InterpolatingMovementTask::isDone() {
    movement->consumePreparedCommit();
    if (movement->isMoving()) {
        if (movement->canPrepareNextSegment()) {
            const auto currentTarget = movement->getTargetCoordinates();
            if (!arePointsEqual(currentTarget, target)) {
                const auto next = getNextIncrement(currentTarget, target);
                const double stepsPerMm = movement->getStepsPerMm();
                const double lineSteps = Movement::distanceBetweenPoints(lineStart, target) * stepsPerMm;
                const double segmentStart = Movement::distanceBetweenPoints(lineStart, currentTarget) * stepsPerMm;
                const double segmentEnd = Movement::distanceBetweenPoints(lineStart, next) * stepsPerMm;
                const MotionProfile::Ramp ramp(maxSpeed, entrySpeed, exitSpeed, lineSteps, limits);
                movement->prepareLinearTravel(next.x, next.y, ramp, segmentStart, segmentEnd);
            }
        }
        return false;
    }

    auto currentPosition = movement->getCoordinates();
    if (arePointsEqual(currentPosition, target)) {
        return true;
    }

    beginSegment();
    return false;
}
