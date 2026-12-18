#include "phasemanager.h"
#include "SD.h"
#include "retractbeltsphase.h"
#include "settopdistancephase.h"
#include "extendtohomephase.h"
#include "pencalibrationphase.h"
#include "svgselectphase.h"
#include "begindrawingphase.h"
#include "AsyncJson.h"
#include "ArduinoJson.h"
#include <stdexcept>
#include "debuglog.h"
#include "httpcache.h"
#include "sdcard.h"
#include "commandstore.h"

PhaseManager::PhaseManager(Movement* movement, Pen* pen, Runner* runner, Display* display) {
    retractBeltsPhase = new RetractBeltsPhase(this, movement);
    setTopDistancePhase = new SetTopDistancePhase(this, movement, pen);
    extendToHomePhase = new ExtendToHomePhase(this, movement);
    penCalibrationPhase = new PenCalibrationPhase(this, pen, movement, display);
    svgSelectPhase = new SvgSelectPhase(this);
    beginDrawingPhase = new BeginDrawingPhase(this, runner, movement, pen);

    this->movement = movement;
    this->pen = pen;
    this->display = display;
    this->runner = runner;
    reset();
    updateFreeKb();
}

void PhaseManager::updateFreeKb() {
    if (CommandStore::inRam()) {
        cachedFreeKb = 0;   // respondWithState() reads the free RAM each time
        return;
    }
    size_t free = SD.totalBytes() - SD.usedBytes();
    if (SD.exists("/commands")) {
        File f = SD.open("/commands");
        if (f) { free += f.size(); f.close(); }
    }
    Serial.printf("Free bytes: %d\n", free);
    cachedFreeKb = (int)(free / 1024);
    Serial.printf("Updated free KB: %d KB\n", cachedFreeKb);
}

Phase* IRAM_ATTR PhaseManager::getCurrentPhase() {
    return currentPhase;
}

void PhaseManager::setPhase(PhaseNames name) {
    switch (name) {
        case PhaseNames::RetractBelts:
            movement->clearStartedHoming();
            currentPhase = retractBeltsPhase;
            break;
        case PhaseNames::SetTopDistance:
            currentPhase = setTopDistancePhase;
            break;
        case PhaseNames::ExtendToHome:
            currentPhase = extendToHomePhase;
            break;
        case PhaseNames::PenCalibration:
            currentPhase = penCalibrationPhase;
            break;
        case PhaseNames::SvgSelect:
            currentPhase = svgSelectPhase;
            break;
        case PhaseNames::BeginDrawing:
            currentPhase = beginDrawingPhase;
            break;
        default:
            throw std::invalid_argument("Invalid Phase");
    }
    currentPhase.load()->enterPhase();
    dlog("Phase -> %s (homed=%d, commands=%d)", currentPhase.load()->getName(), homed, commandsReady);
}

void PhaseManager::enterPhase(Phase* phase) {
    currentPhase = phase;
    phase->enterPhase();
    dlog("Phase -> %s (homed=%d, commands=%d)", phase->getName(), homed, commandsReady);
}

void PhaseManager::startHoming(AsyncWebServerRequest *request) {
    Phase *phase = currentPhase.load();
    if (movement->isMoving() || beginDrawingPhase->isTracing() || pen->isMoving()) {
        request->send(409, "text/plain", "Wait until Mural stops");
        return;
    }
    if (movement->getTopDistance() <= 0) {
        request->send(409, "text/plain", "Set the distance between the nails first");
        return;
    }
    // On the homing steps, the step itself does the homing.
    if (phase != retractBeltsPhase && phase != extendToHomePhase) {
        if (homingReturn.load() == nullptr) {
            homingReturn = phase;
            homedBeforeHoming = homed;
            const Movement::DebugSnapshot s = movement->debugSnapshot();
            leftStepsAtHomingStart = s.leftPos;
            rightStepsAtHomingStart = s.rightPos;
        }
        homed = false;
        pen->requestSlowUp();   // the belts move next: a pen on the wall would draw
        setPhase(RetractBelts);
        dlog("Homing from %s", homingReturn.load()->getName());
    }
    respondWithState(request);
}

void PhaseManager::cancelHoming(AsyncWebServerRequest *request) {
    Phase *back = homingReturn.load();
    if (back == nullptr) {
        request->send(409, "text/plain", "No homing to cancel");
        return;
    }
    if (movement->isMoving()) {
        request->send(409, "text/plain", "Wait until the motors stop");
        return;
    }
    const Movement::DebugSnapshot s = movement->debugSnapshot();
    const bool moved = s.leftPos != leftStepsAtHomingStart || s.rightPos != rightStepsAtHomingStart ||
                       movement->hasStartedHoming();
    homed = homedBeforeHoming && !moved;
    homingReturn = nullptr;
    // The pen and drawing steps need the position. Without it, the homing step of the sequence follows.
    if (!homed && (back == penCalibrationPhase || back == beginDrawingPhase)) {
        setPhase(RetractBelts);
    } else {
        enterPhase(back);
    }
    dlog("Homing cancelled (motors moved=%d)", moved);
    respondWithState(request);
}

void PhaseManager::finishHoming() {
    homed = true;
    Phase *back = homingReturn.exchange(nullptr);
    // The pen and drawing steps also need the drawing.
    if (back != nullptr && (commandsReady || (back != penCalibrationPhase && back != beginDrawingPhase))) {
        enterPhase(back);
    } else {
        // Homed before the upload: go back and pick the image. Otherwise on to the pen.
        setPhase(commandsReady ? PenCalibration : SvgSelect);
    }
}

void PhaseManager::respondWithState(AsyncWebServerRequest *request) {
    // The runner moves the phase on before it stops, so "drawing" counts only in BeginDrawing:
    // a page must never see the next phase with drawing true.
    const bool running = runner->isRunning();
    Phase *phase = getCurrentPhase();
    auto currentPhase = phase->getName();
    const bool drawing = running && phase == beginDrawingPhase;
    const bool tracing = phase == beginDrawingPhase && beginDrawingPhase->isTracing();
    const uint32_t drawingId = runner->getDrawingId();
    auto moving = movement->isMoving();
    auto startedHoming = movement->hasStartedHoming();
    auto homePosition = movement->getHomeCoordinates();

    auto topDistance = movement->getTopDistance();
    auto safeWidth = topDistance != -1 ? movement->getWidth() : -1;

    DynamicJsonBuffer jsonBuffer;
    JsonObject &root = jsonBuffer.createObject();

    root["phase"] = currentPhase;
    root["moving"] = moving;
    root["tracing"] = tracing;
    root["topDistance"] = topDistance;
    root["pulleyDiameter"] = movement->getPulleyDiameter();
    root["safeWidth"] = safeWidth;
    root["safeXFraction"] = safeXFraction;
    root["safeYFraction"] = safeYFraction;
    root["homeX"] = homePosition.x;
    root["homeY"] = homePosition.y;
    // Without an SD card, the drawing goes to RAM. The free heap changes, so read it each time.
    const bool inRam = CommandStore::inRam();
    root["freeKb"] = inRam ? (int)(CommandStore::ramFreeBytes() / 1024) : cachedFreeKb;
    root["commandsInRam"] = inRam;
    root["startedHoming"] = startedHoming;
    root["homed"] = homed;
    root["commandsReady"] = commandsReady;
    if (Phase *back = homingReturn.load()) {
        root["homingReturn"] = back->getName();   // the Home button runs: the step to go back to
    }
    root["drawing"] = drawing;   // the page then shows the drawing status
    if (drawing) {
        root["drawingId"] = drawingId;
    } else if (runner->hasLastResult()) {
        // For a page that missed the 'done' event of the last drawing.
        JsonObject &last = root.createNestedObject("lastDrawing");
        last["id"] = drawingId;
        last["stopped"] = runner->lastStoppedEarly();
        last["atHome"] = runner->lastReachedHome();
        if (!runner->lastError().isEmpty()) last["error"] = runner->lastError();
    }
    // Survive a restart (NVS): the UI offers them to skip homing and pen calibration.
    root["savedTopDistance"] = movement->getSavedTopDistance();
    root["savedPenDistance"] = pen->getSavedPenDistance();
    root["pusherPen"] = bool(MURAL_PEN_PUSHER);

    String body;
    if (!body.reserve(root.measureLength() + 1)) {
        request->send(503, "text/plain", "Out of memory");
        return;
    }
    root.printTo(body);
    AsyncWebServerResponse *response = request->beginResponse(200, "application/json", body);
    if (!response) {
        request->send(503, "text/plain", "Out of memory");
        return;
    }
    response->addHeader("Cache-Control", HttpCache::NO_STORE);
    request->send(response);
}

void PhaseManager::reset() {
    homed = false;
    homingReturn = nullptr;
    commandsReady = false;
    setPhase(PhaseManager::SetTopDistance);
}

namespace {
    // Position of each phase in the setup sequence.
    int stepIndex(const char* phase) {
        const char* order[] = {"SetTopDistance", "RetractBelts", "ExtendToHome", "SvgSelect", "PenCalibration", "BeginDrawing"};
        for (int i = 0; i < 6; i++) {
            if (strcmp(order[i], phase) == 0) return i;
        }
        return -1;
    }
}

void PhaseManager::goBack(AsyncWebServerRequest *request) {
    const String step = request->arg("step");
    const int current = stepIndex(currentPhase.load()->getName());
    if (movement->isMoving() || beginDrawingPhase->isTracing()) {
        request->send(400, "text/plain", "Wait until the motors stop");
        return;
    }
    if (step == "distance" && current > 0) {
        reset();    // forgets the position and the upload, as after a restart
    } else if (step == "belts" && current > 1) {
        homed = false;
        setPhase(RetractBelts);
    } else if (step == "drawing" && current > 3) {
        setPhase(SvgSelect);
    } else if (step == "pen" && current > 4 && commandsReady) {
        setPhase(PenCalibration);
    } else {
        request->send(400, "text/plain", "Cannot go back to that step");
        return;
    }
    homingReturn = nullptr;
    dlog("Went back to %s", step.c_str());
    respondWithState(request);
}

bool PhaseManager::isHomed() {
    return homed;
}

void PhaseManager::setHomed() {
    homed = true;
}

bool PhaseManager::hasCommands() {
    return commandsReady;
}

void PhaseManager::setCommandsReady(bool ready) {
    commandsReady = ready;
}

bool PhaseManager::isTracing() const {
    return beginDrawingPhase->isTracing();
}

void PhaseManager::stopTrace(AsyncWebServerRequest *request) {
    beginDrawingPhase->stopTrace(request);
}

void PhaseManager::handleCommandUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final) {
    (void)filename;
    if (!index) {
        if (activeUploadRequest != nullptr && activeUploadRequest != request) {
            dlog("Upload rejected: another chunk upload is already in progress");
            request->send(409, "text/plain", "Another upload is already in progress");
            return;
        }
        if (movement->isMoving() || isTracing()) {
            uploadIsLastChunk = false;
            uploadChunkOpen = false;
            failUpload(409, "Wait until the motors stop");
            return;
        }
        activeUploadRequest = request;
        request->onDisconnect([this, request]() {
            if (activeUploadRequest == request) {
                CommandStore::closeChunk();
                uploadChunkOpen = false;
                uploadIsLastChunk = false;
                activeUploadRequest = nullptr;
            }
        });

        size_t offset = request->hasParam("offset")
            ? strtoul(request->getParam("offset")->value().c_str(), nullptr, 10)
            : 0;
        uploadIsLastChunk = request->hasParam("final") && request->getParam("final")->value() == "true";
        CommandStore::closeChunk();   // a chunk request that broke off can leave its chunk open
        uploadChunkOpen = false;

        if (offset == 0) {
            setCommandsReady(false);
            size_t totalBytes = request->hasParam("totalBytes")
                ? strtoul(request->getParam("totalBytes")->value().c_str(), nullptr, 10)
                : request->contentLength();
            uploadExpectedTotalBytes = totalBytes;
            int code = 0;
            String message;
            if (!CommandStore::startUpload(totalBytes, code, message)) {
                uploadIsLastChunk = false;
                uploadExpectedTotalBytes = 0;
                dlog("Upload rejected: %s", message.c_str());
                failUpload(code, message);
                return;
            }
            dlog("Upload started: %u bytes%s", (unsigned)totalBytes, CommandStore::inRam() ? " to RAM" : "");
        }

        uploadChunkOpen = CommandStore::openChunk(offset);
        if (!uploadChunkOpen) {
            Serial.println("Failed to seek to chunk offset, ask client to restart upload");
            uploadIsLastChunk = false;
            failUpload(409, "Upload out of order, restart upload");
            return;
        }
    }

    // Ignore trailing callbacks from a request rejected above.
    if (request != activeUploadRequest) return;

    // A chunk that failed above writes nothing in its later callbacks.
    if (len && uploadChunkOpen && !CommandStore::write(data, len)) {
        dlog("Upload failed: write");
        CommandStore::closeChunk();
        uploadChunkOpen = false;
        uploadIsLastChunk = false;
        failUpload(500, CommandStore::inRam()
            ? "The drawing does not fit in memory. Upload again."
            : "The SD card did not take the data. Upload again.");
    }

    if (final && uploadChunkOpen) {
        CommandStore::closeChunk();
        uploadChunkOpen = false;
        activeUploadRequest = nullptr;
        if (uploadIsLastChunk) {
            const size_t actualBytes = CommandStore::currentSize();
            if (uploadExpectedTotalBytes > 0 && actualBytes != uploadExpectedTotalBytes) {
                dlog("Upload incomplete: got %u of %u bytes", (unsigned)actualBytes, (unsigned)uploadExpectedTotalBytes);
                failUpload(409, "Incomplete upload on Mural, restart upload");
                return;
            }
            dlog("Upload finished (%u bytes)", (unsigned)actualBytes);
            updateFreeKb();
            setCommandsReady(true);
            // Already homed: go straight to the pen. Otherwise stay on Belts so homing finishes next.
            setPhase(isHomed() ? PhaseManager::PenCalibration : PhaseManager::RetractBelts);
        }
    }
}