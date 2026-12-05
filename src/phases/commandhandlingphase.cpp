#include "commandhandlingphase.h"

namespace {
    int parseJogSpeed(AsyncWebServerRequest *request) {
        if (!request->hasArg("speed")) return printSpeedSteps;
        return constrain(request->arg("speed").toInt(), 50, 3000);
    }
}

CommandHandlingPhase::CommandHandlingPhase(Movement* movement) {
    this->movement = movement;
}

bool CommandHandlingPhase::isJogKeepAlive(AsyncWebServerRequest *request, Movement *movement) {
    const String command = request->arg("command");
    const int speed = parseJogSpeed(request);
    if (command == "l-ret") return movement->isJogging(true, -1, speed);
    if (command == "l-ext") return movement->isJogging(true, 1, speed);
    if (command == "r-ret") return movement->isJogging(false, -1, speed);
    if (command == "r-ext") return movement->isJogging(false, 1, speed);
    if (command == "b-ret") return movement->isJogging(true, -1, speed) && movement->isJogging(false, -1, speed);
    if (command == "b-ext") return movement->isJogging(true, 1, speed) && movement->isJogging(false, 1, speed);
    return false;
}

void CommandHandlingPhase::handleCommand(AsyncWebServerRequest *request) {
    auto command = request->arg("command");
    // Optional jog speed in steps/s, for diagnosis (default: the drawing speed).
    const int speed = parseJogSpeed(request);
    if (command == "l-ret")
    {
        movement->leftStepper(-1, speed);
    }
    else if (command == "l-ext")
    {
        movement->leftStepper(1, speed);
    }
    else if (command == "l-0")
    {
        movement->leftStepper(0);
    }
    else if (command == "r-ret")
    {
        movement->rightStepper(-1, speed);
    }
    else if (command == "r-ext")
    {
        movement->rightStepper(1, speed);
    }
    else if (command == "b-ret" || command == "b-ext" || command == "b-0")
    {
        // Both motors together, as during homing.
        const int dir = command == "b-ret" ? -1 : command == "b-ext" ? 1 : 0;
        movement->leftStepper(dir, speed);
        movement->rightStepper(dir, speed);
    }
    else if (command == "r-0")
    {
        movement->rightStepper(0);
    }
    else if (command == "l-pulse-ret")
    {
        movement->beltPulse(true, -1);
    }
    else if (command == "l-pulse-ext")
    {
        movement->beltPulse(true, 1);
    }
    else if (command == "r-pulse-ret")
    {
        movement->beltPulse(false, -1);
    }
    else if (command == "r-pulse-ext")
    {
        movement->beltPulse(false, 1);
    }
    else {
        request->send(400, "text/plain", "Unsupported command");    
        return;
    }

    request->send(200, "text/plain", "OK");
}