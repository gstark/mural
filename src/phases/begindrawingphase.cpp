#include "begindrawingphase.h"
#include "motionprofile.h"
#include "commandheader.h"
#include "debuglog.h"
#include "tasks/interpolatingmovementtask.h"
#include "commandstore.h"
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <stdexcept>

namespace {
bool parseFiniteParam(AsyncWebServerRequest *request, const char *name, double &out) {
    if (!request->hasParam(name, true)) return false;
    String raw = request->getParam(name, true)->value();
    raw.trim();
    if (raw.isEmpty()) return false;
    char *end = nullptr;
    double value = std::strtod(raw.c_str(), &end);
    if (end == raw.c_str() || *end != '\0' || !std::isfinite(value)) return false;
    out = value;
    return true;
}
}

BeginDrawingPhase::BeginDrawingPhase(PhaseManager* manager, Runner* runner, Movement* movement, Pen* pen) {
    this->manager = manager;
    this->runner = runner;
    this->movement = movement;
    this->pen = pen;
}

bool BeginDrawingPhase::isTracing() const {
    return tracing.load(std::memory_order_acquire);
}

void BeginDrawingPhase::finishTrace() {
    delete traceTask;
    traceTask = nullptr;
    traceIndex = 0;
    traceCount = 0;
    movement->setVerbose(true);
    tracing.store(false, std::memory_order_release);
    dlog("Trace frame finished");
}

void BeginDrawingPhase::run(AsyncWebServerRequest *request) {
    if (isTracing()) {
        request->send(409, "text/plain", "Wait until the frame trace finishes");
        return;
    }
    int speed = 650;
    if (request->hasParam("speed", true)) {
        speed = request->getParam("speed", true)->value().toInt();
        // The motors run at most moveSpeedSteps, so a higher speed would give a wrong ramp.
        speed = max(300, min(moveSpeedSteps, speed));
    }
    // Optional load speed limit for this drawing; a parameter that is not given keeps its default.
    MotionProfile::LoadLimit limit;
    parseFiniteParam(request, "freeLoad", limit.freeLoad);
    parseFiniteParam(request, "fullLoad", limit.fullLoad);
    parseFiniteParam(request, "loadedSpeed", limit.loadedSpeed);
    if (!limit.isValid()) {
        request->send(400, "text/plain",
                      "Load limit needs 0 < freeLoad < fullLoad and 0 < loadedSpeed <= " + String(limit.freeSpeed, 0));
        return;
    }
    // Optional ramp limits for this drawing.
    MotionProfile::RampLimits ramp;
    parseFiniteParam(request, "startSpeed", ramp.startSpeed);
    parseFiniteParam(request, "acceleration", ramp.acceleration);
    if (!ramp.isValid()) {
        request->send(400, "text/plain",
                      "Ramp limits need 0 < startSpeed <= " + String(MotionProfile::MAX_START_SPEED, 0) +
                      " and 0 < acceleration <= " + String(MotionProfile::MAX_ACCELERATION, 0));
        return;
    }
    // Optional limits for zig-zag motion.
    MotionProfile::LoadRamp loadRamp;
    parseFiniteParam(request, "lightLoad", loadRamp.lightLoad);
    parseFiniteParam(request, "heavyLoad", loadRamp.heavyLoad);
    parseFiniteParam(request, "lightStartSpeed", loadRamp.startSpeed);
    parseFiniteParam(request, "lightAcceleration", loadRamp.acceleration);
    parseFiniteParam(request, "heavyStartSpeed", loadRamp.heavyStartSpeed);
    parseFiniteParam(request, "heavyAcceleration", loadRamp.heavyAcceleration);
    parseFiniteParam(request, "heavySpeed", loadRamp.heavySpeed);
    parseFiniteParam(request, "longLine", loadRamp.longLine);
    if (!loadRamp.isValid()) {
        request->send(400, "text/plain",
                      "Load ramp needs 0 < lightLoad < heavyLoad, heavySpeed > 0, longLine > 0, light and heavy "
                      "start speeds from 0 to " + String(MotionProfile::MAX_START_SPEED, 0) +
                      " and accelerations from 0 to " + String(MotionProfile::MAX_ACCELERATION, 0));
        return;
    }
    movement->setLoadLimit(limit);
    dlog("Load limit: free load %.2f, full load %.2f, %.0f..%.0f steps/s", limit.freeLoad, limit.fullLoad,
         limit.freeSpeed, limit.loadedSpeed);
    // The web server stays on, so the page can show the drawing. From here the server reports and
    // takes pause, resume and stop: main.cpp refuses every other request while the runner runs.
    uint32_t id = 0;
    try {
        id = runner->start(speed, ramp, loadRamp);
    } catch (const std::exception &e) {
        request->send(400, "text/plain", String("Cannot start the drawing: ") + e.what());
        return;
    }
    char body[32];
    snprintf(body, sizeof(body), "{\"id\":%lu}", (unsigned long)id);
    request->send(200, "application/json", body);
}

void BeginDrawingPhase::traceFrame(AsyncWebServerRequest *request) {
    if (runner->isRunning() || isTracing() || movement->isMoving() || pen->isMoving()) {
        request->send(409, "text/plain", "Mural is busy");
        return;
    }

    double width = 0;
    Movement::Point home;
    try {
        // Throws if top distance is not set, not homed, or motors are moving.
        movement->getCoordinates();
        width = movement->getWidth();
        home = movement->getHomeCoordinates();
    } catch (const std::exception &e) {
        request->send(400, "text/plain", String("Cannot trace frame: ") + e.what());
        return;
    }

    double minX = 0, minY = 0, maxX = width, maxY = 0;
    const bool hasAnyBound = request->hasParam("minX", true) || request->hasParam("minY", true) ||
                             request->hasParam("maxX", true) || request->hasParam("maxY", true);
    if (hasAnyBound) {
        if (!parseFiniteParam(request, "minX", minX) ||
            !parseFiniteParam(request, "minY", minY) ||
            !parseFiniteParam(request, "maxX", maxX) ||
            !parseFiniteParam(request, "maxY", maxY)) {
            request->send(400, "text/plain", "Invalid frame bounds");
            return;
        }
        // Tolerate tiny floating-point overshoot from the worker and clamp to the safe width.
        if (minX < -0.5 || minY < 0 || minX > maxX || minY > maxY || maxX > width + 1.0 || maxY > 100000.0) {
            request->send(400, "text/plain", "Frame bounds out of range");
            return;
        }
        minX = std::max(0.0, minX);
        maxX = std::min(width, maxX);
    } else {
        // Fallback after a reload when the UI no longer holds the command list: trace the
        // safe width by the height declared in the /commands header.
        CommandHeader header;
        String error;
        if (!CommandStore::readHeader(header, error)) {
            request->send(400, "text/plain", "Cannot trace frame: " + error);
            return;
        }
        maxY = header.height;
    }

    if (!pen->requestSlowUp()) {
        request->send(409, "text/plain", "Cannot lift pen: calibrate pen first");
        return;
    }

    traceCount = 0;
    auto addWaypoint = [this](Movement::Point pt) {
        if (traceCount > 0 &&
            traceWaypoints[traceCount - 1].x == pt.x &&
            traceWaypoints[traceCount - 1].y == pt.y) {
            return;
        }
        traceWaypoints[traceCount++] = pt;
    };
    addWaypoint(Movement::Point(minX, minY));
    addWaypoint(Movement::Point(maxX, minY));
    addWaypoint(Movement::Point(maxX, maxY));
    addWaypoint(Movement::Point(minX, maxY));
    addWaypoint(Movement::Point(minX, minY));
    addWaypoint(home);
    traceIndex = 0;
    traceTask = nullptr;
    traceStopRequested.store(false, std::memory_order_release);

    dlog("Trace frame (%.1f, %.1f) -> (%.1f, %.1f)", minX, minY, maxX, maxY);
    tracing.store(true, std::memory_order_release);
    manager->respondWithState(request);
}

void BeginDrawingPhase::stopTrace(AsyncWebServerRequest *request) {
    if (!isTracing()) {
        request->send(409, "text/plain", "No frame trace runs");
        return;
    }
    traceStopRequested.store(true, std::memory_order_release);
    manager->respondWithState(request);
}

void IRAM_ATTR BeginDrawingPhase::loopPhase() {
    if (!tracing.load(std::memory_order_acquire)) {
        return;
    }
    if (pen->isMoving()) {
        return;
    }
    // A stop acts between two segments of at most 1 mm. The last waypoint is home: the trace
    // ends the current leg at the stopping distance and then goes there.
    if (traceStopRequested.load(std::memory_order_acquire) && !movement->isMoving()) {
        traceStopRequested.store(false, std::memory_order_release);
        const int homeIndex = traceCount - 1;
        if (traceIndex < homeIndex) {
            dlog("Trace frame stopped, going home");
            if (traceTask != nullptr) {
                traceTask->stopSoon();
                traceIndex = homeIndex - 1;   // the next leg after this one is home
            } else {
                traceIndex = homeIndex;
            }
        }
    }
    if (traceTask == nullptr) {
        if (traceIndex >= traceCount) {
            finishTrace();
            return;
        }
        if (traceIndex == 0) {
            movement->setVerbose(false);
        }
        try {
            // Each waypoint is a corner of the frame: every leg starts and ends slowly.
            traceTask = new InterpolatingMovementTask(movement, traceWaypoints[traceIndex], moveSpeedSteps,
                                                      MotionProfile::START_SPEED, MotionProfile::START_SPEED);
            traceTask->startRunning();
        } catch (const std::exception &e) {
            dlog("Trace frame failed: %s", e.what());
            finishTrace();
        }
        return;
    }

    try {
        if (traceTask->isDone()) {
            delete traceTask;
            traceTask = nullptr;
            traceIndex++;
            if (traceIndex >= traceCount) {
                finishTrace();
            }
        }
    } catch (const std::exception &e) {
        dlog("Trace frame failed: %s", e.what());
        finishTrace();
    }
}

void BeginDrawingPhase::doneWithPhase(AsyncWebServerRequest *request) {
    if (isTracing()) {
        request->send(409, "text/plain", "Wait until the frame trace finishes");
        return;
    }
    manager->reset();
    manager->respondWithState(request);
}

const char* BeginDrawingPhase::getName() {
    return "BeginDrawing";
}