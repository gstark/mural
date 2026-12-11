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
    struct TraceStep {
        enum Kind : uint8_t { Move, PenUp, PenDown };
        Kind kind;
        Movement::Point point;
        int speed;
        TraceStep() : kind(Move), point(0, 0), speed(moveSpeedSteps) {}
        TraceStep(Kind k, Movement::Point p, int s) : kind(k), point(p), speed(s) {}
    };
    static constexpr int MAX_TRACE_STEPS = 64;
    std::atomic<bool> tracing{false};
    std::atomic<bool> traceStopRequested{false};
    TraceStep traceSteps[MAX_TRACE_STEPS];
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
    void drawRegistrationMarks(AsyncWebServerRequest *request);
    // Ends a frame trace or registration-mark run: lifts the pen, skips remaining steps and goes home.
    void stopTrace(AsyncWebServerRequest *request);
    void doneWithPhase(AsyncWebServerRequest *request);
    void loopPhase();
};
#endif