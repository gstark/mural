#include "pencalibrationphase.h"
#include "commandstore.h"

PenCalibrationPhase::PenCalibrationPhase(PhaseManager* manager, Pen* pen, Movement* movement, Display* display) {
    this->manager = manager;
    this->pen = pen;
    this->movement = movement;
    this->display = display;
}

constexpr double PEN_CAL_STEP_MM = 100.0;

void handlePenMove(AsyncWebServerRequest *request, PhaseManager *manager, Pen *pen, Movement *movement,
                   Display *display) {
    String command = request->arg("command");
    if (command != "raise" && command != "lower" && command != "home" && command != "corner") {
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
        request->send(409, "text/plain", "Press Pen up before Mural moves");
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

void PenCalibrationPhase::setServo(AsyncWebServerRequest *request) {
    double angle;
    if (!numberParam(request, "angle", angle)) return;
    pen->setRawValue(constrain(int(angle), 0, 180));   // the range of the servo
    request->send(200, "text/plain", "OK");
}

bool savePen(AsyncWebServerRequest *request, Pen *pen) {
#if defined(PEN_HORN_LIFT)
    // The pen-down angle follows from the stop. The saved value only records that the pen is set.
    if (pen->getStop() < 0) {
        request->send(409, "text/plain", "Find the stop of the pen holder first");
        return false;
    }
    pen->setPenDistance(pen->getStop());
#else
    double angle;
    if (!numberParam(request, "angle", angle)) return false;
    pen->setPenDistance(constrain(int(angle), 0, 180));
#endif
    pen->requestSlowUp();
    return true;
}

void PenCalibrationPhase::setPenDistance(AsyncWebServerRequest *request) {
    if (!savePen(request, pen)) return;
    manager->setPhase(PhaseManager::BeginDrawing);
    manager->respondWithState(request);
}

const char* PenCalibrationPhase::getName() {
    return "PenCalibration";
}
