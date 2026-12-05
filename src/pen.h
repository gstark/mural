#ifndef Pen_h
#define Pen_h
#include <ESP32Servo.h>
#include "board.h"
const int RETRACT_DISTANCE = 20;

#if MURAL_PEN_PUSHER
// Servo angles of the pusher. The toes are out by 6.25 * (1 + cos(angle)) mm.
constexpr int PUSHER_TRAVEL_ANGLE = 5;      // Toes 12.5 mm out: the bot is off the wall
constexpr int PUSHER_INSERT_ANGLE = 73;     // Toes 8 mm out, level with the tip of the pen
constexpr int PUSHER_DRAW_ANGLE = 175;      // Toes in: the pen is on the wall
constexpr int PUSHER_LANDING_DEGREES = 20;  // The pen lands in this range around the insert angle
constexpr int PUSHER_FAST_DEG_PER_SEC = 500;
constexpr int PUSHER_LANDING_DEG_PER_SEC = 60;
constexpr int PUSHER_SETTLE_MS = 150;
#endif

class Pen {
    private:
    Servo *servo;
#if MURAL_PEN_PUSHER
    int currentPosition = PUSHER_TRAVEL_ANGLE;
    void moveTo(int angle, int degPerSec);
#else
    int penDistance = -1;
    int slowSpeedDegPerSec = 90;
    int currentPosition = 90;
#endif
    public:
    Pen();
    void setRawValue(int rawValue);
#if MURAL_PEN_PUSHER
    void toInsert();
#else
    void setPenDistance(int value);
#endif
    void slowUp();
    void slowDown();
    bool isDown();
};
#endif
