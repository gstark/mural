#include "pen.h"
#include "pins.h"

namespace {
    constexpr const char* PREFS_NAMESPACE = "mural";   // shared with Movement
    constexpr const char* PEN_DISTANCE_KEY = "penDistance";
#if defined(PEN_HORN_LIFT)
    constexpr const char* PEN_STOP_KEY = "penStopDeg";
    // Servo degrees above the stop. A run of variants/mks-dlc32-v2.1/enclosure.py writes them to check/report.txt
    // ("firmware (src/pen.cpp), servo degrees above the stop"). The numbers are for the pen holder with
    // the round lips on its roof and floor (pen_lift.py, LIP_X).
    // Pen down must stay above the cone seat of the pen guide: after the arm pushed the holder down
    // inside the cone ring, it could not lift it again (rig test, 2026-11-25).
    constexpr int STOP_TO_DOWN = 6;     // pen down: 1.8 mm above the cone seat (report: 6.3)
    // The user clamps the pen at load, 0.5 mm above pen down, with its tip on the wall. The arm is
    // under the roof lip there, so a push on the pen toward the wall puts the holder on the arm. With
    // the arm on the floor lip, that push moved the holder off the arm, and the pen came out 1.2 mm
    // too deep: pen down did not press the tip on the wall (rig test, 2026-11-25).
    constexpr int STOP_TO_LOAD = 18;    // report: 18.4
    constexpr int STOP_TO_UP = 72;      // pen up: 12.5 mm above the cone seat (report: 72.2)
    constexpr int STOP_TO_SLOT_END = 88;  // above this the arm leaves the lips (report: 90)
    constexpr int SERVO_MAX = 180;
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
    // setRawValue() runs in the web server task and idle() runs in loop().
    SemaphoreHandle_t servoLock = nullptr;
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
        delay(10);

        auto currentTime = millis();
        auto deltaTime = currentTime - startTime;
        auto progressDegrees = int(double(deltaTime) / 1000 * speedDegPerSec);

        if (!positive) {
            progressDegrees = progressDegrees * -1;
        }

        currentDegree = startDegree + progressDegrees;
    }
    pen->setRawValue(targetDegree);
    delay(200);
}


#if defined(PEN_HORN_LIFT)

Pen::Pen()
{
    servo = new Servo();
    servoLock = xSemaphoreCreateMutex();
    preferences.begin(PREFS_NAMESPACE, false);
    stopAngle = preferences.getInt(PEN_STOP_KEY, -1);
    // With a known stop, start at pen up. Without one, do not move: 70 degrees can be below the stop.
    if (stopAngle >= 0) {
        setRawValue(angleOf(Up));
    }
}

void Pen::setRawValue(int rawValue) {
    rawValue = constrain(rawValue, 0, SERVO_MAX);
    xSemaphoreTake(servoLock, portMAX_DELAY);
    if (!servo->attached()) {
        servo->attach(PEN_SERVO_PIN, SERVO_US_MIN, SERVO_US_MAX);
        servo->setTimerWidth(SERVO_TIMER_BITS);   // after attach(), which sets the default width
    }
    servo->write(rawValue);
    lastWriteMs = millis();
    pulsesOn = true;
    holdPulses = false;
    xSemaphoreGive(servoLock);
    currentPosition = rawValue;
}

// The servo stays attached. A detach and a new attach for each move gave wrong angles in about half
// of the moves on the test rig (ESP32Servo 3.2.1, 2026-11-25). release() only sets the duty to 0.
void Pen::idle() {
    if (!pulsesOn || holdPulses || xSemaphoreTake(servoLock, 0) != pdTRUE) {
        return;
    }
    if (millis() - lastWriteMs > RELEASE_AFTER_MS) {
        servo->release();
        pulsesOn = false;
    }
    xSemaphoreGive(servoLock);
}

int Pen::angleOf(Position position) {
    if (position == Fit) {
        return FIT_ANGLE;
    }
    int offset = position == Up ? STOP_TO_UP : position == Load ? STOP_TO_LOAD : STOP_TO_DOWN;
    return min(stopAngle + min(offset, STOP_TO_SLOT_END), SERVO_MAX);
}

int Pen::jog(int deltaDegrees) {
    setRawValue(currentPosition + deltaDegrees);
    return currentPosition;
}

void Pen::setStopHere() {
    stopAngle = currentPosition;
    preferences.putInt(PEN_STOP_KEY, stopAngle);
    Serial.println("Pen stop angle set to " + String(stopAngle));
    // Leave the stop at once, so the servo does not push into it.
    setRawValue(angleOf(Down));
}

int Pen::getStop() {
    return stopAngle;
}

int Pen::getAngle() {
    return currentPosition;
}

#else

Pen::Pen()
{
    servo = new Servo();
    servo->attach(PEN_SERVO_PIN);
    servo->write(70);
    currentPosition = 70;
    preferences.begin(PREFS_NAMESPACE, false);
}

void Pen::setRawValue(int rawValue) {
    this->servo->write(rawValue);
    currentPosition = rawValue;
}

#endif

void Pen::setPenDistance(int value) {
    Serial.println("Pen distance angle set to " + String(value));
    this->penDistance = value;
    if (preferences.getInt(PEN_DISTANCE_KEY, -1) != value) {
        preferences.putInt(PEN_DISTANCE_KEY, value);
    }
}

int Pen::getSavedPenDistance() {
#if defined(PEN_HORN_LIFT)
    if (stopAngle < 0) {
        return -1;    // the pen cannot be set before the stop is known
    }
#endif
    return preferences.getInt(PEN_DISTANCE_KEY, -1);
}

#if defined(PEN_HORN_LIFT)

bool Pen::moveTo(Position position) {
    if (stopAngle < 0 && position != Fit) {
        return false;
    }
    int target = angleOf(position);
    doSlowMove(this, currentPosition, target, slowSpeedDegPerSec);
    currentPosition = target;
    // At load the user pushes the holder on the arm. The servo must hold against that push.
    holdPulses = position == Load;
    return true;
}

void Pen::slowUp() {
    if (penDistance == -1 || !moveTo(Up)) {
        throw std::invalid_argument("not ready");
    }
}

void Pen::slowDown() {
    if (penDistance == -1 || !moveTo(Down)) {
        throw std::invalid_argument("not ready");
    }
}

bool Pen::isDown() {
    return stopAngle >= 0 && currentPosition == angleOf(Down);
}

#else

void Pen::slowUp() {
    if (penDistance == -1) {
        throw std::invalid_argument("not ready");
    }

    doSlowMove(this, currentPosition, 90, slowSpeedDegPerSec);
    currentPosition = 90;
}

void Pen::slowDown() {
    if (penDistance == -1) {
        throw std::invalid_argument("not ready");
    }

    doSlowMove(this, currentPosition, penDistance, slowSpeedDegPerSec);
    currentPosition = penDistance;
}

bool Pen::isDown() {
    return currentPosition == penDistance;
}

#endif