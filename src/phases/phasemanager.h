#ifndef PhaseManager_H
#define PhaseManager_H
#include "phase.h"
#include "movement.h"
#include "pen.h"
#include "runner.h"
#include "display.h"
#include <ESPAsyncWebServer.h>
#include <atomic>
class BeginDrawingPhase;
class PhaseManager {
    private:
    // loop() and the runner set it, and the web server reads it.
    std::atomic<Phase*> currentPhase{nullptr};
    Phase* retractBeltsPhase;
    Phase* setTopDistancePhase;
    Phase* extendToHomePhase;
    Phase* penCalibrationPhase;
    Phase* svgSelectPhase;
    BeginDrawingPhase* beginDrawingPhase;
    Movement* movement;
    Pen* pen;
    Display* display;
    Runner* runner;
    int cachedFreeKb;
    // Homing can happen before or after the image upload. These two flags pick the next phase.
    bool homed;
    bool commandsReady;
    public:
    enum PhaseNames {RetractBelts, SetTopDistance, ExtendToHome, PenCalibration, SvgSelect, BeginDrawing};
    PhaseManager(Movement* movement, Pen* pen, Runner* runner, Display* display);
    Phase* getCurrentPhase();
    void setPhase(PhaseNames name);
    void respondWithState(AsyncWebServerRequest *request);
    void updateFreeKb();
    void reset();
    bool isHomed();
    void setHomed();
    bool hasCommands();
    void setCommandsReady(bool ready);
    bool isTracing() const;
    // Moves back to an earlier step: "distance", "belts", "drawing" or "pen". Answers with the
    // state, or 400 when the step is not earlier, is not allowed, or the motors are moving.
    void goBack(AsyncWebServerRequest *request);
    // A chunk of /uploadCommands that failed. The upload callback records it, and the request
    // handler answers with it after the body: one answer for each request.
    void failUpload(int code, const String &message) { uploadErrorCode = code; uploadErrorMessage = message; }
    // Answers with the recorded failure and clears it. False when the chunk did not fail.
    bool answerFailedUpload(AsyncWebServerRequest *request) {
        if (uploadErrorCode == 0) return false;
        request->send(uploadErrorCode, "text/plain", uploadErrorMessage);
        uploadErrorCode = 0;
        return true;
    }
    private:
    int uploadErrorCode = 0;
    String uploadErrorMessage;
};
#endif