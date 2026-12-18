#include "notsupportedphase.h"
#include "debuglog.h"
void NotSupportedPhase::handleCommand(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final) {
    (void)filename;
    (void)data;
    (void)len;
    (void)final;
    if (index == 0) {
        handleNotSupported(request);
    }
}

void NotSupportedPhase::setTopDistance(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::extendToHome(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::setPulleyDiameter(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::setServo(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::setPenDistance(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::resumeTopDistance(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::run(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::traceFrame(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::drawRegistrationMarks(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::doneWithPhase(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

void NotSupportedPhase::estepsCalibration(AsyncWebServerRequest *request) {
    handleNotSupported(request);
}

const char* NotSupportedPhase::getName() {
    throw std::invalid_argument("should be overridden");
}

void NotSupportedPhase::handleNotSupported(AsyncWebServerRequest *request) {
    dlog("Rejected %s: not supported in phase %s", request->url().c_str(), getName());
    request->send(400, "text/plain", "Request is not supported by the current server phase");
}

void NotSupportedPhase::enterPhase() {
    // most phases don't need to do anything on entry
}

void NotSupportedPhase::loopPhase() {
    // don't throw here - most phases dont need to do anything on loop()
}