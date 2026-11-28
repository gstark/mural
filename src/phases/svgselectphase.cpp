#include "svgselectphase.h"
#include "SD.h"
#include "debuglog.h"
#include "sdcard.h"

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

        if (!sdCardMounted()) {
            isLastChunk = false;
            dlog("Upload rejected: no SD card");
            manager->failUpload(503, "No SD card. Put in a card and restart the Mural.");
            return;
        }

        if (offset == 0)
        {
            manager->setCommandsReady(false);
            if (SD.exists("/commands")) {
                SD.remove("/commands");
            }

            size_t totalBytes = request->hasParam("totalBytes")
                ? strtoul(request->getParam("totalBytes")->value().c_str(), nullptr, 10)
                : request->contentLength();

            Serial.printf("%d bytes total, %d bytes free\n",  SD.totalBytes(), SD.totalBytes() - SD.usedBytes());
            Serial.printf("Upload size: %d bytes\n", totalBytes);

            if (SD.totalBytes() -  SD.usedBytes() < totalBytes) {
                dlog("Upload rejected: not enough space on SD card");
                manager->failUpload(400, "Not enough space for upload");
                return;
            }

            request->_tempFile = SD.open("/commands", "w");
            if (!request->_tempFile) {
                manager->failUpload(500, "Cannot write to the SD card");
                return;
            }
            dlog("Upload started: %u bytes", (unsigned)totalBytes);
        }
        else
        {
            request->_tempFile = SD.open("/commands", "r+");
            if (!request->_tempFile || !request->_tempFile.seek(offset)) {
                Serial.println("Failed to seek to chunk offset, ask client to restart upload");
                if (request->_tempFile) request->_tempFile.close();
                manager->failUpload(409, "Upload out of order, restart upload");
                return;
            }
        }
    }

    // No open file: this chunk failed above. Its later callbacks write nothing.
    if (len && request->_tempFile)
    {
        // stream the incoming chunk to the opened file
        if (request->_tempFile.write(data, len) != len) {
            dlog("Upload failed: SD write");
            request->_tempFile.close();
            manager->failUpload(500, "The SD card did not take the data. Upload again.");
        }
    }

    if (final && request->_tempFile)
    {
        request->_tempFile.close();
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