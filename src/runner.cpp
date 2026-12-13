#include "debuglog.h"
#include "runner.h"
#include "commandheader.h"
#include "tasks/movementtask.h"
#include "tasks/interpolatingmovementtask.h"
#include "tasks/curvemovementtask.h"
#include "tasks/pentask.h"
#include "cubiccurve.h"
#include "pen.h"
#include "display.h"
#include "commandstore.h"
#include "motionprofile.h"
#include <esp_system.h>
#include <stdexcept>
#include <cmath>
#include <algorithm>
using namespace std;

Runner::Runner(Movement *movement, Pen *pen, Display *display) {
    currentTask = NULL;
    this->movement = movement;
    this->pen = pen;
    this->display = display;
    nextDrawingId = esp_random();
}

void Runner::initTaskProvider() {
    startPosition = movement->getCoordinates();   // throws while the motors move
    commands = CommandStore::open();
    if (!commands) {
        Serial.println("Failed to open file");
        throw std::invalid_argument("No File");
    }

    // readStringUntil() removes the '\n'. parseCommandHeader() ignores a trailing '\r'.
    auto line = commands->readStringUntil('\n');
    auto heightLine = commands->readStringUntil('\n');
    try {
        const CommandHeader header = parseCommandHeader(line.c_str(), heightLine.c_str());
        totalDistance = header.totalDistance;
        height = header.height;
    } catch (const std::invalid_argument &) {
        commands.reset();
        throw;
    }

    Serial.println("Total distance to travel: " + String(totalDistance));

    distanceSoFar = 0;
    progress = -1; // so 0% appears right away
    havePeeked = false;
    havePeekedLoad = false;
    lastExitSpeed = 0;
    lastLineX = 0;
    lastLineY = 0;
    positionLoad = movement->getMaxBeltLoad(startPosition.x, startPosition.y);
}

MotionProfile::LineLimits Runner::lineLimits(double loadA, double loadB, double net) const {
    return loadRamp.limitsAt(std::max(loadA, loadB), speed, limits, net);
}

MotionProfile::LineLimits Runner::curveLimits(double load) const {
    return loadRamp.curveLimitsAt(load, speed, limits);
}

uint32_t Runner::start(int speed, const MotionProfile::RampLimits &limits, const MotionProfile::LoadRamp &loadRamp) {
    this->speed = speed;
    this->limits = limits;
    this->loadRamp = loadRamp;
    initTaskProvider();
    uint32_t id = nextDrawingId + 1;
    if (id == 0) id = 1;
    nextDrawingId = id;
    drawingId = id;
    commandIndex = 0;
    pauseRequested = false;
    stopRequested = false;
    paused = false;
    returningHome = false;
    stoppedEarly = false;
    error = "";
    hasResult = false;
    lastAtHome = true;
    currentTask = NULL;
    movement->setVerbose(false);   // one log line per segment would slow the stepping
    movement->takeStepTiming();    // count only the moves of this drawing
    maxNextTaskMicros = 0;
    dlog("Drawing %lu started at %d steps/s, start speed %.0f steps/s, acceleration %.0f steps/s^2",
         (unsigned long)id, speed, limits.startSpeed, limits.acceleration);
    dlog("Load ramp: caps %.0f steps/s and %.0f steps/s^2 up to load %.2f, %.0f and %.0f from load %.2f; net motion at most %.0f steps/s; long line %.0f mm",
         loadRamp.startSpeed, loadRamp.acceleration, loadRamp.lightLoad, loadRamp.heavyStartSpeed,
         loadRamp.heavyAcceleration, loadRamp.heavyLoad, loadRamp.heavySpeed, loadRamp.longLine);
    stopped = false;
    return id;
}

void Runner::showCommand(const char *text) {
    if (text != commandText) strlcpy(commandText, text, sizeof(commandText));
    display->showDrawing(getProgress(), commandText);
}

Task *Runner::homeTask() {
    // A stop or an error can end a line early, so take the load from where the motors stand.
    const Movement::Point from = movement->getCoordinates();
    const Movement::Point home = movement->getHomeCoordinates();
    const MotionProfile::LineLimits line = lineLimits(movement->getMaxBeltLoad(from.x, from.y),
                                                      movement->getMaxBeltLoad(home.x, home.y), 1.0);
    return new InterpolatingMovementTask(movement, home, line.maxSpeed,
                                         line.ramp.startSpeed, line.ramp.startSpeed, line.ramp);
}

bool Runner::readCommand(ParsedCommand &out) {
    if (havePeeked) {
        out = peeked;
        havePeeked = false;
        return true;
    }
    while (commands && commands->available()) {
        auto line = commands->readStringUntil('\n');
        const ParsedCommand cmd = parseCommandLine(line.c_str());
        if (cmd.type != ParsedCommand::Empty) {
            out = cmd;
            return true;
        }
    }
    return false;
}

const ParsedCommand *Runner::peekCommand() {
    if (!havePeeked) {
        if (!readCommand(peeked)) {
            return nullptr;
        }
        havePeeked = true;
    }
    return &peeked;
}

Task *Runner::getNextTask()
{
    if (returningHome) {
        return NULL;
    }
    ParsedCommand cmd;
    if (readCommand(cmd))
    {
        // The number counts from 1. commandIndex is the number of commands that are done.
        const unsigned long number = (unsigned long)commandIndex + 1;
        char text[sizeof(commandText)];
        if (cmd.type == ParsedCommand::Pen) {
            snprintf(text, sizeof(text), "Command %lu\nPen %s", number, cmd.penUp ? "up" : "down");
        } else if (cmd.type == ParsedCommand::Curve) {
            snprintf(text, sizeof(text), "Command %lu\nCurve X%.1f Y%.1f", number, cmd.x, cmd.y);
        } else {
            snprintf(text, sizeof(text), "Command %lu\nMove X%.1f Y%.1f", number, cmd.x, cmd.y);
        }
        showCommand(text);
        if (cmd.type == ParsedCommand::Pen)
        {
            lastExitSpeed = 0;
            lastLineX = 0;
            lastLineY = 0;
            return new PenTask(cmd.penUp, pen);
        }
        // The motors stand at the end of the last move, so this command starts here.
        const Movement::Point from = movement->getCoordinates();
        targetPosition = Movement::Point(cmd.x, cmd.y);
        // The last command looked ahead to this one and has its load already.
        const double targetLoad = havePeekedLoad ? peekedLoad : movement->getMaxBeltLoad(cmd.x, cmd.y);
        havePeekedLoad = false;

        const bool isCurve = (cmd.type == ParsedCommand::Curve);
        CubicCurve::Bezier bezier{from.x, from.y, cmd.cx1, cmd.cy1, cmd.cx2, cmd.cy2, cmd.x, cmd.y};
        double cmdLoad = std::max(positionLoad, targetLoad);
        // Outgoing tangent vector (scaled to command length) for junction & netFraction checks.
        double outDirX = cmd.x - from.x;
        double outDirY = cmd.y - from.y;
        double chordX = cmd.x - from.x;
        double chordY = cmd.y - from.y;
        if (isCurve) {
            const CubicCurve::Vec2 mid = bezier.pointAt(0.5);
            cmdLoad = std::max(cmdLoad, movement->getMaxBeltLoad(mid.x, mid.y));
            const CubicCurve::Vec2 endTan = bezier.endTangent();
            const double tanLen = std::hypot(endTan.x, endTan.y);
            const double arcLen = bezier.arcLength();
            if (tanLen > 1e-9 && arcLen > 1e-9) {
                outDirX = (endTan.x / tanLen) * arcLen;
                outDirY = (endTan.y / tanLen) * arcLen;
            }
        }

        const ParsedCommand *next = peekCommand();
        const bool nextIsMotion = next != nullptr &&
                                  (next->type == ParsedCommand::Move || next->type == ParsedCommand::Curve);
        double nextInX = 0.0;
        double nextInY = 0.0;
        double nextChordX = 0.0;
        double nextChordY = 0.0;
        if (nextIsMotion) {
            nextChordX = next->x - cmd.x;
            nextChordY = next->y - cmd.y;
            if (next->type == ParsedCommand::Curve) {
                const CubicCurve::Bezier nextBez{cmd.x, cmd.y, next->cx1, next->cy1, next->cx2, next->cy2, next->x, next->y};
                const CubicCurve::Vec2 startTan = nextBez.startTangent();
                const double tanLen = std::hypot(startTan.x, startTan.y);
                const double chordLen = std::hypot(nextChordX, nextChordY);
                if (tanLen > 1e-9) {
                    const double scale = chordLen > 1e-9 ? chordLen : 1.0;
                    nextInX = (startTan.x / tanLen) * scale;
                    nextInY = (startTan.y / tanLen) * scale;
                }
            } else {
                nextInX = nextChordX;
                nextInY = nextChordY;
            }
        }

        // Smooth cubic curves keep gentle base ramp limits and curvature-limited slowing, so at
        // light belt load they can cruise up to the full requested speed without sharp impulses.
        const MotionProfile::LineLimits line = isCurve
            ? curveLimits(cmdLoad)
            : lineLimits(cmdLoad, cmdLoad,
                         MotionProfile::netFraction(lastLineX, lastLineY, chordX, chordY, nextChordX, nextChordY, loadRamp.longLine));

        // Full speed through a straight/C1 join, startSpeed at a corner, a pen move or the end.
        // A join takes the lower limits of its two commands.
        double exitSpeed = line.ramp.startSpeed;
        if (nextIsMotion) {
            peekedLoad = movement->getMaxBeltLoad(next->x, next->y);
            havePeekedLoad = true;
            const MotionProfile::LineLimits after = (next->type == ParsedCommand::Curve)
                ? curveLimits(std::max(targetLoad, peekedLoad))
                : lineLimits(targetLoad, peekedLoad,
                             MotionProfile::netFraction(chordX, chordY, nextChordX, nextChordY, chordX, chordY, loadRamp.longLine));
            exitSpeed = MotionProfile::junctionSpeed(std::min(line.maxSpeed, after.maxSpeed),
                                                     outDirX, outDirY, nextInX, nextInY,
                                                     std::min(line.ramp.startSpeed, after.ramp.startSpeed));
        }
        // After a stop, and after a corner into a line with higher limits, the command starts at its
        // own start speed.
        const double entrySpeed = std::max(lastExitSpeed, line.ramp.startSpeed);
        lastExitSpeed = exitSpeed;
        lastLineX = outDirX;
        lastLineY = outDirY;
        positionLoad = targetLoad;
        if (isCurve) {
            return new CurveMovementTask(movement, bezier, line.maxSpeed, entrySpeed, exitSpeed, line.ramp);
        }
        return new InterpolatingMovementTask(movement, targetPosition, line.maxSpeed, entrySpeed, exitSpeed, line.ramp);
    }
    // All commands are done: lift the pen and go home.
    showCommand("Done\nGoing home");
    commands.reset();
    havePeeked = false;
    returningHome = true;
    if (pen->isDown()) pen->slowUp();
    return homeTask();
}

// Ends the drawing early: lifts the pen and goes home from where Mural is. Call it only when the
// motors do not move.
void Runner::goHome() {
    stoppedEarly = true;
    paused = false;
    pauseRequested = false;
    if (pen->isDown()) pen->slowUp();
    delete currentTask;
    currentTask = NULL;
    commands.reset();
    havePeeked = false;
    returningHome = true;
    dlog("Drawing stopped at %d%%%s%s", getProgress(), error.isEmpty() ? "" : ": ", error.c_str());
    showCommand("Stopped\nGoing home");
    // A failed move home throws after currentTask is set, and the catch in run() deletes it.
    currentTask = homeTask();
    currentTask->startRunning();
}

void Runner::finish(bool atHome) {
    delete currentTask;
    currentTask = NULL;
    commands.reset();
    returningHome = false;
    paused = false;
    lastAtHome = atHome;
    pen->releaseHold();
    hasResult = true;   // last: a /getState that sees it also sees the values above
    movement->setVerbose(true);
    const uint32_t finishedId = drawingId.load();
    const bool wasStopped = stoppedEarly;
    const String finishError = error;
    dlog("Drawing %lu %s, Mural is %s", (unsigned long)finishedId, wasStopped ? "stopped" : "finished", atHome ? "at home" : "not at home");
    if (beforeIdle) beforeIdle();
    stopped = true;
    if (onFinished) onFinished(finishedId, wasStopped, atHome, finishError);
}

void IRAM_ATTR Runner::run()
{
    if (stopped)
    {
        return;
    }

    try {
        if (currentTask == NULL) {
            currentTask = getNextTask();
            currentTask->startRunning();
            return;
        }

        // Cancel any pre-planned sub-segment when a pause or stop is pending so the motors stop
        // cleanly at the end of the current <= 1 mm segment.
        if ((pauseRequested && !paused) || stopRequested) {
            movement->clearPreparedTravel();
        }

        // Pause and stop act between two moves of at most 1 mm.
        if (!movement->isMoving()) {
            if (stopRequested && !returningHome) {
                goHome();
                return;
            }
            if (pauseRequested && !paused && !returningHome) {
                paused = true;
                penDownBeforePause = pen->isDown();
                if (penDownBeforePause) pen->slowUp();
                dlog("Drawing paused at %d%%", getProgress());
                display->showDrawing(getProgress(), "Paused");
                return;
            }
            if (paused && !pauseRequested) {
                paused = false;
                // The motors stopped in the middle of a move: ramp up again from a stop.
                if (currentTask->name() == InterpolatingMovementTask::NAME) {
                    static_cast<InterpolatingMovementTask *>(currentTask)->restartFromStop();
                } else if (currentTask->name() == CurveMovementTask::NAME) {
                    static_cast<CurveMovementTask *>(currentTask)->restartFromStop();
                }
                if (penDownBeforePause) pen->slowDown();
                dlog("Drawing resumed");
                showCommand(commandText);
                return;
            }
            if (paused) {
                return;
            }
        }

        if (currentTask->isDone())
        {
            const bool isMoveTask = currentTask->name() == InterpolatingMovementTask::NAME;
            const bool isCurveTask = currentTask->name() == CurveMovementTask::NAME;
            if ((isMoveTask || isCurveTask) && !returningHome) {
                const double distanceCovered = isCurveTask
                    ? static_cast<CurveMovementTask *>(currentTask)->arcLength()
                    : Movement::distanceBetweenPoints(startPosition, targetPosition);
                distanceSoFar += distanceCovered;
                startPosition = targetPosition;
                // Clamp before the conversion: a tiny total distance gives a ratio too large for an int.
                // A NaN (a bad coordinate in the file) counts as 0.
                const double raw = totalDistance > 0 ? distanceSoFar / totalDistance : 0.0;
                const double ratio = std::isfinite(raw) ? std::min(raw, 1.0) : 0.0;
                auto newProgress = int(floor(ratio * 100));
                if (progress != newProgress) {
                    const Movement::StepTiming t = movement->takeStepTiming();
                    dlog("Drawing progress: %d%%", newProgress);
                    dlog("Step timing: %lu passes, mean gap %lu us, max %.1f ms, %lu gaps > 1 ms (%.0f ms)",
                         t.passes, t.passes ? t.gapSumMicros / t.passes : 0, t.maxGapMicros / 1000.0,
                         t.longGaps, t.longGapSumMicros / 1000.0);
                    dlog("Segment planning: %lu segments, mean %lu us, max %lu us; next command max %lu us",
                         t.plans, t.plans ? t.planSumMicros / t.plans : 0, t.maxPlanMicros, maxNextTaskMicros);
                    maxNextTaskMicros = 0;
                    progress = newProgress;
                    display->showDrawing(progress, commandText);
                }
            }
            if (!returningHome) {
                commandIndex++;
            }
            delete currentTask;
            currentTask = NULL;
            const unsigned long nextStart = micros();
            currentTask = getNextTask();
            const unsigned long nextMicros = micros() - nextStart;
            if (nextMicros > maxNextTaskMicros) maxNextTaskMicros = nextMicros;
            if (currentTask != NULL)
            {
                currentTask->startRunning();
            }
            else
            {
                finish(true);
            }
        }
    } catch (const std::exception &e) {
        // A move that Mural cannot make. Movement throws before the motors start, so the
        // position is still correct: lift the pen and go home from here.
        error = e.what();
        Serial.printf("Drawing error: %s\n", e.what());
        // goHome() marks the drawing as stopped early. A failed move home after the last command
        // leaves a finished drawing.
        if (!returningHome) {
            try {
                goHome();
                return;
            } catch (const std::exception &) {
            }
        }
        try {
            if (pen->isDown()) pen->slowUp();
        } catch (const std::exception &) {
        }
        finish(false);
    }
}
