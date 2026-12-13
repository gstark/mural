#ifndef MotionProfile_h
#define MotionProfile_h

// Speed planning for drawing moves. Pure C++, free of Arduino headers, so the PlatformIO native
// tests can check it on the host.
//
// Speeds are in steps/s of the leading motor (the one that turns faster), as in
// Movement::beginLinearTravel. Distances are in steps along the path: path mm x steps per mm.
namespace MotionProfile {

// A motor can start, stop or change its speed by this much in one step without losing steps.
// The default of RampLimits::startSpeed. The limit cell test on 2026-12-03 drew clean stars
// (8 rays out and back) at 400 and 600 on the right half of the sheet; 400 leaves a margin.
constexpr double START_SPEED = 400.0;    // [steps/s]
// Ramp at the start and the end of a line. From START_SPEED to 1500 steps/s takes about 65 steps
// (1.3 mm of path) and 0.07 s. The default of RampLimits::acceleration. The same test drew clean
// lines up to 16000; from 32000 the bot overshot a little at the end of a stroke.
constexpr double ACCELERATION = 16000.0; // [steps/s^2]

// The ramp limits of one drawing. POST /run can set startSpeed and acceleration, to find the
// highest values that lose no steps without a flash.
struct RampLimits {
    double startSpeed = START_SPEED;     // [steps/s] the largest speed jump: start, stop, corner
    double acceleration = ACCELERATION;  // [steps/s^2]

    // True when 0 < startSpeed <= MAX_START_SPEED and 0 < acceleration <= MAX_ACCELERATION.
    bool isValid() const;
};
constexpr double MAX_START_SPEED = 1000.0;
constexpr double MAX_ACCELERATION = 50000.0;

// The limits of one line: its top speed and its ramp limits.
struct LineLimits {
    double maxSpeed;   // [steps/s]
    RampLimits ramp;
};

// Faster limits for zig-zag motion. They follow the belt load: the larger force of the two belts,
// as a fraction of the weight of the bot.
// Tests on 2026-12-03 with a zig-zag of 4.4 mm lines and 154 degree turns: at load 0.60 (bottom
// center) 2000 steps/s with start speed 1000 and acceleration 50000 drew clean lines. At load 0.74
// to 0.84 (top center, upper right, upper left) these values drew ragged lines, and 1500 steps/s
// with 700 and 32000 drew clean lines. No steps were lost at any place.
// The same day, a square spiral and a star with 25 to 55 mm strokes at load 0.60 came out wavy
// with 2000, 1000 and 50000, and clean with 1500, 400 and 16000. In a zig-zag the bot changes its
// direction many times each second, and its body does not follow. Only the net motion along the
// row moves the body, and that is slow. A long stroke is all net motion.
// So the limits of a line have two parts:
// - The caps of the motion of the pen. Up to lightLoad they are startSpeed, acceleration and the
//   speed of the drawing. From heavyLoad they are heavyStartSpeed, heavyAcceleration and
//   heavySpeed. Between the two loads they change linearly.
// - The net motion keeps the ramp limits of the drawing and runs at most heavySpeed. See
//   netFraction(): a line with net fraction 0.25 can use 4 times the limits of the drawing, up
//   to the caps.
// POST /run can set lightLoad, heavyLoad, lightStartSpeed, lightAcceleration, heavyStartSpeed,
// heavyAcceleration, heavySpeed and longLine for one drawing.
struct LoadRamp {
    double lightLoad = 0.65;
    double heavyLoad = 0.75;
    double startSpeed = MAX_START_SPEED;      // [steps/s] the cap at lightLoad
    double acceleration = MAX_ACCELERATION;   // [steps/s^2] the cap at lightLoad
    double heavyStartSpeed = 700.0;           // [steps/s] the cap at heavyLoad
    double heavyAcceleration = 32000.0;       // [steps/s^2] the cap at heavyLoad
    double heavySpeed = 1500.0;               // [steps/s] the top speed at heavyLoad and of the net motion
    double longLine = 20.0;                   // [mm] a line of this length is all net motion

    // True when 0 < lightLoad < heavyLoad, heavySpeed > 0, longLine > 0, and the start speeds and
    // accelerations are in the range of RampLimits.
    bool isValid() const;
    // The limits of a line at this load. speed is the speed of the drawing, base holds its ramp
    // limits, and net is the net fraction of the line. The result is never below base.
    LineLimits limitsAt(double load, double speed, const RampLimits &base, double net) const;
    // The limits of a smooth cubic Bezier curve at this load. Keeps the gentle base ramp limits
    // (startSpeed / acceleration) so there are no sharp impulses, while letting light-load curves
    // cruise up to `speed` (interpolating down to heavySpeed at heavyLoad).
    LineLimits curveLimitsAt(double load, double speed, const RampLimits &base) const;
};

// The part of the speed of a line that is net motion, from 0 to 1. (px, py), (dx, dy) and (nx, ny)
// are the last line, this line and the next line [mm]; a line that does not exist (a stop) is
// (0, 0). The net direction is half the last line, plus this line, plus half the next line, which
// is the row direction in a zig-zag. A straight path gives 1, and the tested zig-zag gives 0.22.
// The length of the line counts too: a line of longLine or more is 1, and the tested 4.4 mm line
// is 0.22 with the default of 20 mm. Between these two tested cases the value is an estimate.
double netFraction(double px, double py, double dx, double dy, double nx, double ny, double longLine);

// The steps that a ramp needs to slow down from speed to the start speed of limits:
// v^2 = start^2 + 2 a s. 0 when speed is at or below the start speed.
double stoppingSteps(double speed, const RampLimits &limits = RampLimits());

// The fastest speed at which one line can end and the next one start, without a speed jump larger
// than startSpeed. The speed vector turns by the angle between the lines, so it jumps by
// 2 v sin(angle / 2). A straight join keeps maxSpeed; a corner of 90 degrees or more drops to
// startSpeed. (ux, uy) and (vx, vy) are the directions of the two lines, of any length.
double junctionSpeed(double maxSpeed, double ux, double uy, double vx, double vy,
                     double startSpeed = START_SPEED);

// Belt load (force as a fraction of the weight of the bot) up to which a motor that pulls its belt
// in can run at any speed, the load from which it runs at most loadedSpeed, and that speed.
// POST /run can set freeLoad, fullLoad and loadedSpeed for one drawing, to tune them without a flash.
// On the MKS DLC32 bot with the old bottom part, the square 8 top edge slipped at load 0.99 and
// 626 steps/s, and at load 1.0 and 418 steps/s (2026-11-29). The belt teeth caught on the top rim.
// The bottom part with the fan exit drew square 8 twice at 650 steps/s with no limit and no slip
// (2026-11-30). So loadedSpeed is freeSpeed by default: a loaded motor runs at most 650 steps/s,
// the fastest tested speed, also when a drawing asks for more.
struct LoadLimit {
    double freeLoad = 0.85;
    double fullLoad = 0.95;
    double freeSpeed = 650.0;     // [steps/s] the limit at freeLoad; it falls linearly to loadedSpeed
    double loadedSpeed = 650.0;   // [steps/s]

    // True when 0 < freeLoad < fullLoad and 0 < loadedSpeed <= freeSpeed.
    bool isValid() const;
};

// The highest speed of a motor that pulls in a belt with this load [steps/s]. Above freeLoad it
// falls linearly from freeSpeed to loadedSpeed at fullLoad. Below freeLoad there is no limit:
// it returns a very large value.
double loadSpeedLimit(double load, const LoadLimit &limit = LoadLimit());

// The speed profile of one line. The line starts at entrySpeed, ends at exitSpeed, and reaches at
// most maxSpeed between them. The speed changes by at most acceleration. Movement sets the motor
// speed from it at each step of the leading motor, so the speed rises and falls smoothly, also
// within the 1 mm segments of a line. The values are float: the ESP32 has a float unit but no
// double unit, and speedAt() runs once per step.
struct Ramp {
    float maxSpeed;
    float entrySpeed;
    float exitSpeed;
    float lineSteps;
    float startSpeed;
    float acceleration;

    Ramp() : Ramp(START_SPEED, START_SPEED, START_SPEED, 0) {}
    Ramp(double maxSpeed, double entrySpeed, double exitSpeed, double lineSteps,
         const RampLimits &limits = RampLimits())
        : maxSpeed(maxSpeed), entrySpeed(entrySpeed), exitSpeed(exitSpeed), lineSteps(lineSteps),
          startSpeed(limits.startSpeed), acceleration(limits.acceleration) {}

    // The speed at this distance from the start of the line [steps]. The result is between
    // startSpeed and maxSpeed (maxSpeed when it is below startSpeed).
    float speedAt(float position) const;
};

}  // namespace MotionProfile

#endif
