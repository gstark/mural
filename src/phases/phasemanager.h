#ifndef PhaseManager_H
#define PhaseManager_H
#include "phase.h"
#include "movement.h"
#include "pen.h"
#include "runner.h"
#include "display.h"
#include <ESPAsyncWebServer.h>
class PhaseManager {
    private:
    Phase* currentPhase;
    Phase* retractBeltsPhase;
    Phase* setTopDistancePhase;
    Phase* extendToHomePhase;
    Phase* penCalibrationPhase;
    Phase* svgSelectPhase;
    Phase* beginDrawingPhase;
    Movement* movement;
    Pen* pen;
    Display* display;
    int cachedFreeKb;
    // Homing can happen before or after the image upload. These two flags pick the next phase.
    bool homed;
    bool commandsReady;
    public:
    enum PhaseNames {RetractBelts, SetTopDistance, ExtendToHome, PenCalibration, SvgSelect, BeginDrawing};
    PhaseManager(Movement* movement, Pen* pen, Runner* runner, AsyncWebServer* server, Display* display);
    Phase* getCurrentPhase();
    void setPhase(PhaseNames name);
    void respondWithState(AsyncWebServerRequest *request);
    void updateFreeKb();
    void reset();
    bool isHomed();
    void setHomed();
    bool hasCommands();
    void setCommandsReady(bool ready);
    // Moves back to an earlier step: "distance", "belts", "drawing" or "pen". Answers with the
    // state, or 400 when the step is not earlier, is not allowed, or the motors are moving.
    void goBack(AsyncWebServerRequest *request);
};
#endif