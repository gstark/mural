#ifndef PenCalibrationPhase_h
#define PenCalibrationPhase_h
#include "notsupportedphase.h"
#include "phasemanager.h"
#include "pen.h"
#include "movement.h"
#include "display.h"

class PenCalibrationPhase : public NotSupportedPhase {
    private:
    PhaseManager* manager;
    Pen* pen;
    Movement* movement;
    Display* display;
    public:
    PenCalibrationPhase(PhaseManager* manager, Pen* pen, Movement* movement, Display* display);
    void handleCommand(AsyncWebServerRequest *request);
#if MURAL_PEN_PUSHER
    void enterPhase();
    void doneWithPhase(AsyncWebServerRequest *request);
#else
    void setServo(AsyncWebServerRequest *request);
    void setPenDistance(AsyncWebServerRequest *request);
#endif
    const char* getName();
};
#endif
