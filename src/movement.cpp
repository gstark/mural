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

    // Starts a constant-speed move to target. The speed's sign matches the direction of
    // travel so AccelStepper's FUNCTION interface (MKS DLC32) and stop() both work.
    void moveAtSpeed(AccelStepper *motor, long target, float speed) {
        motor->moveTo(target);
        motor->setSpeed(target >= motor->currentPosition() ? fabs(speed) : -fabs(speed));
    }
}

Movement::Movement(Display *display)
    : kinematics(midPulleyToWall, defaultDiameter, axesToCenterOfMass)
{
    this->display = display;

#if MURAL_HAS_TMC_UART
    tmcSerial = new HardwareSerial(1);
    tmcSerial->begin(115200, SERIAL_8N1, TMC_UART_RX_PIN, TMC_UART_TX_PIN);
    delay(100); // Allow TMC2209 drivers to power-on and UART to settle

    leftDriver = new TMC2209Stepper(tmcSerial, TMC_R_SENSE, LEFT_UART_ADDR);
    leftDriver->begin();
    leftDriver->toff(5);
    leftDriver->rms_current(TMC_RMS_CURRENT_MA);
    leftDriver->microsteps(MICROSTEPS);
    leftDriver->pwm_autoscale(true);
    Serial.printf("Left driver: conn=%d microsteps=%d rms: %d \n",
                  leftDriver->test_connection(), leftDriver->microsteps(), leftDriver->rms_current());

    rightDriver = new TMC2209Stepper(tmcSerial, TMC_R_SENSE, RIGHT_UART_ADDR);
    rightDriver->begin();
    rightDriver->toff(5);
    rightDriver->rms_current(TMC_RMS_CURRENT_MA);
    rightDriver->microsteps(MICROSTEPS);
    rightDriver->pwm_autoscale(true);
    Serial.printf("Right driver: conn=%d microsteps=%d rms: %d \n",
                  rightDriver->test_connection(), rightDriver->microsteps(), rightDriver->rms_current());
#endif

#if defined(MURAL_BOARD_MKS_DLC32)
    // Standalone drivers: microsteps come from the DIP switches, current from the Vref pots.
    ShiftRegister::begin();
    ShiftRegister::setMotorsEnabled(true);

    leftMotor = new AccelStepper(ShiftRegisterSteps::leftForward, ShiftRegisterSteps::leftBackward);
    rightMotor = new AccelStepper(ShiftRegisterSteps::rightForward, ShiftRegisterSteps::rightBackward);
#else
    // enable all motors
    pinMode(MOTOR_ENABLE_PIN, OUTPUT);
    digitalWrite(MOTOR_ENABLE_PIN, LOW);

    leftMotor = new AccelStepper(AccelStepper::DRIVER, LEFT_STEP_PIN, LEFT_DIR_PIN);
    leftMotor->setPinsInverted(LEFT_DIR_INVERTED);

    rightMotor = new AccelStepper(AccelStepper::DRIVER, RIGHT_STEP_PIN, RIGHT_DIR_PIN);
    rightMotor->setPinsInverted(RIGHT_DIR_INVERTED);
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
    prepared.valid = false;
    preparedCommitted = false;
    stepFiredSincePrepare = false;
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

void IRAM_ATTR Movement::updateJog(Jog &jog, AccelStepper *motor, const char *label)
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
        prepared.valid = false;
        if (dir > 0)
        {
            motor->move(INFINITE_STEPS);
            motor->setSpeed(fabs(float(speed)));
            moving = true;
            ramped = false;
        }
        else if (dir < 0)
        {
            motor->move(-INFINITE_STEPS);
            motor->setSpeed(-fabs(float(speed)));
            moving = true;
            ramped = false;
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
    prepared.valid = false;
    preparedCommitted = false;
    clearJog(left ? leftJog : rightJog);
    AccelStepper *motor = left ? leftMotor : rightMotor;
    const long steps = long((beltPulseMM / kinematics.getCircumference()) * stepsPerRotation);
    const long delta = dir < 0 ? -steps : steps;
    motor->move(delta);  // negative retracts, as in leftStepper(-1)
    motor->setSpeed(delta >= 0 ? printSpeedSteps : -printSpeedSteps);
    moving = true;
    ramped = false;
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
            moveAtSpeed(motor, target, speed);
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
    startedHoming = true;
    auto moveTime = beginLinearTravel(homeCoordinates.x, homeCoordinates.y, moveSpeedSteps);
    return int(ceil(moveTime));
};

void IRAM_ATTR Movement::runSteppers()
{
    updateJog(leftJog, leftMotor, "Left");
    updateJog(rightJog, rightMotor, "Right");

    if (moving)
    {
        const unsigned long now = micros();
        if (lastRunMicros != 0) {
            const unsigned long gap = now - lastRunMicros;
            stepTiming.passes++;
            stepTiming.gapSumMicros += gap;
            if (gap > stepTiming.maxGapMicros) stepTiming.maxGapMicros = gap;
            if (gap > 1000) {
                stepTiming.longGaps++;
                stepTiming.longGapSumMicros += gap;
            }
        }
        lastRunMicros = now;
        const bool leftStepped = leftMotor->runSpeedToPosition();
        const bool rightStepped = rightMotor->runSpeedToPosition();
        if (leftStepped || rightStepped) {
            stepFiredSincePrepare = true;
        }

        if (leftMotor->distanceToGo() == 0 && rightMotor->distanceToGo() == 0)
        {
            if (prepared.valid)
            {
                commitPreparedTravel();
            }
            else
            {
                moving = false;
                ramped = false;
                stepFiredSincePrepare = false;
                if (verbose) {
                    dlog("Move done: left=%ld right=%ld steps", leftMotor->currentPosition(), rightMotor->currentPosition());
                }
            }
        }
        else if (ramped)
        {
            updateRampSpeed();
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
    prepared.valid = false;
    preparedCommitted = false;
    ramped = false;
    return startTravel(x, y, speed);
}

void Movement::beginLinearTravel(double x, double y, const MotionProfile::Ramp &ramp, float rampStart, float rampEnd)
{
    // Set the ramp only after startTravel(): a throw must leave no ramp for the next move.
    prepared.valid = false;
    preparedCommitted = false;
    ramped = false;
    startTravel(x, y, ramp.speedAt(rampStart));
    this->ramp = ramp;
    this->rampStart = rampStart;
    this->rampEnd = rampEnd;
    ramped = true;
    stepFiredSincePrepare = false;
}

void Movement::validateTarget(double x, double y) const
{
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
}

void Movement::prepareLinearTravel(double x, double y, const MotionProfile::Ramp &nextRamp, float nextRampStart, float nextRampEnd)
{
    const unsigned long planStart = micros();
    validateTarget(x, y);
    PreparedSegment seg;
    seg.valid = true;
    seg.x = x;
    seg.y = y;
    seg.lengths = getBeltLengths(x, y);
    seg.ramp = nextRamp;
    seg.rampStart = nextRampStart;
    seg.rampEnd = nextRampEnd;
    prepared = seg;
    stepFiredSincePrepare = false;

    const unsigned long planMicros = micros() - planStart;
    stepTiming.plans++;
    stepTiming.planSumMicros += planMicros;
    if (planMicros > stepTiming.maxPlanMicros) stepTiming.maxPlanMicros = planMicros;
}

bool IRAM_ATTR Movement::hasPreparedTravel() const
{
    return prepared.valid;
}

bool IRAM_ATTR Movement::consumePreparedCommit()
{
    if (!preparedCommitted) {
        return false;
    }
    preparedCommitted = false;
    return true;
}

bool IRAM_ATTR Movement::canPrepareNextSegment() const
{
    if (!moving || prepared.valid || !stepFiredSincePrepare) {
        return false;
    }
    return leadMotor != nullptr && labs(leadMotor->distanceToGo()) >= 2;
}

void IRAM_ATTR Movement::clearPreparedTravel()
{
    prepared.valid = false;
}

void IRAM_ATTR Movement::commitPreparedTravel()
{
    const PreparedSegment seg = prepared;
    prepared.valid = false;
    preparedCommitted = true;
    applyTravel(seg.x, seg.y, seg.lengths, seg.ramp.speedAt(seg.rampStart));
    this->ramp = seg.ramp;
    this->rampStart = seg.rampStart;
    this->rampEnd = seg.rampEnd;
    ramped = true;
    stepFiredSincePrepare = false;
}

float IRAM_ATTR Movement::applyTravel(double x, double y, const Lengths &lengths, float leadSpeed)
{
    X = x;
    Y = y;
    auto leftLegSteps = lengths.left;
    auto rightLegSteps = lengths.right;

    const long curLeft = leftMotor->currentPosition();
    const long curRight = rightMotor->currentPosition();
    auto deltaLeft = int(abs(abs(curLeft) - leftLegSteps));
    auto deltaRight = int(abs(abs(curRight) - rightLegSteps));

    const bool leftLeads = deltaLeft >= deltaRight;
    leadMotor = leftLeads ? leftMotor : rightMotor;
    followMotor = leftLeads ? rightMotor : leftMotor;
    const long leadTarget = leftLeads ? leftLegSteps : rightLegSteps;
    const long followTarget = leftLeads ? rightLegSteps : leftLegSteps;
    leadDir = leadTarget >= leadMotor->currentPosition() ? 1.0f : -1.0f;
    followDir = followTarget >= followMotor->currentPosition() ? 1.0f : -1.0f;
    leadSteps = leftLeads ? deltaLeft : deltaRight;
    followRatio = leadSteps == 0 ? 0.0f : float(leftLeads ? deltaRight : deltaLeft) / leadSteps;
    leadStart = leadMotor->currentPosition();
    leadDone = 0;

    // A motor that pulls in a heavily loaded belt loses steps at speed. The limit of the follower
    // is followRatio times slower in lead speed. Both motors slow by the same factor, so the line
    // stays straight.
    const bool leftPulls = leftLegSteps < curLeft;
    const bool rightPulls = rightLegSteps < curRight;
    const float leftLimit = leftPulls ? MotionProfile::loadSpeedLimit(lengths.leftLoad, loadLimit) : 1e9f;
    const float rightLimit = rightPulls ? MotionProfile::loadSpeedLimit(lengths.rightLoad, loadLimit) : 1e9f;
    const float leadMotorLimit = leftLeads ? leftLimit : rightLimit;
    const float followMotorLimit = leftLeads ? rightLimit : leftLimit;
    leadLimit = std::min(leadMotorLimit, followRatio > 0 ? followMotorLimit / followRatio : 1e9f);

    clearJog(leftJog);
    clearJog(rightJog);
    leftMotor->moveTo(leftLegSteps);
    rightMotor->moveTo(rightLegSteps);
    setTravelSpeed(leadSpeed);
    const float leadMag = fabs(leadMotor->speed());
    const float moveTime = (leadSteps == 0 || leadMag == 0.0f) ? 0.0f : leadSteps / leadMag;

    if (verbose) {
        dlog("Move to (%.1f, %.1f): left %ld->%ld @%.0f, right %ld->%ld @%.0f steps/s, %.1f s",
             x, y, curLeft, (long)leftLegSteps, leftMotor->speed(),
             curRight, (long)rightLegSteps, rightMotor->speed(), moveTime);
    }

    moving = true;
    return moveTime;
}

float Movement::startTravel(double x, double y, float leadSpeed)
{
    const unsigned long planStart = micros();
    // Check before X and Y change: after a throw, they must still be the position of the motors.
    validateTarget(x, y);
    auto lengths = getBeltLengths(x, y);
    const float moveTime = applyTravel(x, y, lengths, leadSpeed);
    const unsigned long planMicros = micros() - planStart;
    stepTiming.plans++;
    stepTiming.planSumMicros += planMicros;
    if (planMicros > stepTiming.maxPlanMicros) stepTiming.maxPlanMicros = planMicros;
    return moveTime;
};

void Movement::setTravelSpeed(float leadSpeed)
{
    const float speed = std::min(leadSpeed, leadLimit);
    leadMotor->setSpeed(leadDir * speed);
    followMotor->setSpeed(followDir * speed * followRatio);
}

// Called after each lead step of a move with a ramp. The speed is the ramp speed at the position
// of this step, so it changes smoothly from step to step.
void IRAM_ATTR Movement::updateRampSpeed()
{
    const long done = labs(leadMotor->currentPosition() - leadStart);
    if (done == leadDone || leadSteps == 0) {
        return;
    }
    leadDone = done;
    const float position = rampStart + (rampEnd - rampStart) * float(done) / float(leadSteps);
    setTravelSpeed(ramp.speedAt(position));
}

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
    prepared.valid = false;
    preparedCommitted = false;
    clearJog(leftJog);
    clearJog(rightJog);
    const int steps = int((distanceMm / kinematics.getCircumference()) * stepsPerRotation);

    leftMotor->move(steps);
    leftMotor->setSpeed(steps >= 0 ? moveSpeedSteps : -moveSpeedSteps);

    rightMotor->move(steps);
    rightMotor->setSpeed(steps >= 0 ? moveSpeedSteps : -moveSpeedSteps);

    moving = true;
    ramped = false;
}

void Movement::disableMotors() {
    leftMotor->disableOutputs();
    rightMotor->disableOutputs();
}

bool IRAM_ATTR Movement::isMoving() {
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

Movement::StepTiming Movement::takeStepTiming() {
    const StepTiming timing = stepTiming;
    stepTiming = StepTiming();
    return timing;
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
