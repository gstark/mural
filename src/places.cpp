#include "places.h"
#include <SD.h>
#include "ArduinoJson.h"
#include "debuglog.h"

namespace {
    const char *PATH = "/places.json";
    const char *TEMP_PATH = "/places.tmp";
    constexpr size_t MAX_BYTES = 8192;   // about 100 places

    void handleList(AsyncWebServerRequest *request) {
        if (!SD.exists(PATH)) {
            request->send(200, "application/json", "[]");
            return;
        }
        request->send(SD, PATH, "application/json");
    }

    void handleSave(AsyncWebServerRequest *request) {
        const String text = request->arg("places");
        if (text.length() == 0 || text.length() > MAX_BYTES) {
            request->send(400, "text/plain", "Places must be 1 to 8192 bytes");
            return;
        }
        DynamicJsonBuffer buffer;
        JsonArray &places = buffer.parseArray(text);
        if (!places.success()) {
            request->send(400, "text/plain", "Places must be a JSON array");
            return;
        }
        // Write a new file, then swap it in, so a power cut cannot leave half a list.
        File out = SD.open(TEMP_PATH, FILE_WRITE);
        if (!out) {
            request->send(500, "text/plain", "Cannot write to the SD card");
            return;
        }
        out.print(text);
        out.close();
        SD.remove(PATH);
        SD.rename(TEMP_PATH, PATH);
        dlog("Places saved: %d entries", places.size());
        request->send(200, "text/plain", "OK");
    }
}

void Places::registerRoutes(AsyncWebServer &server) {
    server.on("/placesList", HTTP_GET, handleList);
    server.on("/placesSave", HTTP_POST, handleSave);
}
