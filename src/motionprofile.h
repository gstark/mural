#ifndef MotionProfile_h
#define MotionProfile_h

// Speed planning for drawing moves. Pure C++, free of Arduino headers, so the PlatformIO native
// tests can check it on the host.
//
// Speeds are in steps/s of the leading motor (the one that turns faster), as in
// Movement::beginLinearTravel. Distances are in steps along the path: path mm x steps per mm.
namespace MotionProfile {

// A motor can start, stop or change its speed by this much in one step without losing steps.
constexpr double START_SPEED = 120.0;    // [steps/s]
// Ramp at the start and the end of a line. From START_SPEED to 650 steps/s takes about 200 steps
// (4 mm of path) and 0.5 s.
constexpr double ACCELERATION = 1000.0;  // [steps/s^2]

// The fastest speed at which one line can end and the next one start, without a speed jump larger
// than START_SPEED. The speed vector turns by the angle between the lines, so it jumps by
// 2 v sin(angle / 2). A straight join keeps maxSpeed; a corner of 90 degrees or more drops to
// START_SPEED. (ux, uy) and (vx, vy) are the directions of the two lines, of any length.
double junctionSpeed(double maxSpeed, double ux, double uy, double vx, double vy);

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

// The speed of one segment of a line of lineSteps, from segmentStart to segmentEnd steps along it.
// The line starts at entrySpeed and ends at exitSpeed, and the speed changes by at most
// ACCELERATION. The speed is constant within a segment, so the start of a segment limits the ramp
// up and its end limits the ramp down. The result is between START_SPEED and maxSpeed.
double segmentSpeed(double maxSpeed, double entrySpeed, double exitSpeed,
                    double lineSteps, double segmentStart, double segmentEnd);

}  // namespace MotionProfile

#endif
