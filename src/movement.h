#ifndef Movement_h
#define Movement_h

#include "AccelStepper.h"
#include "Arduino.h"
#include "display.h"
#include "pins.h"
#ifdef HAS_TMC_UART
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
constexpr int stepsPerRotation = MuralKinematics::stepsPerRotation; // 1/8 microstepping
constexpr unsigned long JOG_TIMEOUT_MS = 1500; // A continuous jog stops if no keep-alive arrives in this time.

// Geometry parameters:
constexpr double defaultDiameter = MuralKinematics::defaultDiameter; // [mm]
// The printed parts set these 2 values, so each variant gives them in its header
// (variants/<variant>/mural_variant.h, included by pins.h).
#if !defined(MID_PULLEY_TO_WALL_MM) || !defined(HOMED_STEP_OFFSET_MM)
#error "The variant header must define MID_PULLEY_TO_WALL_MM and HOMED_STEP_OFFSET_MM."
#endif
constexpr double midPulleyToWall = MID_PULLEY_TO_WALL_MM;    // (Height) distance from mid of pulley to wall [mm].
constexpr float beltPulseMM = 5.0;          // One "pulse" on the Retract Belts screen.
constexpr float homedStepOffsetMM = HOMED_STEP_OFFSET_MM;    // Length of fully retracted belt hitting stop screw. [mm]
const int HOME_Y_OFFSET_MM = MuralKinematics::HOME_Y_OFFSET_MM; // Y coordinate of mural home position in image coordinate system [mm].
constexpr double safeYFraction = MuralKinematics::safeYFraction;
constexpr double safeXFraction = MuralKinematics::safeXFraction;

// Variables used for debugging:
// constexpr int sleepDurationAfterMove_ms = 0;    // Delay after linear movement [ms], e.g. 50.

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
    unsigned long maxRunGapMicros = 0;
    MotionProfile::LoadLimit loadLimit;   // slows a motor that pulls in a heavily loaded belt
    AccelStepper *leftMotor;
    AccelStepper *rightMotor;
#ifdef HAS_TMC_UART
    HardwareSerial *tmcSerial;
    TMC2209Stepper *leftDriver;
    TMC2209Stepper *rightDriver;
#endif
    Display *display;
    void setOrigin();

    using Lengths = MuralKinematics::BeltLengths;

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
    void setTopDistance(const int distance);   // Also saves it, for resumeTopDistance after a restart.
    int getSavedTopDistance();                 // -1 when none was ever set.
    void resumeTopDistance(const int distance);
    int getTopDistance();
    double getPulleyDiameter();
    void setPulleyDiameter(const double diameter);
    double getStepsPerMm();   // motor steps per mm of belt
    // The longest time between two runSteppers() calls while the motors moved, since the last
    // call [microseconds]. A step can come late by this much. Resets it to 0.
    unsigned long takeMaxRunGapMicros();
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
    float beginLinearTravel(double x, double y, int speed);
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