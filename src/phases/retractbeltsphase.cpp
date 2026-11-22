#include "retractbeltsphase.h"
#include "commandhandlingphase.h"
#include "debuglog.h"
RetractBeltsPhase::RetractBeltsPhase(PhaseManager* manager, Movement* movement) : CommandHandlingPhase(movement) {
    this->manager = manager;
    this->movement = movement;
}

void RetractBeltsPhase::doneWithPhase(AsyncWebServerRequest *request) {
    manager->setPhase(PhaseManager::ExtendToHome);
    manager->respondWithState(request);
}

// "Already at home": skips retracting and homing. The Mural must hang at its home position for
// the distance that was just set, where every drawing ends.
void RetractBeltsPhase::resumeTopDistance(AsyncWebServerRequest *request) {
    const int distance = movement->getTopDistance();
    if (distance <= 0) {
        request->send(400, "text/plain", "No top distance set");
        return;
    }
    dlog("Resuming at home with top distance %d mm", distance);
    movement->resumeTopDistance(distance);
    manager->setHomed();
    manager->setPhase(manager->hasCommands() ? PhaseManager::PenCalibration : PhaseManager::SvgSelect);
    manager->respondWithState(request);
}

const char* RetractBeltsPhase::getName() {
    return "RetractBelts";
}