#include "debuglog.h"
#include "runner.h"
#include "commandheader.h"
#include "tasks/movementtask.h"
#include "tasks/interpolatingmovementtask.h"
#include "tasks/pentask.h"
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
    lastExitSpeed = limits.startSpeed;
}

uint32_t Runner::start(int speed, const MotionProfile::RampLimits &limits) {
    this->speed = speed;
    this->limits = limits;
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
    stopped = false;
    return id;
}

void Runner::showCommand(const char *text) {
    if (text != commandText) strlcpy(commandText, text, sizeof(commandText));
    display->showDrawing(getProgress(), commandText);
}

Task *Runner::homeTask() {
    return new InterpolatingMovementTask(movement, movement->getHomeCoordinates(), speed,
                                         limits.startSpeed, limits.startSpeed, limits);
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
        } else {
            snprintf(text, sizeof(text), "Command %lu\nMove X%.1f Y%.1f", number, cmd.x, cmd.y);
        }
        showCommand(text);
        if (cmd.type == ParsedCommand::Pen)
        {
            lastExitSpeed = limits.startSpeed;
            return new PenTask(cmd.penUp, pen);
        }
        // The motors stand at the end of the last line, so this line starts here.
        const Movement::Point from = movement->getCoordinates();
        targetPosition = Movement::Point(cmd.x, cmd.y);
        // Full speed through a straight join, startSpeed at a corner, a pen move or the end.
        double exitSpeed = limits.startSpeed;
        const ParsedCommand *next = peekCommand();
        if (next != nullptr && next->type == ParsedCommand::Move) {
            exitSpeed = MotionProfile::junctionSpeed(speed, cmd.x - from.x, cmd.y - from.y,
                                                     next->x - cmd.x, next->y - cmd.y, limits.startSpeed);
        }
        const double entrySpeed = lastExitSpeed;
        lastExitSpeed = exitSpeed;
        return new InterpolatingMovementTask(movement, targetPosition, speed, entrySpeed, exitSpeed, limits);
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

void Runner::run()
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
                // The motors stopped in the middle of a line: ramp up again from a stop.
                if (currentTask->name() == InterpolatingMovementTask::NAME) {
                    static_cast<InterpolatingMovementTask *>(currentTask)->restartFromStop();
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
            if (currentTask->name() == InterpolatingMovementTask::NAME && !returningHome) {
                auto distanceCovered = Movement::distanceBetweenPoints(startPosition, targetPosition);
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
