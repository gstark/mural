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
    if (pen->isDown()) {
        pen->requestSlowUp();
    }
    movement->setVerbose(true);
    tracing.store(false, std::memory_order_release);
    dlog("Trace finished");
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
    auto addMove = [this](Movement::Point pt, int speed) {
        if (traceCount >= MAX_TRACE_STEPS) return;
        if (traceCount > 0 &&
            traceSteps[traceCount - 1].kind == TraceStep::Move &&
            traceSteps[traceCount - 1].point.x == pt.x &&
            traceSteps[traceCount - 1].point.y == pt.y) {
            return;
        }
        traceSteps[traceCount++] = {TraceStep::Move, pt, speed};
    };
    auto addPenUp = [this]() {
        if (traceCount < MAX_TRACE_STEPS) {
            traceSteps[traceCount++] = {TraceStep::PenUp, Movement::Point(0, 0), moveSpeedSteps};
        }
    };
    addMove(Movement::Point(minX, minY), moveSpeedSteps);
    addMove(Movement::Point(maxX, minY), moveSpeedSteps);
    addMove(Movement::Point(maxX, maxY), moveSpeedSteps);
    addMove(Movement::Point(minX, maxY), moveSpeedSteps);
    addMove(Movement::Point(minX, minY), moveSpeedSteps);
    addPenUp();
    addMove(home, moveSpeedSteps);
    traceIndex = 0;
    traceTask = nullptr;
    traceStopRequested.store(false, std::memory_order_release);

    dlog("Trace frame (%.1f, %.1f) -> (%.1f, %.1f)", minX, minY, maxX, maxY);
    tracing.store(true, std::memory_order_release);
    manager->respondWithState(request);
}

void BeginDrawingPhase::drawRegistrationMarks(AsyncWebServerRequest *request) {
    if (runner->isRunning() || isTracing() || movement->isMoving() || pen->isMoving()) {
        request->send(409, "text/plain", "Mural is busy");
        return;
    }

    double width = 0;
    Movement::Point home;
    try {
        movement->getCoordinates();
        width = movement->getWidth();
        home = movement->getHomeCoordinates();
    } catch (const std::exception &e) {
        request->send(400, "text/plain", String("Cannot draw registration marks: ") + e.what());
        return;
    }

    double minX = 0, minY = 0, maxX = 0, maxY = 0;
    if (!parseFiniteParam(request, "minX", minX) ||
        !parseFiniteParam(request, "minY", minY) ||
        !parseFiniteParam(request, "maxX", maxX) ||
        !parseFiniteParam(request, "maxY", maxY)) {
        request->send(400, "text/plain", "Invalid paper bounds");
        return;
    }
    if (minX < -0.5 || minY < 0 || minX >= maxX || minY >= maxY || maxX > width + 1.0 || maxY > 100000.0) {
        request->send(400, "text/plain", "Paper bounds out of range");
        return;
    }
    minX = std::max(0.0, minX);
    maxX = std::min(width, maxX);
    const double spanX = maxX - minX;
    const double spanY = maxY - minY;
    if (spanX < 10.0 || spanY < 10.0) {
        request->send(400, "text/plain", "Paper bounds too small for registration marks");
        return;
    }

    double markLength = 25.0;
    parseFiniteParam(request, "markLength", markLength);
    const double maxArm = std::min(spanX, spanY) / 4.0;
    markLength = std::max(5.0, std::min(markLength, maxArm));

    int drawSpeed = printSpeedSteps;
    if (request->hasParam("speed", true)) {
        drawSpeed = request->getParam("speed", true)->value().toInt();
        drawSpeed = max(300, min(printSpeedSteps, drawSpeed));
    }

    if (!pen->requestSlowUp()) {
        request->send(409, "text/plain", "Cannot use pen: calibrate pen first");
        return;
    }

    traceCount = 0;
    auto addMove = [this](double x, double y, int speed) {
        if (traceCount < MAX_TRACE_STEPS) {
            traceSteps[traceCount++] = {TraceStep::Move, Movement::Point(x, y), speed};
        }
    };
    auto addPen = [this](TraceStep::Kind kind) {
        if (traceCount < MAX_TRACE_STEPS) {
            traceSteps[traceCount++] = {kind, Movement::Point(0, 0), moveSpeedSteps};
        }
    };

    const double midX = (minX + maxX) / 2.0;
    const double midY = (minY + maxY) / 2.0;
    const double barHalf = markLength * 0.5;
    const double stem = markLength * 0.6;

    // Draw 4 inward corner L-brackets and 4 side center T-marks clockwise around the paper
    // perimeter so every stroke stays strictly inside [0, safeWidth] and y >= 0.
    // 1. Top-left corner
    addMove(minX, minY + markLength, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(minX, minY, drawSpeed);
    addMove(minX + markLength, minY, drawSpeed);
    addPen(TraceStep::PenUp);

    // 2. Top center T-mark
    addMove(midX - barHalf, minY, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(midX + barHalf, minY, drawSpeed);
    addPen(TraceStep::PenUp);
    addMove(midX, minY + stem, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(midX, minY, drawSpeed);
    addPen(TraceStep::PenUp);

    // 3. Top-right corner
    addMove(maxX - markLength, minY, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(maxX, minY, drawSpeed);
    addMove(maxX, minY + markLength, drawSpeed);
    addPen(TraceStep::PenUp);

    // 4. Right center T-mark
    addMove(maxX, midY - barHalf, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(maxX, midY + barHalf, drawSpeed);
    addPen(TraceStep::PenUp);
    addMove(maxX - stem, midY, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(maxX, midY, drawSpeed);
    addPen(TraceStep::PenUp);

    // 5. Bottom-right corner
    addMove(maxX, maxY - markLength, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(maxX, maxY, drawSpeed);
    addMove(maxX - markLength, maxY, drawSpeed);
    addPen(TraceStep::PenUp);

    // 6. Bottom center T-mark
    addMove(midX + barHalf, maxY, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(midX - barHalf, maxY, drawSpeed);
    addPen(TraceStep::PenUp);
    addMove(midX, maxY - stem, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(midX, maxY, drawSpeed);
    addPen(TraceStep::PenUp);

    // 7. Bottom-left corner
    addMove(minX + markLength, maxY, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(minX, maxY, drawSpeed);
    addMove(minX, maxY - markLength, drawSpeed);
    addPen(TraceStep::PenUp);

    // 8. Left center T-mark
    addMove(minX, midY + barHalf, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(minX, midY - barHalf, drawSpeed);
    addPen(TraceStep::PenUp);
    addMove(minX + stem, midY, moveSpeedSteps);
    addPen(TraceStep::PenDown);
    addMove(minX, midY, drawSpeed);
    addPen(TraceStep::PenUp);

    // Return home (preceded by PenUp at traceCount - 2 for safe stop handling)
    addMove(home.x, home.y, moveSpeedSteps);

    traceIndex = 0;
    traceTask = nullptr;
    traceStopRequested.store(false, std::memory_order_release);

    dlog("Draw registration marks (%.1f, %.1f) -> (%.1f, %.1f), arm %.1f mm", minX, minY, maxX, maxY, markLength);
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
    // A stop acts between two segments of at most 1 mm. The last two steps are always
    // PenUp and Move(home), so stopping lifts the pen before returning home.
    if (traceStopRequested.load(std::memory_order_acquire) && !movement->isMoving()) {
        traceStopRequested.store(false, std::memory_order_release);
        const int penUpHomeIndex = traceCount >= 2 ? traceCount - 2 : traceCount - 1;
        if (traceIndex < penUpHomeIndex) {
            dlog("Trace stopped, lifting pen and going home");
            if (traceTask != nullptr) {
                traceTask->stopSoon();
                traceIndex = penUpHomeIndex - 1;   // the next step after this leg is PenUp, then home
            } else {
                traceIndex = penUpHomeIndex;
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
        const TraceStep &step = traceSteps[traceIndex];
        if (step.kind == TraceStep::PenUp) {
            pen->requestSlowUp();
            traceIndex++;
            return;
        }
        if (step.kind == TraceStep::PenDown) {
            if (!pen->requestSlowDown()) {
                dlog("Trace failed: could not lower pen");
                finishTrace();
                return;
            }
            traceIndex++;
            return;
        }
        try {
            // Each waypoint is a corner: every leg starts and ends slowly.
            traceTask = new InterpolatingMovementTask(movement, step.point, step.speed,
                                                      MotionProfile::START_SPEED, MotionProfile::START_SPEED);
            traceTask->startRunning();
        } catch (const std::exception &e) {
            dlog("Trace failed: %s", e.what());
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