#ifndef InterpolatingMovementTask_h
#define InterpolatingMovementTask_h
#include "movement.h"
#include "task.h"
#include "motionprofile.h"
const double INCREMENT = 1;
// Moves in a straight line to target, in segments of at most INCREMENT mm. The speed follows a
// MotionProfile::Ramp at each step: the line starts at entrySpeed, ends at exitSpeed, and reaches
// at most maxSpeed between them [steps/s of the leading motor].
class InterpolatingMovementTask : public Task {
    private:
    Movement *movement;
    Movement::Point target;
    Movement::Point lineStart;   // where the ramp up starts: the start of the line, or the point of a restart
    double maxSpeed;
    double entrySpeed;
    double exitSpeed;
    MotionProfile::RampLimits limits;
    void beginSegment();
    public:
    const static char* NAME;
    InterpolatingMovementTask(Movement *movement, Movement::Point target, double maxSpeed,
                              double entrySpeed, double exitSpeed,
                              const MotionProfile::RampLimits &limits = MotionProfile::RampLimits());
    bool isDone();
    void startRunning();
    // The motors stopped in the middle of the line (a pause): ramp up again from here.
    void restartFromStop();
    const char* name() {
        return NAME;
    }
};
#endif
