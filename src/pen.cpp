#include "pen.h"
#include "board.h"
#include "debuglog.h"
#include <stdexcept>

namespace {
    constexpr unsigned long SLOW_STEP_INTERVAL_MS = 10;
#if !MURAL_PEN_PUSHER
    constexpr const char* PREFS_NAMESPACE = "mural";
    constexpr const char* PEN_DISTANCE_KEY = "penDistance";
    constexpr unsigned long GEAR_SETTLE_MS = 200;
#endif

    // Guards the servo and pending move state between web handlers (async_tcp) and loop().
    portMUX_TYPE penLock = portMUX_INITIALIZER_UNLOCKED;

    bool shouldStop(int currentDegree, int targetDegree, bool positive) {
        return positive ? currentDegree > targetDegree : currentDegree < targetDegree;
    }

    int clampRawAngle(int rawValue) {
#if MURAL_PEN_PUSHER
        // The crank pin stops at the ends of its slot, so no angle goes past travel and draw.
        return constrain(rawValue, PUSHER_TRAVEL_ANGLE, PUSHER_DRAW_ANGLE);
#else
        return constrain(rawValue, 0, 180);
#endif
    }

    void doSlowMove(Pen* pen, int startDegree, int targetDegree, int speedDegPerSec) {
        if (startDegree == targetDegree) {
            return;
        }

        auto startTime = millis();
        bool positive = targetDegree > startDegree;
        auto currentDegree = startDegree;

        while (!(shouldStop(currentDegree, targetDegree, positive))) {
            pen->setRawValue(currentDegree);
            delay(SLOW_STEP_INTERVAL_MS);

            auto deltaTime = millis() - startTime;
            auto progressDegrees = int(double(deltaTime) / 1000 * speedDegPerSec);
            if (!positive) {
                progressDegrees = -progressDegrees;
            }
            currentDegree = startDegree + progressDegrees;
        }
        pen->setRawValue(targetDegree);
    }
}

void Pen::writeServoLocked(int rawValue) {
    const int clamped = clampRawAngle(rawValue);
    this->servo->write(clamped);
    currentPosition.store(clamped);
}

void Pen::cancelPendingLocked() {
    pending.active = false;
    pending.settling = false;
    movePending.store(false);
}

void Pen::startAsyncMoveLocked(int target, int speedDegPerSec, unsigned long settleMs) {
    const int clampedTarget = clampRawAngle(target);
    const int start = currentPosition.load();
    if (start == clampedTarget) {
        cancelPendingLocked();
        return;
    }
    pending.active = true;
    pending.settling = false;
    pending.startDegree = start;
    pending.targetDegree = clampedTarget;
    pending.speedDegPerSec = speedDegPerSec;
    pending.settleMs = settleMs;
    pending.startMs = millis();
    pending.lastStepMs = pending.startMs;
    pending.hasStepped = false;
    movePending.store(true);
}

void Pen::setRawValue(int rawValue) {
    portENTER_CRITICAL(&penLock);
    cancelPendingLocked();
    writeServoLocked(rawValue);
    portEXIT_CRITICAL(&penLock);
}

bool Pen::isMoving() {
    return movePending.load();
}

void Pen::releaseHold() {
}

void Pen::update() {
    if (!movePending.load()) return;

    const unsigned long now = millis();
    portENTER_CRITICAL(&penLock);
    if (!pending.active) {
        movePending.store(false);
        portEXIT_CRITICAL(&penLock);
        return;
    }

    if (pending.settling) {
        if (now - pending.settleStartMs >= pending.settleMs) {
            cancelPendingLocked();
        }
        portEXIT_CRITICAL(&penLock);
        return;
    }

    if (pending.hasStepped && (now - pending.lastStepMs) < SLOW_STEP_INTERVAL_MS) {
        portEXIT_CRITICAL(&penLock);
        return;
    }

    const bool positive = pending.targetDegree > pending.startDegree;
    const unsigned long deltaTime = now - pending.startMs;
    int progressDegrees = int(double(deltaTime) / 1000.0 * pending.speedDegPerSec);
    if (!positive) progressDegrees = -progressDegrees;
    int nextDegree = pending.startDegree + progressDegrees;

    if (shouldStop(nextDegree, pending.targetDegree, positive) || nextDegree == pending.targetDegree) {
        writeServoLocked(pending.targetDegree);
        pending.settling = true;
        pending.settleStartMs = now;
    } else {
        writeServoLocked(nextDegree);
        pending.lastStepMs = now;
        pending.hasStepped = true;
    }
    portEXIT_CRITICAL(&penLock);
}

#if MURAL_PEN_PUSHER

Pen::Pen()
{
    servo = new Servo();
    servo->attach(PEN_SERVO_PIN);
    servo->write(PUSHER_TRAVEL_ANGLE);
    currentPosition.store(PUSHER_TRAVEL_ANGLE);
}

void Pen::moveTo(int angle, int degPerSec) {
    doSlowMove(this, currentPosition.load(), angle, degPerSec);
}

void Pen::toInsert() {
    moveTo(PUSHER_INSERT_ANGLE, PUSHER_FAST_DEG_PER_SEC);
}

bool Pen::requestToInsert() {
    return requestMoveTo(Insert) >= 0;
}

int Pen::requestMoveTo(Position position) {
    int target = PUSHER_TRAVEL_ANGLE;
    int speed = PUSHER_FAST_DEG_PER_SEC;
    if (position == Insert) {
        target = PUSHER_INSERT_ANGLE;
    } else if (position == Down) {
        target = PUSHER_DRAW_ANGLE;
        // Land gently when lowering from web controls too.
        speed = PUSHER_LANDING_DEG_PER_SEC * 2;
    }
    portENTER_CRITICAL(&penLock);
    startAsyncMoveLocked(target, speed, PUSHER_SETTLE_MS);
    portEXIT_CRITICAL(&penLock);
    return target;
}

int Pen::getSavedPenDistance() {
    return -1;
}

void Pen::slowUp() {
    moveTo(PUSHER_TRAVEL_ANGLE, PUSHER_FAST_DEG_PER_SEC);
    delay(PUSHER_SETTLE_MS);
}

bool Pen::requestSlowUp() {
    return requestMoveTo(Up) >= 0;
}

// Fast in free air, slow where the pen lands on the wall.
void Pen::slowDown() {
    const int landingStart = PUSHER_INSERT_ANGLE - PUSHER_LANDING_DEGREES / 2;
    const int landingEnd = PUSHER_INSERT_ANGLE + PUSHER_LANDING_DEGREES / 2;
    if (currentPosition.load() < landingStart) {
        moveTo(landingStart, PUSHER_FAST_DEG_PER_SEC);
    }
    if (currentPosition.load() < landingEnd) {
        moveTo(landingEnd, PUSHER_LANDING_DEG_PER_SEC);
    }
    moveTo(PUSHER_DRAW_ANGLE, PUSHER_FAST_DEG_PER_SEC);
    delay(PUSHER_SETTLE_MS);
}

bool Pen::isDown() {
    return currentPosition.load() == PUSHER_DRAW_ANGLE;
}

bool Pen::isClear() {
    return !isDown();
}

#else

Pen::Pen()
{
    preferences.begin(PREFS_NAMESPACE, false);
    servo = new Servo();
    servo->attach(PEN_SERVO_PIN);
    servo->write(70);
    currentPosition.store(70);
}

void Pen::setPenDistance(int value) {
    dlog("Pen distance angle set to %d", value);
    this->penDistance.store(value);
    if (preferences.getInt(PEN_DISTANCE_KEY, -1) != value) {
        preferences.putInt(PEN_DISTANCE_KEY, value);
    }
}

int Pen::getSavedPenDistance() {
    return preferences.getInt(PEN_DISTANCE_KEY, -1);
}

void Pen::slowUp() {
    if (penDistance.load() == -1) {
        throw std::invalid_argument("not ready");
    }

    doSlowMove(this, currentPosition.load(), 90, slowSpeedDegPerSec);
    delay(GEAR_SETTLE_MS);
    currentPosition.store(90);
}

bool Pen::requestSlowUp() {
    if (penDistance.load() == -1) return false;
    portENTER_CRITICAL(&penLock);
    startAsyncMoveLocked(90, slowSpeedDegPerSec, GEAR_SETTLE_MS);
    portEXIT_CRITICAL(&penLock);
    return true;
}

void Pen::slowDown() {
    const int target = penDistance.load();
    if (target == -1) {
        throw std::invalid_argument("not ready");
    }

    doSlowMove(this, currentPosition.load(), target, slowSpeedDegPerSec);
    delay(GEAR_SETTLE_MS);
    currentPosition.store(target);
}

bool Pen::isDown() {
    const int target = penDistance.load();
    return target != -1 && currentPosition.load() == target;
}

bool Pen::isClear() {
    return !isDown();
}

#endif
