#ifndef Pen_h
#define Pen_h
#include <ESP32Servo.h>
#include <Preferences.h>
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
// servo gets no pulses, so it does not hum or heat.
class Pen {
    private:
    Servo *servo;
    int penDistance = -1;
    int slowSpeedDegPerSec = 90;
    int currentPosition = 90;
    Preferences preferences;
    public:
    Pen();
    void setRawValue(int rawValue);
    void setPenDistance(int value);    // Also saves it, so the UI can offer it after a restart.
    int getSavedPenDistance();         // -1 when none was ever set.
    void slowUp();
    void slowDown();
    bool isDown();
#if defined(PEN_HORN_LIFT)
    enum Position { Up, Load, Down, Fit };   // Fit: a fixed angle to push the horn on, needs no stop
    int jog(int deltaDegrees);         // Moves by a few degrees with no limit, to find the stop. Returns the angle.
    void setStopHere();                // The holder is at its stop now. Saved.
    int getStop();                     // Servo angle of the stop, -1 when not set.
    int getAngle();
    bool moveTo(Position position);    // False when the stop is not set (Fit always works).
    void idle();                       // Call from loop(): stops the servo pulses after a move.
    private:
    int stopAngle = -1;
    unsigned long lastWriteMs = 0;
    volatile bool pulsesOn = false;
    volatile bool holdPulses = false;  // keep the pulses on after the move (load position)
    int angleOf(Position position);
#endif
};
#endif
