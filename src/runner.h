#ifndef Runner_h
#define Runner_h
#include "movement.h"
#include "tasks/task.h"
#include "pen.h"
#include "display.h"
#include "commandheader.h"
#include <memory>
#include <atomic>
#include <cstdint>
#include <functional>
class Runner {
    private:
    Movement *movement;
    Pen *pen;
    Display *display;
    void initTaskProvider();
    Task* getNextTask();
    Task* homeTask();
    // One command of lookahead, so a line knows if the next one goes on straight or turns.
    bool readCommand(ParsedCommand &out);   // false at the end of the commands
    const ParsedCommand *peekCommand();     // nullptr at the end; the next readCommand() returns it
    bool havePeeked = false;
    ParsedCommand peeked;
    double lastExitSpeed;                   // the speed at the end of the last line [steps/s]; 0 after a stop
    // Each line gets the limits of the larger belt load at its two ends.
    MotionProfile::LineLimits lineLimits(double loadA, double loadB, double net) const;
    MotionProfile::LineLimits curveLimits(double load) const;
    double lastLineX = 0;                   // the last line as a vector [mm]; (0, 0) after a stop
    double lastLineY = 0;
    double positionLoad = 0;                // the belt load where the motors stand
    bool havePeekedLoad = false;            // peekedLoad is the belt load at the target of `peeked`
    double peekedLoad = 0;
    unsigned long maxNextTaskMicros = 0;    // the slowest getNextTask() since the last progress log
    void goHome();
    void finish(bool atHome);
    Task* currentTask;
    std::atomic<bool> stopped{true};
    // Seeded randomly at boot and incremented on each start(), skipping 0, so a page from before
    // a restart or from an earlier drawing cannot match a newer one.
    uint32_t nextDrawingId = 0;
    std::atomic<uint32_t> drawingId{0};
    std::atomic<uint32_t> commandIndex{0};
    std::unique_ptr<Stream> commands;   // the /commands file while a drawing runs
    double totalDistance;
    double height = 0;
    double distanceSoFar;
    Movement::Point startPosition;
    Movement::Point targetPosition;
    int progress;
    int speed;
    MotionProfile::RampLimits limits;       // the ramp limits at a heavy belt load
    MotionProfile::LoadRamp loadRamp;       // faster limits for zig-zag motion
    // What the OLED shows below the progress bar: the command that Mural does now.
    char commandText[32] = "";
    void showCommand(const char *text);
    // The web server sets these, and run() acts on them between two moves.
    std::atomic<bool> pauseRequested{false};
    std::atomic<bool> stopRequested{false};
    bool paused = false;
    bool penDownBeforePause = false;
    bool returningHome = false;   // the commands are done or stopped, and Mural moves to its home position
    bool stoppedEarly = false;
    String error;
    // The result of the last drawing, for /getState. A page that missed the 'done' event reads it there.
    std::atomic<bool> hasResult{false};
    bool lastAtHome = true;
    public:
    Runner(Movement *movement, Pen *pen, Display *display);
    // Reads the header of /commands and assigns a new drawing ID. Throws std::invalid_argument for
    // a missing or bad file. run() makes the first move, so the motors only start from loop().
    uint32_t start(int speed, const MotionProfile::RampLimits &limits = MotionProfile::RampLimits(),
                   const MotionProfile::LoadRamp &loadRamp = MotionProfile::LoadRamp());
    void run();
    void pause() { pauseRequested = true; }
    void resume() { pauseRequested = false; }
    void stop() { stopRequested = true; }
    // For the status that the web page shows. They read memory only.
    bool isRunning() { return !stopped; }
    bool isPaused() { return paused; }
    bool isReturningHome() { return returningHome; }
    uint32_t getDrawingId() { return drawingId; }
    uint32_t getCommandIndex() { return commandIndex; }
    int getProgress() { return progress < 0 ? 0 : progress; }   // percent of the travel
    double getHeight() { return height; }                       // height of the drawing in mm, from the file
    // Set before beforeIdle runs, so a /getState in the phase after BeginDrawing always has it.
    bool hasLastResult() { return hasResult; }
    bool lastStoppedEarly() { return stoppedEarly; }
    bool lastReachedHome() { return lastAtHome; }
    const String &lastError() { return error; }
    // At the end, from loop(). beforeIdle runs while isRunning() is still true, so the web server
    // still refuses other requests: it moves the phase on. onFinished runs after isRunning() is
    // false: it tells the pages. stoppedEarly: the drawing did not finish, because of stop() or an
    // error. atHome: false when the move home failed. error: why a move failed; empty when every
    // move worked, after a finish or a stop.
    std::function<void()> beforeIdle;
    std::function<void(uint32_t id, bool stoppedEarly, bool atHome, const String &error)> onFinished;
};
#endif
