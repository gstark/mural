#ifndef BeginDrawingPhase_h
#define BeginDrawingPhase_h
#include "notsupportedphase.h"
#include "phasemanager.h"
#include "tasks/task.h"
#include <atomic>
class BeginDrawingPhase : public NotSupportedPhase {
    private:
    PhaseManager* manager;
    Runner* runner;
    Movement* movement;
    Pen* pen;
    std::atomic<bool> tracing{false};
    Movement::Point traceWaypoints[6];
    int traceCount = 0;
    int traceIndex = 0;
    Task* traceTask = nullptr;
    void finishTrace();
    public:
    BeginDrawingPhase(PhaseManager* manager, Runner* runner, Movement* movement, Pen* pen);
    const char* getName();
    bool isTracing() const;
    void run(AsyncWebServerRequest *request);
    void traceFrame(AsyncWebServerRequest *request);
    void doneWithPhase(AsyncWebServerRequest *request);
    void loopPhase();
};
#endif