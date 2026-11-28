#include "debuglog.h"
#include "runner.h"
#include "tasks/movementtask.h"
#include "tasks/interpolatingmovementtask.h"
#include "tasks/pentask.h"
#include "pen.h"
#include "display.h"
#include "SD.h"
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
    openedFile = SD.open("/commands");
    if (!openedFile || !openedFile.available()) {
        Serial.println("Failed to open file");
        if (openedFile) openedFile.close();
        throw std::invalid_argument("No File");
    }

    // readStringUntil() removes the '\n'. toDouble() ignores a '\r' at the end.
    auto line = openedFile.readStringUntil('\n');
    if (line.charAt(0) == 'd') {
        totalDistance = line.substring(1).toDouble();
        if (!std::isfinite(totalDistance) || totalDistance < 0) {
            openedFile.close();
            throw std::invalid_argument("bad distance");
        }
    } else {
        Serial.println("Bad file - no distance");
        openedFile.close();
        throw std::invalid_argument("bad file");
    }

    auto heightLine = openedFile.readStringUntil('\n');
    if (heightLine.charAt(0) == 'h') {
        height = heightLine.substring(1).toDouble();
        if (!std::isfinite(height) || height < 0 || height > 100000) {
            openedFile.close();
            throw std::invalid_argument("bad height");
        }
    } else {
        Serial.println("Bad file - no height");
        openedFile.close();
        throw std::invalid_argument("bad file");
    }

    Serial.println("Total distance to travel: " + String(totalDistance));

    distanceSoFar = 0;
    progress = -1; // so 0% appears right away
}

uint32_t Runner::start(int speed) {
    this->speed = speed;
    initTaskProvider();
    uint32_t id = nextDrawingId + 1;
    if (id == 0) id = 1;
    nextDrawingId = id;
    drawingId = id;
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
    dlog("Drawing %lu started at %d steps/s", (unsigned long)id, speed);
    stopped = false;
    return id;
}

Task *Runner::homeTask() {
    return new InterpolatingMovementTask(movement, movement->getHomeCoordinates(), speed);
}

Task *Runner::getNextTask()
{
    if (returningHome) {
        return NULL;
    }
    if (openedFile.available())
    {
        auto line = openedFile.readStringUntil('\n');
        if (line.charAt(0) == 'p')
        {
            return new PenTask(line.charAt(1) != '1', pen);
        }
        auto x = line.substring(0, line.indexOf(" ")).toDouble();
        auto y = line.substring(line.indexOf(" ") + 1).toDouble();
        targetPosition = Movement::Point(x, y);
        return new InterpolatingMovementTask(movement, targetPosition, speed);
    }
    // All commands are done: lift the pen and go home.
    openedFile.close();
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
    openedFile.close();
    returningHome = true;
    dlog("Drawing stopped at %d%%%s%s", getProgress(), error.isEmpty() ? "" : ": ", error.c_str());
    // A failed move home throws after currentTask is set, and the catch in run() deletes it.
    currentTask = homeTask();
    currentTask->startRunning();
}

void Runner::finish(bool atHome) {
    delete currentTask;
    currentTask = NULL;
    openedFile.close();
    returningHome = false;
    paused = false;
    lastAtHome = atHome;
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
                return;
            }
            if (paused && !pauseRequested) {
                paused = false;
                if (penDownBeforePause) pen->slowDown();
                dlog("Drawing resumed");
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
                    dlog("Drawing progress: %d%%", newProgress);
                    progress = newProgress;
                    display->showDrawing(progress);
                }
            }
            delete currentTask;
            currentTask = NULL;
            currentTask = getNextTask();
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
