#include "commandstore.h"
#include "httpcache.h"
#include "sdcard.h"
#include <SD.h>
#include <esp_heap_caps.h>
#include <algorithm>
#include <new>
#include <stdexcept>
#include <vector>

namespace {
    constexpr const char *PATH = "/commands";

    // The active SD card file for the current drawing: /commands after an upload, or
    // /library/<id>/commands after saving or selecting a cached library drawing.
    String activePath = PATH;

    // Heap that the RAM file must leave free for WiFi, the web server and the drawing.
    constexpr size_t RAM_RESERVE_BYTES = 48 * 1024;

    using Buffer = std::vector<uint8_t>;

    // A reader keeps its own reference, so a new upload cannot free the bytes it reads.
    std::shared_ptr<Buffer> ramFile;

    // The chunk that the upload writes now.
    File sdChunk;
    size_t ramCursor = 0;
    bool ramChunkOpen = false;

    class RamStream : public Stream {
    public:
        explicit RamStream(std::shared_ptr<const Buffer> data) : data(std::move(data)) {}
        int available() override { return (int)(data->size() - pos); }
        int read() override { return pos < data->size() ? (*data)[pos++] : -1; }
        int peek() override { return pos < data->size() ? (*data)[pos] : -1; }
        size_t write(uint8_t) override { return 0; }
    private:
        std::shared_ptr<const Buffer> data;
        size_t pos = 0;
    };
}

namespace CommandStore {
    bool inRam() {
        return !sdCardMounted();
    }

    size_t ramFreeBytes() {
        const size_t current = ramFile ? ramFile->size() : 0;
        const size_t freeHeap = heap_caps_get_free_size(MALLOC_CAP_8BIT) + current;
        const size_t largest = heap_caps_get_largest_free_block(MALLOC_CAP_8BIT);
        if (freeHeap <= RAM_RESERVE_BYTES) return 0;
        return std::min(largest, freeHeap - RAM_RESERVE_BYTES);
    }

    bool startUpload(size_t totalBytes, int &code, String &message) {
        if (inRam()) {
            ramFile.reset();
            const size_t freeBytes = ramFreeBytes();
            Serial.printf("No SD card: upload to RAM, %u bytes, %u bytes free\n",
                          (unsigned)totalBytes, (unsigned)freeBytes);
            if (totalBytes > freeBytes) {
                code = 400;
                message = "No SD card, and the drawing is too large for memory (" +
                          String(totalBytes / 1024) + " of " + String(freeBytes / 1024) +
                          " kb). Put in a card, or upload a smaller drawing.";
                return false;
            }
            try {
                ramFile = std::make_shared<Buffer>(totalBytes);
            } catch (const std::bad_alloc &) {
                code = 400;
                message = "No SD card, and there is not enough memory for the drawing";
                return false;
            }
            return true;
        }

        activePath = PATH;
        if (SD.exists(PATH)) SD.remove(PATH);
        Serial.printf("%llu bytes total, %llu bytes free\n", SD.totalBytes(), SD.totalBytes() - SD.usedBytes());
        Serial.printf("Upload size: %u bytes\n", (unsigned)totalBytes);
        if (SD.totalBytes() - SD.usedBytes() < totalBytes) {
            code = 400;
            message = "Not enough space for upload";
            return false;
        }
        File f = SD.open(PATH, "w");
        if (!f) {
            code = 500;
            message = "Cannot write to the SD card";
            return false;
        }
        f.close();
        return true;
    }

    bool openChunk(size_t offset) {
        if (inRam()) {
            ramChunkOpen = ramFile && offset <= ramFile->size();
            ramCursor = offset;
            return ramChunkOpen;
        }
        sdChunk = SD.open(PATH, "r+");
        if (!sdChunk || !sdChunk.seek(offset)) {
            if (sdChunk) sdChunk.close();
            return false;
        }
        return true;
    }

    bool write(const uint8_t *data, size_t len) {
        if (inRam()) {
            if (!ramChunkOpen || ramCursor + len > ramFile->size()) return false;
            std::copy(data, data + len, ramFile->begin() + ramCursor);
            ramCursor += len;
            return true;
        }
        return sdChunk && sdChunk.write(data, len) == len;
    }

    void closeChunk() {
        ramChunkOpen = false;
        if (sdChunk) sdChunk.close();
    }

    size_t currentSize() {
        if (inRam()) {
            return ramFile ? ramFile->size() : 0;
        }
        File f = SD.open(PATH);
        if (!f) return 0;
        const size_t sz = f.size();
        f.close();
        return sz;
    }

    std::unique_ptr<Stream> open() {
        if (inRam()) {
            if (!ramFile || ramFile->empty()) return nullptr;
            return std::unique_ptr<Stream>(new RamStream(ramFile));
        }
        File f = SD.open(activePath);
        if (!f || !f.available()) return nullptr;
        return std::unique_ptr<Stream>(new File(f));
    }

    bool readHeader(CommandHeader &header, String &error) {
        std::unique_ptr<Stream> f = open();
        if (!f) {
            error = "No File";
            return false;
        }
        String dLine = f->readStringUntil('\n');
        String hLine = f->readStringUntil('\n');
        try {
            header = parseCommandHeader(dLine.c_str(), hLine.c_str());
        } catch (const std::exception &e) {
            error = e.what();
            return false;
        }
        return true;
    }

    void send(AsyncWebServerRequest *request) {
        if (!inRam()) {
            AsyncWebServerResponse *response = request->beginResponse(SD, activePath, "text/plain");
            if (!response) {
                request->send(503, "text/plain", "Out of memory");
                return;
            }
            response->addHeader("Cache-Control", HttpCache::NO_STORE);
            request->send(response);
            return;
        }
        std::shared_ptr<const Buffer> data = ramFile;
        if (!data) {
            request->send(404, "text/plain", "No drawing");
            return;
        }
        AsyncWebServerResponse *response = request->beginResponse("text/plain", data->size(),
            [data](uint8_t *out, size_t maxLen, size_t index) -> size_t {
                const size_t n = std::min(maxLen, data->size() - index);
                std::copy(data->begin() + index, data->begin() + index + n, out);
                return n;
            });
        if (!response) {
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("Cache-Control", HttpCache::NO_STORE);
        request->send(response);
    }

    bool moveCurrentTo(const String &destPath) {
        if (inRam() || activePath != PATH || !SD.exists(PATH)) {
            return false;
        }
        if (SD.exists(destPath)) {
            SD.remove(destPath);
        }
        if (!SD.rename(PATH, destPath)) {
            return false;
        }
        activePath = destPath;
        return true;
    }

    bool selectFile(const String &sdPath, String &error) {
        if (inRam()) {
            error = "No SD card";
            return false;
        }
        if (!SD.exists(sdPath)) {
            error = "No cached commands";
            return false;
        }
        File f = SD.open(sdPath);
        if (!f || !f.available()) {
            error = "Cannot open cached commands";
            return false;
        }
        String dLine = f.readStringUntil('\n');
        String hLine = f.readStringUntil('\n');
        f.close();
        try {
            parseCommandHeader(dLine.c_str(), hLine.c_str());
        } catch (const std::exception &e) {
            error = e.what();
            return false;
        }
        activePath = sdPath;
        return true;
    }

    void clearIfPath(const String &sdPath) {
        if (activePath == sdPath) {
            activePath = PATH;
        }
    }
}
