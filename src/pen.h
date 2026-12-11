#ifndef Pen_h
#define Pen_h
#include <ESP32Servo.h>
#include <Preferences.h>
#include <atomic>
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

// Two pen mechanisms:
//
// Pusher pen (MURAL_PEN_PUSHER == 1, MKS DLC32). The pen is fixed in the bottom and the servo
// pushes two toes through the plate to lift the bot off the wall. No calibration is needed.
//
// Gear and rack (MURAL_PEN_PUSHER == 0, FluidNC). The servo angle is the pen position: 90 is pen
// up, and the user finds the pen-down angle with a slider (penDistance).
class Pen {
    private:
    struct MoveSegment {
        int targetDegree;
        int speedDegPerSec;
    };
    struct PendingMove {
        bool active = false;
        bool settling = false;
        int startDegree = 0;
        MoveSegment segments[3] = {};
        int segmentCount = 0;
        int segmentIndex = 0;
        unsigned long settleMs = 200;
        unsigned long startMs = 0;
        unsigned long lastStepMs = 0;
        unsigned long settleStartMs = 0;
        bool hasStepped = false;
    };
    Servo *servo;
    PendingMove pending;
    std::atomic<bool> movePending{false};
    void writeServoLocked(int rawValue);
    void cancelPendingLocked();
    void startAsyncMoveLocked(int target, int speedDegPerSec, unsigned long settleMs);
    void startAsyncSegmentsLocked(const MoveSegment* segments, int count, unsigned long settleMs);
#if MURAL_PEN_PUSHER
    std::atomic<int> currentPosition{PUSHER_TRAVEL_ANGLE};
    void moveTo(int angle, int degPerSec);
#else
    std::atomic<int> penDistance{-1};
    int slowSpeedDegPerSec = 90;
    std::atomic<int> currentPosition{90};
    Preferences preferences;
#endif

    public:
    Pen();
    void setRawValue(int rawValue);
#if MURAL_PEN_PUSHER
    enum Position { Up, Insert, Down };
    void toInsert();
    bool requestToInsert();
    int requestMoveTo(Position position);
    int getAngle() { return currentPosition.load(); }
#else
    void setPenDistance(int value);
#endif
    int getSavedPenDistance();         // -1 when none was ever set (or pusher pen).
    void slowUp();                     // Blocking move for the drawing runner in loop().
    void slowDown();                   // Blocking move for the drawing runner in loop().
    bool requestSlowUp();              // Queues a slow move up for update() in loop().
    bool requestSlowDown();            // Queues a slow move down for update() in loop().
    bool isDown();
    // True when Mural can move without a mark (pen is not down on the wall).
    bool isClear();
    bool isMoving();                   // True while a move from a web handler runs.
    void update();                     // Call from loop(): steps queued moves.
    void releaseHold();
};
#endif
