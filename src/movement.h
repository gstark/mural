#ifndef Movement_h
#define Movement_h

#include "AccelStepper.h"
#include "Arduino.h"
#include "display.h"
#include "board.h"
#if MURAL_HAS_TMC_UART
#include "TMCStepper.h"
#endif
#include "Preferences.h"
#include "kinematics.h"
#include "motionprofile.h"

// Motor driver parameters.
constexpr int printSpeedSteps = 650;
constexpr int  moveSpeedSteps = 2000;
constexpr long INFINITE_STEPS = 999999999;
constexpr long acceleration = 999999999;  // Essentially infinite, causing instant stop / start
constexpr int stepsPerRotation = 200 * MICROSTEPS;
constexpr unsigned long JOG_TIMEOUT_MS = 1500; // A continuous jog stops if no keep-alive arrives in this time.

// Geometry parameters:
constexpr double defaultDiameter = MuralKinematics::defaultDiameter; // [mm]
#if MURAL_PEN_PUSHER
constexpr double midPulleyToWall = 49.0;    // (Height) distance from mid of pulley to wall [mm]. The fixed pen holds the plate 8 mm off the wall.
// Calibrated 2026-12-11 across 3 registration-mark runs on the stretched DLC32 pusher-pen build:
// 13 mm bare on the bench, 19 mm pen-up on the wall (26 deg at BL), ~40 mm effective while drawing
// with the hanging power cable and pen-down friction against the wall.
constexpr double axesToCenterOfMass = 40.0;
#else
constexpr double midPulleyToWall = 41.0;    // (Height) distance from mid of pulley to wall [mm].
constexpr double axesToCenterOfMass = MuralKinematics::axesToCenterOfMass;
#endif
constexpr float beltPulseMM = 5.0;          // One "pulse" on the Retract Belts screen.
// Length of fully retracted belt hitting stop screw [mm], from the inner 45-deg pulley tangent point
// used by kinematics.cpp to the nail centre: 48.3 mm from pulley exit to nail centre plus ~11 mm
// of wrap around the pulley (calibrated across 3 registration-mark runs, 2026-12-11).
constexpr float homedStepOffsetMM = 59.5;
const int HOME_Y_OFFSET_MM = MuralKinematics::HOME_Y_OFFSET_MM; // Y coordinate of mural home position in image coordinate system [mm].
constexpr double safeYFraction = MuralKinematics::safeYFraction;
constexpr double safeXFraction = MuralKinematics::safeXFraction;

class Movement{
private:
    MuralKinematics::Kinematics kinematics;
    void logPulleyGeometry();
    Preferences preferences;
    volatile bool moving;
    bool verbose = true;
    bool homed;
    double X = -1;              // Location of Pen in x [mm].
    double Y = -1;              // Location of Pen in y [mm].
    bool startedHoming;
    unsigned long lastRunMicros = 0;   // last runSteppers() call while the motors moved
    MotionProfile::LoadLimit loadLimit;   // slows a motor that pulls in a heavily loaded belt

    // The current move. The leading motor makes more steps; the other motor runs at followRatio
    // times its speed, so both arrive together and the line stays straight.
    // Directions (+1 / -1) are preserved so signed speeds work with AccelStepper's FUNCTION
    // interface (MKS DLC32) as well as DRIVER (FluidNC).
    AccelStepper *leadMotor = nullptr;
    AccelStepper *followMotor = nullptr;
    float leadDir = 1.0f;
    float followDir = 1.0f;
    float followRatio = 0;
    float leadLimit = 0;        // the highest lead speed that the load limit permits [steps/s]
    long leadStart = 0;         // lead motor position at the start of the move
    long leadSteps = 0;
    long leadDone = 0;          // lead steps at the last speed update
    // A move with a ramp gets a new speed at each lead step. rampStart and rampEnd are the move
    // in steps along the line of the ramp.
    bool ramped = false;
    MotionProfile::Ramp ramp;
    float rampStart = 0;
    float rampEnd = 0;

    using Lengths = MuralKinematics::BeltLengths;

    // One pre-computed next sub-segment so runSteppers() can hand off immediately at
    // distanceToGo() == 0 without pausing the motors while kinematics solves.
    struct PreparedSegment {
        bool valid = false;
        double x = 0.0;
        double y = 0.0;
        Lengths lengths;
        MotionProfile::Ramp ramp;
        float rampStart = 0.0f;
        float rampEnd = 0.0f;
    };
    PreparedSegment prepared;
    bool stepFiredSincePrepare = false;
    bool preparedCommitted = false;

    void validateTarget(double x, double y) const;
    float applyTravel(double x, double y, const Lengths &lengths, float leadSpeed);
    void commitPreparedTravel();
    float startTravel(double x, double y, float leadSpeed);
    void setTravelSpeed(float leadSpeed);
    void updateRampSpeed();
    AccelStepper *leftMotor;
    AccelStepper *rightMotor;
#if MURAL_HAS_TMC_UART
    HardwareSerial *tmcSerial;
    TMC2209Stepper *leftDriver;
    TMC2209Stepper *rightDriver;
#endif
    Display *display;
    void setOrigin();

    Lengths getBeltLengths(double x, double y);

    struct Jog {
        int dir = 0;                // -1 retract, 0 stopped, 1 extend
        int speed = 0;              // [steps/s]
        unsigned long lastRefreshMs = 0;
        bool pending = false;       // set by web handler, applied by runSteppers()
    };
    portMUX_TYPE jogLock = portMUX_INITIALIZER_UNLOCKED;
    Jog leftJog;
    Jog rightJog;
    void jogMotor(Jog &jog, const char *label, int dir, int speed);
    void updateJog(Jog &jog, AccelStepper *motor, const char *label);
    void clearJog(Jog &jog);

public:
    Movement(Display *display);
    struct Point {
        double x;
        double y;
        Point(double x, double y) {
            this->x = x;
            this->y = y;
        }
        Point() {
        }
    };

    static double distanceBetweenPoints(Point point1, Point point2) {
        return sqrt(pow(point2.x - point1.x, 2) + pow(point2.y - point1.y, 2));
    }

    bool isMoving();
    bool hasStartedHoming();
    // The belts go back to the homing stops, so the next homing must set the origin again.
    void clearStartedHoming();
    double getWidth();
    Point getCoordinates();
    void setTopDistance(const int distance);
    void resumeTopDistance(const int distance);
    int getTopDistance();
    int getSavedTopDistance();  // Last top distance saved in NVS, or -1 if never set.
    double getPulleyDiameter();
    void setPulleyDiameter(const double diameter);
    double getStepsPerMm();   // motor steps per mm of belt
    // Where the time goes while the motors move. A step can come late by the gap between two
    // runSteppers() calls, and a segment does not start until beginLinearTravel() returns.
    struct StepTiming {
        unsigned long passes = 0;          // runSteppers() calls while the motors moved
        unsigned long gapSumMicros = 0;    // time between those calls
        unsigned long maxGapMicros = 0;
        unsigned long longGaps = 0;        // gaps longer than 1 ms
        unsigned long longGapSumMicros = 0;
        unsigned long plans = 0;           // beginLinearTravel() calls
        unsigned long planSumMicros = 0;
        unsigned long maxPlanMicros = 0;
    };
    // The timing since the last call. Resets it.
    StepTiming takeStepTiming();
private:
    StepTiming stepTiming;
public:
    // Jog: dir > 0 extends, < 0 retracts, 0 stops. speed in steps/s. Repeat within JOG_TIMEOUT_MS to keep running.
    void leftStepper(const int dir, const int speed = printSpeedSteps);
    void rightStepper(const int dir, const int speed = printSpeedSteps);
    // True when that motor already jogs in this direction at this speed.
    bool isJogging(bool left, int dir, int speed);
    void beltPulse(bool left, int dir); // Move one belt by beltPulseMM (dir < 0 retracts), then stop.
    // Boot check: moves each belt out a little and back, one motor at a time. Without motor
    // power (a 5 V supply) nothing moves. Blocks for about 1 s, so call it only from setup().
    void wiggleMotors();
    int extendToHome();
    void runSteppers();
    // A straight move at a constant speed [steps/s of the leading motor]. Returns the time [s].
    float beginLinearTravel(double x, double y, int speed);
    // A straight move that is part of a line with this ramp. The move goes from rampStart to
    // rampEnd steps along the line, and the speed follows the ramp at each step.
    void beginLinearTravel(double x, double y, const MotionProfile::Ramp &ramp, float rampStart, float rampEnd);
    // Pre-computes belt lengths for the next sub-segment while the current sub-segment is still
    // stepping. runSteppers() commits it immediately when the current sub-segment finishes.
    void prepareLinearTravel(double x, double y, const MotionProfile::Ramp &ramp, float rampStart, float rampEnd);
    bool hasPreparedTravel() const;
    // Returns true once when runSteppers() committed a prepared segment.
    bool consumePreparedCommit();
    // True right after a step has been emitted and while enough steps remain to prepare safely.
    bool canPrepareNextSegment() const;
    void clearPreparedTravel();
    // Current planned target coordinates (available even while moving).
    Point getTargetCoordinates() const { return Point(X, Y); }
    // The larger of the two belt loads at (x, y). See Kinematics::getMaxBeltLoad.
    double getMaxBeltLoad(double x, double y) const { return kinematics.getMaxBeltLoad(x, y); }
    // The load speed limit for the next moves. The caller must pass a valid limit.
    void setLoadLimit(const MotionProfile::LoadLimit &limit);

    // Debug: verbose logs every move start and end. The runner turns it off while drawing,
    // because a log line per segment would slow the stepping.
    void setVerbose(bool verbose);
    struct DebugSnapshot {
        long leftPos, rightPos, leftTarget, rightTarget;
        float leftSpeed, rightSpeed;
        bool moving, homed;
        double x, y;
    };
    DebugSnapshot debugSnapshot();

    // Used for calibration of the esteps.
    void extendBelts(int distanceMm);

    Point getHomeCoordinates();
    void disableMotors();
};

#endif