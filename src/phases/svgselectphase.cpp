#include "svgselectphase.h"
#include "commandstore.h"
#include "debuglog.h"

SvgSelectPhase::SvgSelectPhase(PhaseManager* manager) {
    this->manager = manager;
}

// Upload is done in chunks
void SvgSelectPhase::handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final)
{
    if (!index)
    {
        size_t offset = request->hasParam("offset")
            ? strtoul(request->getParam("offset")->value().c_str(), nullptr, 10)
            : 0;
        isLastChunk = request->hasParam("final") && request->getParam("final")->value() == "true";
        CommandStore::closeChunk();   // a chunk request that broke off can leave its chunk open
        chunkOpen = false;

        if (offset == 0)
        {
            manager->setCommandsReady(false);
            size_t totalBytes = request->hasParam("totalBytes")
                ? strtoul(request->getParam("totalBytes")->value().c_str(), nullptr, 10)
                : request->contentLength();
            int code = 0;
            String message;
            if (!CommandStore::startUpload(totalBytes, code, message)) {
                isLastChunk = false;
                dlog("Upload rejected: %s", message.c_str());
                manager->failUpload(code, message);
                return;
            }
            dlog("Upload started: %u bytes%s", (unsigned)totalBytes, CommandStore::inRam() ? " to RAM" : "");
        }

        chunkOpen = CommandStore::openChunk(offset);
        if (!chunkOpen) {
            Serial.println("Failed to seek to chunk offset, ask client to restart upload");
            isLastChunk = false;
            manager->failUpload(409, "Upload out of order, restart upload");
            return;
        }
    }

    // A chunk that failed above writes nothing in its later callbacks.
    if (len && chunkOpen && !CommandStore::write(data, len))
    {
        dlog("Upload failed: write");
        CommandStore::closeChunk();
        chunkOpen = false;
        isLastChunk = false;
        manager->failUpload(500, CommandStore::inRam()
            ? "The drawing does not fit in memory. Upload again."
            : "The SD card did not take the data. Upload again.");
    }

    if (final && chunkOpen)
    {
        CommandStore::closeChunk();
        chunkOpen = false;
        if (isLastChunk) {
            dlog("Upload finished");
            manager->updateFreeKb();
            manager->setCommandsReady(true);
            // Already homed from this screen: go straight to the pen.
            manager->setPhase(manager->isHomed() ? PhaseManager::PenCalibration : PhaseManager::RetractBelts);
        }
    }
}

void SvgSelectPhase::doneWithPhase(AsyncWebServerRequest *request) {
    manager->setPhase(PhaseManager::RetractBelts);
    manager->respondWithState(request);
}

const char* SvgSelectPhase::getName() {
    return "SvgSelect";
}