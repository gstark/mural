#include "pen.h"
#include "board.h"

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
}


#if MURAL_PEN_PUSHER

Pen::Pen()
{
    servo = new Servo();
    servo->attach(PEN_SERVO_PIN);
    servo->write(PUSHER_TRAVEL_ANGLE);
}

// The crank pin stops at the ends of its slot, so no angle goes past the travel and draw angles.
void Pen::setRawValue(int rawValue) {
    currentPosition = constrain(rawValue, PUSHER_TRAVEL_ANGLE, PUSHER_DRAW_ANGLE);
    this->servo->write(currentPosition);
}

void Pen::moveTo(int angle, int degPerSec) {
    doSlowMove(this, currentPosition, angle, degPerSec);
}

void Pen::toInsert() {
    moveTo(PUSHER_INSERT_ANGLE, PUSHER_FAST_DEG_PER_SEC);
}

void Pen::slowUp() {
    moveTo(PUSHER_TRAVEL_ANGLE, PUSHER_FAST_DEG_PER_SEC);
    delay(PUSHER_SETTLE_MS);
}

// Fast in free air, slow where the pen lands on the wall.
void Pen::slowDown() {
    const int landingStart = PUSHER_INSERT_ANGLE - PUSHER_LANDING_DEGREES / 2;
    const int landingEnd = PUSHER_INSERT_ANGLE + PUSHER_LANDING_DEGREES / 2;
    if (currentPosition < landingStart) {
        moveTo(landingStart, PUSHER_FAST_DEG_PER_SEC);
    }
    if (currentPosition < landingEnd) {
        moveTo(landingEnd, PUSHER_LANDING_DEG_PER_SEC);
    }
    moveTo(PUSHER_DRAW_ANGLE, PUSHER_FAST_DEG_PER_SEC);
    delay(PUSHER_SETTLE_MS);
}

bool Pen::isDown() {
    return currentPosition == PUSHER_DRAW_ANGLE;
}

#else

Pen::Pen()
{
    servo = new Servo();
    servo->attach(PEN_SERVO_PIN);
    servo->write(70);
    currentPosition = 70;
}

void Pen::setRawValue(int rawValue) {
    this->servo->write(rawValue);
    currentPosition = rawValue;
}

void Pen::setPenDistance(int value) {
    Serial.println("Pen distance angle set to " + String(value));
    this->penDistance = value;
}

void Pen::slowUp() {
    if (penDistance == -1) {
        throw std::invalid_argument("not ready");
    }

    doSlowMove(this, currentPosition, 90, slowSpeedDegPerSec);
    delay(200);
    currentPosition = 90;
}

void Pen::slowDown() {
    if (penDistance == -1) {
        throw std::invalid_argument("not ready");
    }

    doSlowMove(this, currentPosition, penDistance, slowSpeedDegPerSec);
    delay(200);
    currentPosition = penDistance;
}

bool Pen::isDown() {
    return currentPosition == penDistance;
}

#endif
