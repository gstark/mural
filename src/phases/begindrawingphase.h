#ifndef BeginDrawingPhase_h
#define BeginDrawingPhase_h
#include "notsupportedphase.h"
#include "phasemanager.h"
#include "tasks/interpolatingmovementtask.h"
#include <atomic>
class BeginDrawingPhase : public NotSupportedPhase {
    private:
    PhaseManager* manager;
    Runner* runner;
    Movement* movement;
    Pen* pen;
    std::atomic<bool> tracing{false};
    std::atomic<bool> traceStopRequested{false};
    Movement::Point traceWaypoints[6];
    int traceCount = 0;
    int traceIndex = 0;
    InterpolatingMovementTask* traceTask = nullptr;
    void finishTrace();
    public:
    BeginDrawingPhase(PhaseManager* manager, Runner* runner, Movement* movement, Pen* pen);
    const char* getName();
    bool isTracing() const;
    void run(AsyncWebServerRequest *request);
    void traceFrame(AsyncWebServerRequest *request);
    // Ends a frame trace: the bot slows down, skips the rest of the frame and goes home.
    void stopTrace(AsyncWebServerRequest *request);
    void doneWithPhase(AsyncWebServerRequest *request);
    void loopPhase();
};
#endif