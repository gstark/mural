#ifndef RetractBelts_h
#define RetractBelts_h
#include "commandhandlingphase.h"
#include "phasemanager.h"
#include "movement.h"
#include "pen.h"
class RetractBeltsPhase : public CommandHandlingPhase {
    private:
    PhaseManager* manager;
    Movement* movement;
    public:
    RetractBeltsPhase(PhaseManager* manager, Movement* movement);
    void handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final);
    void doneWithPhase(AsyncWebServerRequest *request);
    void resumeTopDistance(AsyncWebServerRequest *request);
    const char* getName();
};
#endif