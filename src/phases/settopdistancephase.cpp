#include "settopdistancephase.h"
#include "commandhandlingphase.h"
SetTopDistancePhase::SetTopDistancePhase(PhaseManager* manager, Movement* movement, Pen* pen) : CommandHandlingPhase(movement) {
    this->manager = manager;
    this->movement = movement;
    this->pen = pen;
}

void SetTopDistancePhase::setTopDistance(AsyncWebServerRequest *request) {
    double value;
    if (!numberParam(request, "distance", value)) return;
    int distance = int(value);
    Serial.println("Setting distance");
    movement->setTopDistance(distance);
    // Distance, belts, home, then the drawing: homing never waits for the upload.
    manager->setPhase(PhaseManager::RetractBelts);
    manager->respondWithState(request);
}

void SetTopDistancePhase::setPulleyDiameter(AsyncWebServerRequest *request) {
    double diameter;
    if (!numberParam(request, "diameter", diameter)) return;
    Serial.println("Setting pulley diameter to " + String(diameter));
    movement->setPulleyDiameter(diameter);
    request->send(200, "text/plain", "OK");
}

void SetTopDistancePhase::setServo(AsyncWebServerRequest *request) {
    double angle;
    if (!numberParam(request, "angle", angle)) return;
    pen->setRawValue(constrain(int(angle), 0, 180));   // the range of the servo
    request->send(200, "text/plain", "OK");
}

void SetTopDistancePhase::estepsCalibration(AsyncWebServerRequest* request) {
    double value;
    if (!numberParam(request, "distance", value)) return;
    int distanceMm = int(value);
    Serial.println("Extending " + String(distanceMm) + "mm");
    movement->extendBelts(distanceMm);
    request->send(200, "text/plain", "OK");
}

const char* SetTopDistancePhase::getName() {
    return "SetTopDistance";
}