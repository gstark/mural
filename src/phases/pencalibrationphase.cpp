#include "pencalibrationphase.h"
#include "commandstore.h"
#include <cmath>
#include <cstdlib>

PenCalibrationPhase::PenCalibrationPhase(PhaseManager* manager, Pen* pen, Movement* movement, Display* display) {
    this->manager = manager;
    this->pen = pen;
    this->movement = movement;
    this->display = display;
}

void PenCalibrationPhase::handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final) {
    manager->handleCommandUpload(request, filename, index, data, len, final);
}

constexpr double PEN_CAL_STEP_MM = 100.0;

void handlePenMove(AsyncWebServerRequest *request, PhaseManager *manager, Pen *pen, Movement *movement,
                   Display *display) {
    String command = request->arg("command");
    if (command != "raise" && command != "lower" && command != "home" && command != "corner" && command != "goto") {
        request->send(400, "text/plain", "Unsupported command");
        return;
    }

    if (!manager->isHomed()) {
        request->send(409, "text/plain", "Home Mural first");
        return;
    }
    if (movement->isMoving() || manager->isTracing()) {
        request->send(200, "text/plain", "0");
        return;
    }
    // A move with the pen on the wall draws a line.
    if (!pen->isClear()) {
        request->send(409, "text/plain", "Lift the pen before Mural moves");
        return;
    }

    try {
        Movement::Point current = movement->getCoordinates();
        Movement::Point target = current;
        if (command == "raise" || command == "lower") {
            target.y += (command == "raise") ? -PEN_CAL_STEP_MM : PEN_CAL_STEP_MM;
            if (target.y < 0) {
                request->send(200, "text/plain", "0");
                return;
            }
        } else if (command == "home") {
            target = movement->getHomeCoordinates();
        } else if (command == "goto") {
            if (!request->hasArg("x") || !request->hasArg("y")) {
                request->send(400, "text/plain", "goto requires x and y");
                return;
            }
            const String rawX = request->arg("x");
            const String rawY = request->arg("y");
            char *endX = nullptr;
            char *endY = nullptr;
            const double x = std::strtod(rawX.c_str(), &endX);
            const double y = std::strtod(rawY.c_str(), &endY);
            const double width = movement->getWidth();
            if (endX == rawX.c_str() || *endX != '\0' || !std::isfinite(x) ||
                endY == rawY.c_str() || *endY != '\0' || !std::isfinite(y) ||
                x < -0.5 || x > width + 0.5 || y < 0.0 || y > 5000.0) {
                request->send(400, "text/plain", "Coordinates out of safe range");
                return;
            }
            target.x = x < 0.0 ? 0.0 : (x > width ? width : x);
            target.y = y;
        } else {
            String corner = request->arg("corner");
            if (corner != "tl" && corner != "tr" && corner != "bl" && corner != "br") {
                request->send(400, "text/plain", "corner must be tl, tr, bl or br");
                return;
            }
            CommandHeader header;
            String error;
            if (!CommandStore::readHeader(header, error)) {
                request->send(400, "text/plain", "Cannot find the drawing: " + error);
                return;
            }
            // The drawing fills the safe width, from y 0 down to its height (as in traceFrame).
            target.x = corner[1] == 'l' ? 0.0 : movement->getWidth();
            target.y = corner[0] == 't' ? 0.0 : header.height;
        }

        Serial.printf("Moving pen calibration to %.1f, %.1f\n", target.x, target.y);
        auto moveTime = movement->beginLinearTravel(target.x, target.y, printSpeedSteps);
        display->showCalibration(target.x, target.y);
        request->send(200, "text/plain", String(int(ceil(moveTime)) + 1));
    } catch (...) {
        request->send(500, "text/plain", "Movement error");
    }
}

bool savePen(AsyncWebServerRequest *request, Pen *pen) {
#if MURAL_PEN_PUSHER
    // Pusher pen has no calibration: lifting the pusher finishes the step.
    (void)request;
    pen->requestSlowUp();
    return true;
#else
    double angle;
    if (!numberParam(request, "angle", angle)) return false;
    pen->setPenDistance(constrain(int(angle), 0, 180));
    pen->requestSlowUp();
    return true;
#endif
}

#if MURAL_PEN_PUSHER

// The pen has no calibration. The toes go to the level of the pen tip, and the user pushes the
// pen to the wall and tightens the screw.
void PenCalibrationPhase::enterPhase() {
    pen->requestToInsert();
}

void PenCalibrationPhase::doneWithPhase(AsyncWebServerRequest *request) {
    pen->requestSlowUp();
    manager->setPhase(PhaseManager::BeginDrawing);
    manager->respondWithState(request);
}

#else

void PenCalibrationPhase::setServo(AsyncWebServerRequest *request) {
    double angle;
    if (!numberParam(request, "angle", angle)) return;
    pen->setRawValue(constrain(int(angle), 0, 180));   // the range of the servo
    request->send(200, "text/plain", "OK");
}

void PenCalibrationPhase::setPenDistance(AsyncWebServerRequest *request) {
    if (!savePen(request, pen)) return;
    manager->setPhase(PhaseManager::BeginDrawing);
    manager->respondWithState(request);
}

#endif

const char* PenCalibrationPhase::getName() {
    return "PenCalibration";
}
