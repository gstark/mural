#ifndef SvgSelectPhase_h
#define SvgSelectPhase_h
#include "notsupportedphase.h"
#include "phasemanager.h"
class SvgSelectPhase : public NotSupportedPhase {
    private:
    PhaseManager* manager;
    // Set once per chunk request (at index == 0) and read again when that
    // same request's data finishes arriving (final == true).
    bool isLastChunk = false;
    // True while the current chunk request can write its data.
    bool chunkOpen = false;
    public:
    SvgSelectPhase(PhaseManager* manager);
    void handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final);
    // Retract and home now, before an image is uploaded.
    void doneWithPhase(AsyncWebServerRequest *request);
    const char* getName();
};
#endif