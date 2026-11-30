#include "movement.h"
#include "display.h"
#include "shiftregister.h"
#include "debuglog.h"
#include "motionprofile.h"
#include <algorithm>
#include <stdexcept>

namespace {
    constexpr const char* PREFS_NAMESPACE = "mural";
    constexpr const char* PULLEY_DIAMETER_KEY = "diameter";
    constexpr const char* TOP_DISTANCE_KEY = "topDistance";
}

Movement::Movement(Display *display)
    : kinematics(midPulleyToWall, defaultDiameter)
{
    this->display = display;

#ifdef HAS_TMC_UART
    tmcSerial = new HardwareSerial(1);
    tmcSerial->begin(115200, SERIAL_8N1, TMC_UART_RX_PIN, TMC_UART_TX_PIN);
    delay(100); // Allow TMC2209 drivers to power-on and UART to settle

    leftDriver = new TMC2209Stepper(tmcSerial, 0.11, LEFT_UART_ADDR);
    leftDriver->begin();
    leftDriver->toff(5);
    leftDriver->rms_current(707);
    leftDriver->microsteps(8);
    leftDriver->pwm_autoscale(true);
    Serial.printf("Left driver: conn=%d microsteps=%d rms: %d \n",
                  leftDriver->test_connection(), leftDriver->microsteps(), leftDriver->rms_current());

    rightDriver = new TMC2209Stepper(tmcSerial, 0.11, RIGHT_UART_ADDR);
    rightDriver->begin();
    rightDriver->toff(5);
    rightDriver->rms_current(707);
    rightDriver->microsteps(8);
    rightDriver->pwm_autoscale(true);
    Serial.printf("Right driver: conn=%d microsteps=%d rms: %d \n",
                  rightDriver->test_connection(), rightDriver->microsteps(), rightDriver->rms_current());
#endif

#ifdef STEPPERS_VIA_SHIFT_REGISTER
    // No-op if main already did it; keeps Movement usable on its own.
    ShiftRegister::begin();

    leftMotor = new ShiftRegisterStepper(LEFT_STEP_BIT, LEFT_DIR_BIT, LEFT_DIR_INVERTED);
    rightMotor = new ShiftRegisterStepper(RIGHT_STEP_BIT, RIGHT_DIR_BIT, RIGHT_DIR_INVERTED);

    // enable all motors
    ShiftRegister::setBit(MOTOR_ENABLE_BIT, LOW);
#else
    // enable all motors
    pinMode(MOTOR_ENABLE_PIN, OUTPUT);
    digitalWrite(MOTOR_ENABLE_PIN, LOW);

    leftMotor = new AccelStepper(AccelStepper::DRIVER, LEFT_STEP_PIN, LEFT_DIR_PIN);
    leftMotor->setPinsInverted(true);

    rightMotor = new AccelStepper(AccelStepper::DRIVER, RIGHT_STEP_PIN, RIGHT_DIR_PIN);
#endif

    leftMotor->setMaxSpeed(moveSpeedSteps);
    leftMotor->disableOutputs();

    rightMotor->setMaxSpeed(moveSpeedSteps);
    rightMotor->disableOutputs();

    preferences.begin(PREFS_NAMESPACE, false);
    kinematics.setPulleyDiameter(preferences.getDouble(PULLEY_DIAMETER_KEY, defaultDiameter));
    logPulleyGeometry();

    moving = false;
    homed = false;
    startedHoming = false;
};

void Movement::setTopDistance(const int distance) {
    dlog("Top distance set to %d mm", distance);
    kinematics.setTopDistance(distance);
    if (preferences.getInt(TOP_DISTANCE_KEY, -1) != distance) {
        preferences.putInt(TOP_DISTANCE_KEY, distance);
    }
};

void Movement::resumeTopDistance(int distance /* = d_pin in mm */) {
    setTopDistance(distance);
    homed = true;

    const Point homeCoordinates = getHomeCoordinates();
    X = homeCoordinates.x;
    Y = homeCoordinates.y;

    clearJog(leftJog);
    clearJog(rightJog);
    const Lengths lengths = getBeltLengths(homeCoordinates.x, homeCoordinates.y);
    leftMotor->setCurrentPosition(lengths.left);
    rightMotor->setCurrentPosition(lengths.right);

    moving = false;
}

void Movement::setOrigin()
{
    clearJog(leftJog);
    clearJog(rightJog);
    const int homedStepsOffset = int((homedStepOffsetMM / kinematics.getCircumference()) * stepsPerRotation);
    leftMotor->setCurrentPosition(homedStepsOffset);
    rightMotor->setCurrentPosition(homedStepsOffset);
    homed = true;
    dlog("Origin set: both belts at %d steps (%.1f mm)", homedStepsOffset, homedStepOffsetMM);
};

void Movement::clearJog(Jog &jog)
{
    portENTER_CRITICAL(&jogLock);
    jog.dir = 0;
    jog.speed = 0;
    jog.pending = false;
    portEXIT_CRITICAL(&jogLock);
}

bool Movement::isJogging(bool left, int dir, int speed)
{
    const int normalizedDir = dir > 0 ? 1 : dir < 0 ? -1 : 0;
    if (normalizedDir == 0) return false;
    Jog &jog = left ? leftJog : rightJog;
    portENTER_CRITICAL(&jogLock);
    const bool match = (jog.dir == normalizedDir && jog.speed == speed);
    portEXIT_CRITICAL(&jogLock);
    return match;
}

void Movement::jogMotor(Jog &jog, const char *label, const int dir, const int speed)
{
    const int normalizedDir = dir > 0 ? 1 : dir < 0 ? -1 : 0;
    bool logChange = false;

    portENTER_CRITICAL(&jogLock);
    if (normalizedDir == 0)
    {
        logChange = (jog.dir != 0);
        jog.dir = 0;
        jog.speed = 0;
        jog.pending = true;
    }
    else
    {
        if (jog.dir != normalizedDir || jog.speed != speed)
        {
            logChange = true;
            jog.dir = normalizedDir;
            jog.speed = speed;
            jog.pending = true;
        }
        jog.lastRefreshMs = millis();
    }
    portEXIT_CRITICAL(&jogLock);

    if (logChange)
    {
        if (normalizedDir == 0)
        {
            dlog("%s motor jog: stop", label);
        }
        else
        {
            dlog("%s motor jog: %s at %d steps/s", label,
                 normalizedDir > 0 ? "extend" : "retract", speed);
        }
    }
}

void Movement::updateJog(Jog &jog, AccelStepper *motor, const char *label)
{
    bool apply = false;
    bool timedOut = false;
    int dir = 0;
    int speed = 0;

    portENTER_CRITICAL(&jogLock);
    if (jog.pending)
    {
        apply = true;
        dir = jog.dir;
        speed = jog.speed;
        jog.pending = false;
    }
    else if (jog.dir != 0 && (long)(millis() - jog.lastRefreshMs) >= (long)JOG_TIMEOUT_MS)
    {
        timedOut = true;
        jog.dir = 0;
        jog.speed = 0;
    }
    portEXIT_CRITICAL(&jogLock);

    if (apply)
    {
        if (dir > 0)
        {
            motor->move(INFINITE_STEPS);
            motor->setSpeed(speed);
            moving = true;
        }
        else if (dir < 0)
        {
            motor->move(-INFINITE_STEPS);
            motor->setSpeed(speed);
            moving = true;
        }
        else
        {
            motor->setAcceleration(acceleration);
            motor->move(0);
            motor->setSpeed(0);
        }
    }
    else if (timedOut)
    {
        motor->setAcceleration(acceleration);
        motor->move(0);
        motor->setSpeed(0);
        dlog("%s motor jog timed out", label);
    }
}

void Movement::leftStepper(const int dir, const int speed)
{
    jogMotor(leftJog, "Left", dir, speed);
};

void Movement::rightStepper(const int dir, const int speed)
{
    jogMotor(rightJog, "Right", dir, speed);
};

void Movement::beltPulse(bool left, int dir)
{
    clearJog(left ? leftJog : rightJog);
    AccelStepper *motor = left ? leftMotor : rightMotor;
    const long steps = long((beltPulseMM / kinematics.getCircumference()) * stepsPerRotation);
    motor->move(dir < 0 ? -steps : steps);  // negative retracts, as in leftStepper(-1)
    motor->setSpeed(printSpeedSteps);
    moving = true;
    dlog("%s belt pulse %s %.0f mm (%ld steps) from %ld", left ? "Left" : "Right",
         dir < 0 ? "in" : "out", beltPulseMM, steps, motor->currentPosition());
}

void Movement::wiggleMotors()
{
    constexpr long steps = stepsPerRotation / 20;   // 18 degrees, about 1.6 mm of belt
    constexpr int speed = 400;                      // [steps/s]
    for (AccelStepper *motor : {leftMotor, rightMotor}) {
        const long start = motor->currentPosition();
        for (const long target : {start + steps, start}) {
            motor->moveTo(target);
            motor->setSpeed(speed);
            while (motor->distanceToGo() != 0) {
                motor->runSpeedToPosition();
            }
            delay(100);
        }
    }
    dlog("Boot wiggle done: each belt out %ld steps and back", steps);
}

void Movement::setLoadLimit(const MotionProfile::LoadLimit &limit) {
    loadLimit = limit;
}

void Movement::setVerbose(bool verbose) {
    this->verbose = verbose;
}

Movement::DebugSnapshot Movement::debugSnapshot() {
    DebugSnapshot s;
    s.leftPos = leftMotor->currentPosition();
    s.rightPos = rightMotor->currentPosition();
    s.leftTarget = leftMotor->targetPosition();
    s.rightTarget = rightMotor->targetPosition();
    s.leftSpeed = leftMotor->speed();
    s.rightSpeed = rightMotor->speed();
    s.moving = isMoving();
    s.homed = homed;
    s.x = X;
    s.y = Y;
    return s;
}

Movement::Point Movement::getHomeCoordinates() {
    if (kinematics.getTopDistance() == -1) {
        return Point(0, 0);
    }

    return Point(kinematics.getWidth() / 2, HOME_Y_OFFSET_MM);
}

int Movement::extendToHome()
{
    setOrigin();

    auto homeCoordinates = getHomeCoordinates();
    auto moveTime = beginLinearTravel(homeCoordinates.x, homeCoordinates.y, moveSpeedSteps);
    // After the move starts: ExtendToHomePhase::loopPhase takes "started and not moving" as done.
    startedHoming = true;
    return int(ceil(moveTime));
};

void Movement::runSteppers()
{
    updateJog(leftJog, leftMotor, "Left");
    updateJog(rightJog, rightMotor, "Right");

    if (moving)
    {
        const unsigned long now = micros();
        if (lastRunMicros != 0 && now - lastRunMicros > maxRunGapMicros) {
            maxRunGapMicros = now - lastRunMicros;
        }
        lastRunMicros = now;
        leftMotor->runSpeedToPosition();
        rightMotor->runSpeedToPosition();

        if (leftMotor->distanceToGo() == 0 && rightMotor->distanceToGo() == 0)
        {
            moving = false;
            if (verbose) {
                dlog("Move done: left=%ld right=%ld steps", leftMotor->currentPosition(), rightMotor->currentPosition());
            }
            //Serial.printf("Motion complete. Left steps: %ld, Right steps: %ld\n", leftMotor->currentPosition(), rightMotor->currentPosition());
        }
    }
    else
    {
        // The next segment of a line starts in the same loop() pass as the end of the last one,
        // so a pass with the motors stopped is a real stop (a pen move, a pause), not a gap.
        lastRunMicros = 0;
    }
};

Movement::Lengths Movement::getBeltLengths(const double x, const double y) {
    return kinematics.getBeltLengths(x, y);
}

float Movement::beginLinearTravel(double x, double y, int speed)
{
    // Check before X and Y change: after a throw, they must still be the position of the motors.
    if (kinematics.getTopDistance() == -1 || !homed) {
        Serial.println("Not ready");
        throw std::invalid_argument("not ready");
    }

    if (x < 0 || (x - 1) > kinematics.getWidth())
    {
        Serial.println("Invalid x");
        throw std::invalid_argument("Invalid x");
    }

    if (y < 0)
    {
        Serial.println("Invalid y");
        throw std::invalid_argument("Invalid y");
    }

    X = x;
    Y = y;
    auto lengths = getBeltLengths(x, y);
    auto leftLegSteps = lengths.left;
    auto rightLegSteps = lengths.right;

    auto deltaLeft = int(abs(abs(leftMotor->currentPosition()) - leftLegSteps));
    auto deltaRight = int(abs(abs(rightMotor->currentPosition()) - rightLegSteps));

    float leftSpeed, rightSpeed, moveTime;
    if (deltaLeft == 0 && deltaRight == 0)
    {
        // Nothing to move. The speeds would be 0 / 0.
        leftSpeed = rightSpeed = moveTime = 0;
    }
    else
    {
        if (deltaLeft >= deltaRight)
        {
            leftSpeed = speed;
            rightSpeed = leftSpeed * deltaRight / deltaLeft;
        }
        else
        {
            rightSpeed = speed;
            leftSpeed = rightSpeed * deltaLeft / deltaRight;
        }
        // A motor that pulls in a heavily loaded belt loses steps at speed. Slow both motors by the
        // same factor, so the line stays straight.
        double factor = 1.0;
        if (leftLegSteps < leftMotor->currentPosition()) {
            factor = std::min(factor, MotionProfile::loadSpeedLimit(lengths.leftLoad, loadLimit) / std::max(leftSpeed, 1.0f));
        }
        if (rightLegSteps < rightMotor->currentPosition()) {
            factor = std::min(factor, MotionProfile::loadSpeedLimit(lengths.rightLoad, loadLimit) / std::max(rightSpeed, 1.0f));
        }
        leftSpeed *= factor;
        rightSpeed *= factor;
        moveTime = deltaLeft >= deltaRight ? deltaLeft / leftSpeed : deltaRight / rightSpeed;
    }

    if (verbose) {
        dlog("Move to (%.1f, %.1f): left %ld->%ld @%.0f, right %ld->%ld @%.0f steps/s, %.1f s",
             x, y, leftMotor->currentPosition(), (long)leftLegSteps, leftSpeed,
             rightMotor->currentPosition(), (long)rightLegSteps, rightSpeed, moveTime);
    }
    clearJog(leftJog);
    clearJog(rightJog);
    leftMotor->moveTo(leftLegSteps);
    leftMotor->setSpeed(leftSpeed);
    
    rightMotor->moveTo(rightLegSteps);
    rightMotor->setSpeed(rightSpeed);

    moving = true;
    return moveTime;
};

double Movement::getWidth() {
    if (kinematics.getTopDistance() == -1) {
        throw std::invalid_argument("not ready");
    }
    return kinematics.getWidth();
}

Movement::Point Movement::getCoordinates() {
    if (X == -1 || Y == -1) {
        Serial.println("Not ready to get coordinates");
        throw std::invalid_argument("not ready");
    }

    if (moving) {
        Serial.println("Can't get coordinates while moving");
        throw std::invalid_argument("not ready");
    }
    return Movement::Point(X, Y);
}

void Movement::extendBelts(int distanceMm) {
    clearJog(leftJog);
    clearJog(rightJog);
    const int steps = int((distanceMm / kinematics.getCircumference()) * stepsPerRotation);

    leftMotor->move(steps);
    leftMotor->setSpeed(moveSpeedSteps);

    rightMotor->move(steps);
    rightMotor->setSpeed(moveSpeedSteps);

    moving = true;
}

void Movement::disableMotors() {
    leftMotor->disableOutputs();
    rightMotor->disableOutputs();
}

bool Movement::isMoving() {
    portENTER_CRITICAL(&jogLock);
    const bool jogging = leftJog.dir != 0 || rightJog.dir != 0 || leftJog.pending || rightJog.pending;
    portEXIT_CRITICAL(&jogLock);
    return moving || jogging;
}

bool Movement::hasStartedHoming() {
    return startedHoming;
}

void Movement::clearStartedHoming() {
    startedHoming = false;
}

int Movement::getTopDistance() {
    return kinematics.getTopDistance();
}

int Movement::getSavedTopDistance() {
    return preferences.getInt(TOP_DISTANCE_KEY, -1);
}

double Movement::getPulleyDiameter() {
    return kinematics.getPulleyDiameter();
}

double Movement::getStepsPerMm() {
    return stepsPerRotation / kinematics.getCircumference();
}

unsigned long Movement::takeMaxRunGapMicros() {
    const unsigned long gap = maxRunGapMicros;
    maxRunGapMicros = 0;
    return gap;
}

void Movement::setPulleyDiameter(const double diameter) {
    kinematics.setPulleyDiameter(diameter);
    logPulleyGeometry();
    preferences.putDouble(PULLEY_DIAMETER_KEY, diameter);
}

void Movement::logPulleyGeometry() {
    dlog("Pulley geometry: diameter=%.4f d_t=%.4f d_p=%.4f d_m=%.4f mm",
         kinematics.getPulleyDiameter(), kinematics.getDt(), kinematics.getDp(), kinematics.getDm());
}
