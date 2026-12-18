#ifndef CommandStore_h
#define CommandStore_h
#include <Arduino.h>
#include <ESPAsyncWebServer.h>
#include <memory>
#include "commandheader.h"

// Holds the /commands file of the current drawing. With an SD card mounted, the file is on the card.
// With no card, the file is in RAM: only a small test drawing fits, and a restart erases it.
namespace CommandStore {
    // True when there is no SD card and the file is in RAM.
    bool inRam();

    // The largest file that RAM can hold now. Use it only when inRam() is true.
    size_t ramFreeBytes();

    // Upload. Call startUpload() for the chunk at offset 0, then openChunk() for each chunk,
    // write() for its data, and closeChunk() at its end. On failure, code and message are the
    // HTTP answer.
    bool startUpload(size_t totalBytes, int &code, String &message);
    bool openChunk(size_t offset);
    bool write(const uint8_t *data, size_t len);
    void closeChunk();
    // Byte size of the uploaded /commands file (0 when absent).
    size_t currentSize();

    // The file, from its first byte. nullptr when there is no file or it is empty.
    std::unique_ptr<Stream> open();

    // Reads the 2 header lines of the file. False, with the reason in error, when there is no file
    // or the header is bad.
    bool readHeader(CommandHeader &header, String &error);

    // Sends the file as the answer to the request.
    void send(AsyncWebServerRequest *request);

    // Moves the freshly uploaded /commands file to destPath on the SD card and keeps it active.
    bool moveCurrentTo(const String &destPath);

    // Points the store at an existing SD card commands file (e.g. /library/<id>/commands) after
    // validating its 2-line header.
    bool selectFile(const String &sdPath, String &error);

    // Resets the active path back to /commands if it currently points to sdPath.
    void clearIfPath(const String &sdPath);
}

#endif
