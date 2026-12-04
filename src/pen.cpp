#include "pen.h"
#include "pins.h"
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>

namespace {
    constexpr const char* PREFS_NAMESPACE = "mural";   // shared with Movement
    constexpr const char* PEN_DISTANCE_KEY = "penDistance";
    constexpr int SERVO_MAX = 180;
    constexpr unsigned long SLOW_STEP_MS = 10;
    constexpr unsigned long SLOW_SETTLE_MS = 200;
    // Web handlers run on async_tcp and update() / idle() run in loop().
    SemaphoreHandle_t servoLock = nullptr;
#if defined(PEN_HORN_LIFT)
    constexpr const char* PEN_STOP_KEY = "penStopDeg";
    // Servo degrees above the stop. A run of variants/mks-dlc32-v2.1/enclosure.py writes them to check/report.txt
    // ("firmware (src/pen.cpp), servo degrees above the stop"). The numbers are for the pen holder with
    // the round lips on its roof and floor (pen_lift.py, LIP_X).
    // Pen down must stay above the cone seat of the pen guide: after the arm pushed the holder down
    // inside the cone ring, it could not lift it again (rig test, 2026-11-25).
    constexpr int STOP_TO_DOWN = 6;     // pen down: 1.8 mm above the cone seat (report: 6.3)
    // The user clamps the pen at load, 3 mm above pen down, with its tip on the wall. So pen down
    // presses the tip 3 mm into the wall. With 0.5 mm the pen did not touch the wall in the lower left
    // of a drawing, where the bot hangs up to 1 mm off the wall (pen_lift.py, PEN_PRESS). The arm is
    // under the roof lip there, so a push on the pen toward the wall puts the holder on the arm. With
    // the arm on the floor lip, that push moved the holder off the arm, and the pen came out 1.2 mm
    // too deep: pen down did not press the tip on the wall (rig test, 2026-11-25).
    constexpr int STOP_TO_LOAD = 34;    // report: 34.0
    constexpr int STOP_TO_UP = 72;      // pen up: 12.5 mm above the cone seat (report: 72.2)
    constexpr int STOP_TO_SLOT_END = 88;  // above this the arm leaves the lips (report: 90)
    // The user pushes the horn on at this angle, with the arm in the slot and the holder on its stop.
    // The stop is then near this angle, within one spline step (17 degrees) and the play of the slot,
    // so the travel from the stop to the end of the lips (88 degrees) is around the servo centre (90).
    constexpr int FIT_ANGLE = 45;
    // Pulse widths for 0 and 180 degrees. With the range of ESP32Servo (544 to 2400 us) the MG90S of
    // the test rig turned 1.29 degrees for each degree (camera measurement, 2026-11-25): 8.0 us for
    // each degree of the arm. This range is 8.0 us for each degree around the 1500 us centre, so
    // one degree here is one degree of the arm.
    constexpr int SERVO_US_MIN = 780;
    constexpr int SERVO_US_MAX = 2220;
    // 0.3 us for each timer step. The default, 10 bits, gives 19.5 us: 2.4 degrees of the arm.
    constexpr int SERVO_TIMER_BITS = 16;
    constexpr unsigned long RELEASE_AFTER_MS = 600;   // no servo pulses this long after the last write
#endif
}

bool shouldStop(int currentDegree, int targetDegree, bool positive) {
    if (positive) {
        return currentDegree > targetDegree;
    } else {
        return currentDegree < targetDegree;
    }
}

void doSlowMove(Pen* pen, int startDegree, int targetDegree, int speedDegPerSec) {
    if (startDegree == targetDegree) {
        return;
    }

    auto startTime = millis();

    bool positive;
    if (targetDegree > startDegree) {
        positive = true;
    } else {
        positive = false;
    }

    auto currentDegree = startDegree;

    while (!(shouldStop(currentDegree, targetDegree, positive))) {
        pen->setRawValue(currentDegree);
        delay(SLOW_STEP_MS);

        auto currentTime = millis();
        auto deltaTime = currentTime - startTime;
        auto progressDegrees = int(double(deltaTime) / 1000 * speedDegPerSec);

        if (!positive) {
            progressDegrees = progressDegrees * -1;
        }

        currentDegree = startDegree + progressDegrees;
    }
    pen->setRawValue(targetDegree);
    delay(SLOW_SETTLE_MS);
}

void Pen::cancelPendingLocked() {
    pending.active = false;
    pending.settling = false;
    movePending.store(false, std::memory_order_release);
}

void Pen::startAsyncMoveLocked(int target, bool holdAfter) {
    pending.active = true;
    pending.settling = false;
    pending.startDegree = currentPosition.load(std::memory_order_relaxed);
    pending.targetDegree = constrain(target, 0, SERVO_MAX);
    pending.startMs = millis();
    pending.lastStepMs = pending.startMs;
    pending.settleStartMs = pending.startMs;
    pending.hasStepped = false;
#if defined(PEN_HORN_LIFT)
    pending.holdAfter = holdAfter;
#else
    (void)holdAfter;
#endif
    movePending.store(true, std::memory_order_release);
}

void Pen::setRawValue(int rawValue) {
    xSemaphoreTake(servoLock, portMAX_DELAY);
    cancelPendingLocked();
    writeServoLocked(rawValue);
    xSemaphoreGive(servoLock);
}

bool IRAM_ATTR Pen::isMoving() {
    return movePending.load(std::memory_order_acquire);
}

void IRAM_ATTR Pen::update() {
    if (movePending.load(std::memory_order_acquire)) {
        if (xSemaphoreTake(servoLock, 0) != pdTRUE) {
            return;
        }
        if (pending.active) {
            unsigned long now = millis();
            if (pending.settling) {
                if (now - pending.settleStartMs >= SLOW_SETTLE_MS) {
                    cancelPendingLocked();
                }
            } else if (!pending.hasStepped || now - pending.lastStepMs >= SLOW_STEP_MS) {
                if (pending.startDegree == pending.targetDegree) {
#if defined(PEN_HORN_LIFT)
                    if (pending.holdAfter || !servo->attached()) {
                        writeServoLocked(pending.targetDegree);
                    }
                    holdPulses.store(pending.holdAfter, std::memory_order_release);
#endif
                    cancelPendingLocked();
                } else {
                    if (!pending.hasStepped) {
                        pending.startMs = now;
                    }
                    bool positive = pending.targetDegree > pending.startDegree;
                    unsigned long deltaTime = now - pending.startMs;
                    int progressDegrees = int(double(deltaTime) / 1000.0 * slowSpeedDegPerSec);
                    if (!positive) {
                        progressDegrees = -progressDegrees;
                    }
                    int nextDegree = pending.startDegree + progressDegrees;
                    bool reached = positive ? (nextDegree >= pending.targetDegree)
                                            : (nextDegree <= pending.targetDegree);
                    if (reached) {
                        writeServoLocked(pending.targetDegree);
#if defined(PEN_HORN_LIFT)
                        holdPulses.store(pending.holdAfter, std::memory_order_release);
#endif
                        pending.settling = true;
                        pending.settleStartMs = now;
                    } else {
                        writeServoLocked(nextDegree);
                        pending.lastStepMs = now;
                        pending.hasStepped = true;
                    }
                }
            }
        }
        xSemaphoreGive(servoLock);
        return;
    }

#if defined(PEN_HORN_LIFT)
    idle();
#endif
}

bool Pen::requestSlowUp() {
    xSemaphoreTake(servoLock, portMAX_DELAY);
    if (penDistance.load(std::memory_order_relaxed) == -1) {
        xSemaphoreGive(servoLock);
        return false;
    }
#if defined(PEN_HORN_LIFT)
    int stop = stopAngle.load(std::memory_order_relaxed);
    if (stop < 0) {
        xSemaphoreGive(servoLock);
        return false;
    }
    int target = angleOf(stop, Up);
#else
    int target = 90;
#endif
    startAsyncMoveLocked(target, false);
    xSemaphoreGive(servoLock);
    return true;
}

#if defined(PEN_HORN_LIFT)

Pen::Pen()
{
    servo = new Servo();
    if (!servoLock) {
        servoLock = xSemaphoreCreateMutex();
    }
    preferences.begin(PREFS_NAMESPACE, false);
    int savedStop = preferences.getInt(PEN_STOP_KEY, -1);
    stopAngle.store(savedStop, std::memory_order_release);
    // With a known stop, start at pen up. Without one, do not move: 70 degrees can be below the stop.
    if (savedStop >= 0) {
        setRawValue(angleOf(savedStop, Up));
    }
}

void Pen::writeServoLocked(int rawValue) {
    rawValue = constrain(rawValue, 0, SERVO_MAX);
    if (!servo->attached()) {
        servo->attach(PEN_SERVO_PIN, SERVO_US_MIN, SERVO_US_MAX);
        servo->setTimerWidth(SERVO_TIMER_BITS);   // after attach(), which sets the default width
    }
    servo->write(rawValue);
    lastWriteMs = millis();
    pulsesOn.store(true, std::memory_order_release);
    holdPulses.store(false, std::memory_order_release);
    currentPosition.store(rawValue, std::memory_order_release);
}

// The servo stays attached. A detach and a new attach for each move gave wrong angles in about half
// of the moves on the test rig (ESP32Servo 3.2.1, 2026-11-25). release() only sets the duty to 0.
void IRAM_ATTR Pen::idle() {
    if (!pulsesOn.load(std::memory_order_acquire) ||
        holdPulses.load(std::memory_order_acquire) ||
        xSemaphoreTake(servoLock, 0) != pdTRUE) {
        return;
    }
    if (pulsesOn.load(std::memory_order_relaxed) &&
        !holdPulses.load(std::memory_order_relaxed) &&
        millis() - lastWriteMs > RELEASE_AFTER_MS) {
        servo->release();
        pulsesOn.store(false, std::memory_order_release);
    }
    xSemaphoreGive(servoLock);
}

int Pen::angleOf(int stop, Position position) {
    if (position == Fit) {
        return FIT_ANGLE;
    }
    int offset = position == Up ? STOP_TO_UP : position == Load ? STOP_TO_LOAD : STOP_TO_DOWN;
    return min(stop + min(offset, STOP_TO_SLOT_END), SERVO_MAX);
}

int Pen::jog(int deltaDegrees) {
    xSemaphoreTake(servoLock, portMAX_DELAY);
    cancelPendingLocked();
    writeServoLocked(currentPosition.load(std::memory_order_relaxed) + deltaDegrees);
    int pos = currentPosition.load(std::memory_order_relaxed);
    xSemaphoreGive(servoLock);
    return pos;
}

void Pen::setStopHere() {
    xSemaphoreTake(servoLock, portMAX_DELAY);
    cancelPendingLocked();
    int stop = currentPosition.load(std::memory_order_relaxed);
    stopAngle.store(stop, std::memory_order_release);
    // Leave the stop at once, so the servo does not push into it.
    writeServoLocked(angleOf(stop, Down));
    xSemaphoreGive(servoLock);
    preferences.putInt(PEN_STOP_KEY, stop);
    Serial.println("Pen stop angle set to " + String(stop));
}

int Pen::getStop() {
    return stopAngle.load(std::memory_order_acquire);
}

int Pen::getAngle() {
    return currentPosition.load(std::memory_order_acquire);
}

#else

Pen::Pen()
{
    servo = new Servo();
    if (!servoLock) {
        servoLock = xSemaphoreCreateMutex();
    }
    servo->attach(PEN_SERVO_PIN);
    servo->write(70);
    currentPosition.store(70, std::memory_order_release);
    preferences.begin(PREFS_NAMESPACE, false);
}

void Pen::writeServoLocked(int rawValue) {
    rawValue = constrain(rawValue, 0, SERVO_MAX);
    servo->write(rawValue);
    currentPosition.store(rawValue, std::memory_order_release);
}

#endif

void Pen::setPenDistance(int value) {
    Serial.println("Pen distance angle set to " + String(value));
    penDistance.store(value, std::memory_order_release);
    if (preferences.getInt(PEN_DISTANCE_KEY, -1) != value) {
        preferences.putInt(PEN_DISTANCE_KEY, value);
    }
}

int Pen::getSavedPenDistance() {
#if defined(PEN_HORN_LIFT)
    if (stopAngle.load(std::memory_order_acquire) < 0) {
        return -1;    // the pen cannot be set before the stop is known
    }
#endif
    return preferences.getInt(PEN_DISTANCE_KEY, -1);
}

#if defined(PEN_HORN_LIFT)

bool Pen::moveTo(Position position, bool hold) {
    int stop = stopAngle.load(std::memory_order_acquire);
    if (stop < 0 && position != Fit) {
        return false;
    }
    xSemaphoreTake(servoLock, portMAX_DELAY);
    cancelPendingLocked();
    int start = currentPosition.load(std::memory_order_relaxed);
    int target = angleOf(stop, position);
    xSemaphoreGive(servoLock);

    doSlowMove(this, start, target, slowSpeedDegPerSec);

    xSemaphoreTake(servoLock, portMAX_DELAY);
    // At load the user pushes the holder on the arm. The servo must hold against that push.
    holdPulses.store(position == Load || hold, std::memory_order_release);
    xSemaphoreGive(servoLock);
    return true;
}

int Pen::requestMoveTo(Position position) {
    xSemaphoreTake(servoLock, portMAX_DELAY);
    int stop = stopAngle.load(std::memory_order_relaxed);
    if (stop < 0 && position != Fit) {
        xSemaphoreGive(servoLock);
        return -1;
    }
    int target = angleOf(stop, position);
    startAsyncMoveLocked(target, position == Load);
    xSemaphoreGive(servoLock);
    return target;
}

// The drawing runner's moves hold the servo: with no pulses, the bumps of a textured wall pushed
// the pen back through the gears, and the pen lost contact. releaseHold() ends it after the drawing.
void Pen::slowUp() {
    if (penDistance.load(std::memory_order_acquire) == -1 || !moveTo(Up, true)) {
        throw std::invalid_argument("not ready");
    }
}

void Pen::slowDown() {
    if (penDistance.load(std::memory_order_acquire) == -1 || !moveTo(Down, true)) {
        throw std::invalid_argument("not ready");
    }
}

void Pen::releaseHold() {
    holdPulses.store(false, std::memory_order_release);
}

bool Pen::isDown() {
    int stop = stopAngle.load(std::memory_order_acquire);
    return stop >= 0 && currentPosition.load(std::memory_order_acquire) == angleOf(stop, Down);
}

// Only pen up: at the clamp (load) position the tip touches the wall too.
bool Pen::isClear() {
    int stop = stopAngle.load(std::memory_order_acquire);
    return !isMoving() && stop >= 0 && currentPosition.load(std::memory_order_acquire) == angleOf(stop, Up);
}

#else

void Pen::slowUp() {
    if (penDistance.load(std::memory_order_acquire) == -1) {
        throw std::invalid_argument("not ready");
    }
    xSemaphoreTake(servoLock, portMAX_DELAY);
    cancelPendingLocked();
    int start = currentPosition.load(std::memory_order_relaxed);
    xSemaphoreGive(servoLock);

    doSlowMove(this, start, 90, slowSpeedDegPerSec);
}

void Pen::slowDown() {
    int target = penDistance.load(std::memory_order_acquire);
    if (target == -1) {
        throw std::invalid_argument("not ready");
    }
    xSemaphoreTake(servoLock, portMAX_DELAY);
    cancelPendingLocked();
    int start = currentPosition.load(std::memory_order_relaxed);
    xSemaphoreGive(servoLock);

    doSlowMove(this, start, target, slowSpeedDegPerSec);
}

bool Pen::isDown() {
    int dist = penDistance.load(std::memory_order_acquire);
    return dist != -1 && currentPosition.load(std::memory_order_acquire) == dist;
}

// The slider sets any angle, so only pen down is known to touch the wall.
bool Pen::isClear() {
    return !isMoving() && !isDown();
}

void Pen::releaseHold() {}   // the gear and rack servo always gets pulses

#endif