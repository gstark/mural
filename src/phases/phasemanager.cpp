#include "phasemanager.h"
#include "SD.h"
#include "retractbeltsphase.h"
#include "settopdistancephase.h"
#include "extendtohomephase.h"
#include "pencalibrationphase.h"
#include "svgselectphase.h"
#include "begindrawingphase.h"
#include "AsyncJson.h"
#include "ArduinoJson.h"
#include <stdexcept>
#include "debuglog.h"

PhaseManager::PhaseManager(Movement* movement, Pen* pen, Runner* runner, AsyncWebServer* server, Display* display) {
    retractBeltsPhase = new RetractBeltsPhase(this, movement);
    setTopDistancePhase = new SetTopDistancePhase(this, movement, pen);
    extendToHomePhase = new ExtendToHomePhase(this, movement);
    penCalibrationPhase = new PenCalibrationPhase(this, pen, movement, display);
    svgSelectPhase = new SvgSelectPhase(this);
    beginDrawingPhase = new BeginDrawingPhase(this, runner, server);

    this->movement = movement;
    this->display = display;
    reset();
    updateFreeKb();
}

void PhaseManager::updateFreeKb() {
    size_t free = SD.totalBytes() - SD.usedBytes();
    if (SD.exists("/commands")) {
        File f = SD.open("/commands");
        if (f) { free += f.size(); f.close(); }
    }
    Serial.printf("Free bytes: %d\n", free);
    cachedFreeKb = (int)(free / 1024);
    Serial.printf("Updated free KB: %d KB\n", cachedFreeKb);
}

Phase* PhaseManager::getCurrentPhase() {
    return currentPhase;
}

void PhaseManager::setPhase(PhaseNames name) {
    switch (name) {
        case PhaseNames::RetractBelts:
            currentPhase = retractBeltsPhase;
            break;
        case PhaseNames::SetTopDistance:
            currentPhase = setTopDistancePhase;
            break;
        case PhaseNames::ExtendToHome:
            currentPhase = extendToHomePhase;
            break;
        case PhaseNames::PenCalibration:
            currentPhase = penCalibrationPhase;
            break;
        case PhaseNames::SvgSelect:
            currentPhase = svgSelectPhase;
            break;
        case PhaseNames::BeginDrawing:
            currentPhase = beginDrawingPhase;
            break;
        default:
            throw std::invalid_argument("Invalid Phase");
    }
    dlog("Phase -> %s (homed=%d, commands=%d)", currentPhase->getName(), homed, commandsReady);
}

void PhaseManager::respondWithState(AsyncWebServerRequest *request) {
    auto currentPhase = getCurrentPhase()->getName();
    auto moving = movement->isMoving();
    auto startedHoming = movement->hasStartedHoming();
    auto homePosition = movement->getHomeCoordinates();

    auto topDistance = movement->getTopDistance();
    auto safeWidth = topDistance != -1 ? movement->getWidth() : -1;

    AsyncResponseStream *response = request->beginResponseStream("application/json");
    DynamicJsonBuffer jsonBuffer;
    JsonObject &root = jsonBuffer.createObject();

    root["phase"] = currentPhase;
    root["moving"] = moving;
    root["topDistance"] = topDistance;
    root["pulleyDiameter"] = movement->getPulleyDiameter();
    root["safeWidth"] = safeWidth;
    root["safeXFraction"] = safeXFraction;
    root["safeYFraction"] = safeYFraction;
    root["homeX"] = homePosition.x;
    root["homeY"] = homePosition.y;
    root["freeKb"] = cachedFreeKb;
    root["startedHoming"] = startedHoming;
    root["homed"] = homed;

    root.printTo(*response);
    request->send(response);
}

void PhaseManager::reset() {
    homed = false;
    commandsReady = false;
    setPhase(PhaseManager::SetTopDistance);
}

bool PhaseManager::isHomed() {
    return homed;
}

void PhaseManager::setHomed() {
    homed = true;
}

bool PhaseManager::hasCommands() {
    return commandsReady;
}

void PhaseManager::setCommandsReady(bool ready) {
    commandsReady = ready;
}