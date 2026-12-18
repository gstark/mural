#include "places.h"
#include "httpcache.h"
#include <SD.h>
#include "ArduinoJson.h"
#include "debuglog.h"
#include <new>

namespace {
    const char *PATH = "/places.json";
    const char *TEMP_PATH = "/places.tmp";
    constexpr size_t MAX_BYTES = 8192;   // about 100 places
    constexpr size_t PLACES_FILE_BUFFER_BYTES = 512;

    bool placesEtagValid = false;
    char placesEtag[HttpCache::ETAG_BUF_SIZE] = {0};

    void invalidatePlacesEtag() {
        placesEtagValid = false;
    }

    void sendNotModified(AsyncWebServerRequest *request, const char *etag) {
        AsyncWebServerResponse *response = request->beginResponse(304);
        if (!response) {
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("ETag", etag);
        response->addHeader("Cache-Control", HttpCache::REVALIDATE);
        request->send(response);
    }

    void computeBytesEtag(const char *data, size_t len, char out[HttpCache::ETAG_BUF_SIZE]) {
        HttpCache::Fnv1a64 hash;
        hash.updateUint64(len);
        hash.update(data, len);
        hash.formatEtag(out);
    }

    void computeFileEtag(File &f, char out[HttpCache::ETAG_BUF_SIZE]) {
        HttpCache::Fnv1a64 hash;
        hash.updateUint64(f.size());
        uint8_t buf[256];
        while (true) {
            const size_t n = f.read(buf, sizeof(buf));
            if (n == 0) break;
            hash.update(buf, n);
        }
        f.seek(0);
        hash.formatEtag(out);
    }

    void handleList(AsyncWebServerRequest *request) {
        const String inm = request->hasHeader("If-None-Match") ? request->header("If-None-Match") : String();
        if (placesEtagValid && inm.length() > 0 && HttpCache::etagMatches(inm.c_str(), placesEtag)) {
            sendNotModified(request, placesEtag);
            return;
        }

        File f = SD.open(PATH, "r");
        if (!f || f.isDirectory()) {
            if (f) f.close();
            computeBytesEtag("[]", 2, placesEtag);
            placesEtagValid = true;
            if (inm.length() > 0 && HttpCache::etagMatches(inm.c_str(), placesEtag)) {
                sendNotModified(request, placesEtag);
                return;
            }
            AsyncWebServerResponse *response = request->beginResponse(200, "application/json", "[]");
            if (!response) {
                request->send(503, "text/plain", "Out of memory");
                return;
            }
            response->addHeader("ETag", placesEtag);
            response->addHeader("Cache-Control", HttpCache::REVALIDATE);
            request->send(response);
            return;
        }

        f.setBufferSize(PLACES_FILE_BUFFER_BYTES);
        computeFileEtag(f, placesEtag);
        placesEtagValid = true;
        if (inm.length() > 0 && HttpCache::etagMatches(inm.c_str(), placesEtag)) {
            f.close();
            sendNotModified(request, placesEtag);
            return;
        }

        AsyncWebServerResponse *response = new (std::nothrow) AsyncFileResponse(f, PATH, "application/json");
        if (!response) {
            f.close();
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("ETag", placesEtag);
        response->addHeader("Cache-Control", HttpCache::REVALIDATE);
        request->send(response);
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
        invalidatePlacesEtag();
        dlog("Places saved: %d entries", places.size());
        request->send(200, "text/plain", "OK");
    }
}

void Places::registerRoutes(AsyncWebServer &server) {
    server.on("/placesList", HTTP_GET, handleList);
    server.on("/placesSave", HTTP_POST, handleSave);
}
