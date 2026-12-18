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
    void handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final);
#if MURAL_PEN_PUSHER
    void enterPhase();
    void doneWithPhase(AsyncWebServerRequest *request);
#else
    void setServo(AsyncWebServerRequest *request);
    void setPenDistance(AsyncWebServerRequest *request);
#endif
    const char* getName();
};

// The pen test moves, at any step (POST /penMove). command: raise or lower (100 mm), home, or corner
// with corner = tl, tr, bl or br, a corner of the drawing. Needs a homed Mural with the pen clear.
// Answers with the seconds the move takes, or 0 when Mural does not move.
void handlePenMove(AsyncWebServerRequest *request, PhaseManager *manager, Pen *pen, Movement *movement,
                   Display *display);

// Marks the pen as set and lifts it. On failure, answers the request and returns false.
bool savePen(AsyncWebServerRequest *request, Pen *pen);
#endif
