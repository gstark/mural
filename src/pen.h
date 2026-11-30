#ifndef Pen_h
#define Pen_h
#include <ESP32Servo.h>
#include <Preferences.h>
#include <atomic>
#include "pins.h"
const int RETRACT_DISTANCE = 20;

// Two pen mechanisms:
//
// Gear and rack (main build). The servo angle is the pen position: 90 is pen up, and the user
// finds the pen-down angle with a slider (penDistance).
//
// Horn lift (PEN_HORN_LIFT, variants/mks-dlc32-v2.1). The arm of the servo horn turns in a slot of
// the pen holder. The lowest position of the holder is a stop, and the last 1.5 mm above it are
// inside the cone seat of the pen guide. The servo must stay out of that zone: on the test rig the
// arm could not lift the holder again after it pushed it down there. So the user finds the stop
// angle one time, and every position is a fixed number of degrees above the stop. The numbers
// come from pen_lift.py: a run of enclosure.py writes them to check/report.txt. After a move the
// servo gets no pulses, so it does not hum or heat. Two exceptions hold the position: load, and
// the moves of a drawing until it ends.
class Pen {
    private:
    struct PendingMove {
        bool active = false;
        bool settling = false;
        int startDegree = 0;
        int targetDegree = 0;
        unsigned long startMs = 0;
        unsigned long lastStepMs = 0;
        unsigned long settleStartMs = 0;
        bool hasStepped = false;
#if defined(PEN_HORN_LIFT)
        bool holdAfter = false;
#endif
    };
    Servo *servo;
    std::atomic<int> penDistance{-1};
    int slowSpeedDegPerSec = 90;
    std::atomic<int> currentPosition{90};
    Preferences preferences;
    PendingMove pending;
    std::atomic<bool> movePending{false};
    void writeServoLocked(int rawValue);
    void cancelPendingLocked();
    void startAsyncMoveLocked(int target, bool holdAfter);
    public:
    Pen();
    void setRawValue(int rawValue);
    void setPenDistance(int value);    // Also saves it, so the UI can offer it after a restart.
    int getSavedPenDistance();         // -1 when none was ever set.
    void slowUp();                     // Blocking move for the drawing runner in loop().
    void slowDown();                   // Blocking move for the drawing runner in loop().
    bool requestSlowUp();              // Queues a slow move up for update() in loop().
    bool isDown();
    // True when Mural can move without a mark: horn lift at pen up, gear and rack not at pen down.
    bool isClear();
    bool isMoving();                   // True while a move from a web handler runs.
    void update();                     // Call from loop(): steps queued moves and releases idle pulses.
    void releaseHold();                // Horn lift: lets idle() stop the pulses held by slowUp()/slowDown().
#if defined(PEN_HORN_LIFT)
    enum Position { Up, Load, Down, Fit };   // Fit: a fixed angle to push the horn on, needs no stop
    int jog(int deltaDegrees);         // Moves by a few degrees with no limit, to find the stop. Returns the angle.
    void setStopHere();                // The holder is at its stop now. Saved.
    int getStop();                     // Servo angle of the stop, -1 when not set.
    int getAngle();
    // Blocking move. False when the stop is not set (Fit always works). hold: keep the pulses on
    // after the move, until the next move or releaseHold().
    bool moveTo(Position position, bool hold = false);
    int requestMoveTo(Position position);   // Queues a move for loop(). Returns the target angle, or -1 if no stop.
    private:
    std::atomic<int> stopAngle{-1};
    unsigned long lastWriteMs = 0;
    std::atomic<bool> pulsesOn{false};
    std::atomic<bool> holdPulses{false};  // keep the pulses on after the move (load position)
    int angleOf(int stop, Position position);
    void idle();                       // Stops the servo pulses after a move.
#endif
};
#endif
