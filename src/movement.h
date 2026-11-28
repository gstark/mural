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

// Motor driver parameters.
constexpr int printSpeedSteps = 650;
constexpr int  moveSpeedSteps = 2000;
constexpr long INFINITE_STEPS = 999999999;
constexpr long acceleration = 999999999;  // Essentially infinite, causing instant stop / start
constexpr int stepsPerRotation = 200 * 8; // 1/8 microstepping
constexpr unsigned long JOG_TIMEOUT_MS = 1500; // A continuous jog stops if no keep-alive arrives in this time.

// Geometry parameters:
// Effective diameter of the pulley+belts. Settable from the UI (see Movement::setPulleyDiameter);
// this is only the starting value. Use EStep calibration to refine it.
constexpr double defaultDiameter = 10.14926;          // [mm]
// The printed parts set these 2 values, so each variant gives them in its header
// (variants/<variant>/mural_variant.h, included by pins.h).
#if !defined(MID_PULLEY_TO_WALL_MM) || !defined(HOMED_STEP_OFFSET_MM)
#error "The variant header must define MID_PULLEY_TO_WALL_MM and HOMED_STEP_OFFSET_MM."
#endif
constexpr double midPulleyToWall = MID_PULLEY_TO_WALL_MM;    // (Height) distance from mid of pulley to wall [mm].
constexpr float beltPulseMM = 5.0;          // One "pulse" on the Retract Belts screen.
constexpr float homedStepOffsetMM = HOMED_STEP_OFFSET_MM;    // Length of fully retracted belt hitting stop screw. [mm]
constexpr double mass_bot = 0.55;   // Mass of the mural bot [kg].
constexpr double g_constant = 9.81; // Earth's gravitational acceleration constant [m/s^2]. Please adjust when running Mural on other planets!
constexpr double pulleyAxisDistance = 89.50;  // [mm] Distance between the two pulley axes.
constexpr double axesToCenterOfMass = 10.0;   // [mm] Distance from line connecting pulley axes to center of mass of bot (projected onto wall plane).
                                              
// The tangent-point geometry (d_t, d_p, d_m) depends on the pulley diameter, so it's derived from it
// at runtime in Movement::updatePulleyGeometry() - see KinematicModel.md.
constexpr double belt_elongation_coefficient = 5e-5; // [m/N] elongation of the belts under force.
const int HOME_Y_OFFSET_MM = 350;   // Y coordinate of mural home position in image coordinate system [mm].


// Margins used for transformations of the coordinate systems:
constexpr double safeYFraction = 0.25;           // Top Margin: Image top to topDistance line.
constexpr double safeXFraction = 0.2;           // Left and right margin: from draw area boundaries to line from each pin straight down.

// Variables used for debugging:
// constexpr int sleepDurationAfterMove_ms = 0;    // Delay after linear movement [ms], e.g. 50.

class Movement{
private:
    int topDistance;            // Distance between pins (d_pins) [mm].
    double diameter;             // Effective diameter of the pulley+belts [mm]. Settable from the UI, persisted in NVS.
    double circumference;        // = diameter * PI [mm]. Kept in sync with diameter.
    // Derived from diameter by updatePulleyGeometry(). q = diameter / (2 * sqrt(2)) is the offset of each
    // belt tangent point from its pulley center, in both x and y.
    double d_t;                  // [mm] Distance of tangent points, where belts touch the pulleys. = axis distance - 2q.
    double d_p;                  // [mm] Distance from Q to center of pen. = q.
    double d_m;                  // [mm] Distance from line connecting tangent points to center of mass of bot (projected onto wall plane).
                                 // The point where d_m and d_t meet shall be called Q. = axesToCenterOfMass + q.
    void updatePulleyGeometry(); // Recomputes circumference, d_t, d_p and d_m from diameter.
    Preferences preferences;
    double minSafeY;
    double minSafeXOffset;
    double width;               // width of the drawing area [mm]
    volatile bool moving;
    bool verbose = true;
    bool homed;
    double X = -1;              // Location of Pen in x [mm].
    double Y = -1;              // Location of Pen in y [mm].
    bool startedHoming;
    AccelStepper *leftMotor;
    AccelStepper *rightMotor;
#ifdef HAS_TMC_UART
    HardwareSerial *tmcSerial;
    TMC2209Stepper *leftDriver;
    TMC2209Stepper *rightDriver;
#endif
    Display *display;
    void setOrigin();

    struct Lengths {
        int left;
        int right;
        Lengths(int left, int right) {
            this->left = left;
            this->right = right;
        }
        Lengths() {

        }
    };

    Lengths getBeltLengths(double x, double y);

    double gamma_last_position = 0.0;   // [rad] The last known inclination of the mural bot. As the angle changes only slowly 
                                        // with position we can compute updates faster by keeping track of the last solution.
    inline void getLeftTangentPoint(const double frameX, const double frameY, const double gamma, double& x_PL, double& y_PL) const;
    inline void getRightTangentPoint(const double frameX, const double frameY, const double gamma, double& x_PR, double& y_PR) const;
    void getBeltAngles(const double frameX, const double frameY, const double gamma, double& phi_L, double& phi_R) const;
    void getBeltForces(const double phi_L, const double phi_R, double& F_L, double&F_R) const;
    double solveTorqueEquilibrium(const double phi_L, const double phi_R, const double F_L, const double F_R, const double gamma_start) const;
    double getDilationCorrectedBeltLength(double belt_length, double F_belt) const;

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