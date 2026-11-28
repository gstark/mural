#include "begindrawingphase.h"
#include <stdexcept>
BeginDrawingPhase::BeginDrawingPhase(PhaseManager* manager, Runner* runner) {
    this->manager = manager;
    this->runner = runner;
}

void BeginDrawingPhase::run(AsyncWebServerRequest *request) {
    int speed = 650;
    if (request->hasParam("speed", true)) {
        speed = request->getParam("speed", true)->value().toInt();
        speed = max(300, min(3000, speed));
    }
    // The web server stays on, so the page can show the drawing. From here the server reports and
    // takes pause, resume and stop: main.cpp refuses every other request while the runner runs.
    uint32_t id = 0;
    try {
        id = runner->start(speed);
    } catch (const std::exception &e) {
        request->send(400, "text/plain", String("Cannot start the drawing: ") + e.what());
        return;
    }
    char body[32];
    snprintf(body, sizeof(body), "{\"id\":%lu}", (unsigned long)id);
    request->send(200, "application/json", body);
}

void BeginDrawingPhase::doneWithPhase(AsyncWebServerRequest *request) {
    manager->reset();
    manager->respondWithState(request);
}

const char* BeginDrawingPhase::getName() {
    return "BeginDrawing";
}