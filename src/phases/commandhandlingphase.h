#ifndef CommandHandlingPhase_h
#define CommandHandlingPhase_h
#include "notsupportedphase.h"
#include "phasemanager.h"
class CommandHandlingPhase : public NotSupportedPhase {
    private:
    Movement* movement;
    public:
    CommandHandlingPhase(Movement* movement);
    void handleCommand(AsyncWebServerRequest *request);
    // True when the request repeats a jog that already runs at the same direction and speed.
    static bool isJogKeepAlive(AsyncWebServerRequest *request, Movement *movement);
};
#endif