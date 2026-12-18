#include "library.h"
#include "commandstore.h"
#include "httpcache.h"
#include "phases/phasemanager.h"
#include <SD.h>
#include "ArduinoJson.h"
#include "debuglog.h"
#include <algorithm>
#include <atomic>
#include <memory>
#include <new>
#include <vector>

namespace {
    PhaseManager *manager = nullptr;
    std::function<bool()> busy;   // true while Mural draws

    const char *ROOT = "/library";
    constexpr size_t LIB_FILE_BUFFER_BYTES = 512;
    constexpr int MAX_CONCURRENT_LIB_STREAMS = 3;

    // Limits simultaneous SD-backed /lib/ file transfers so bursts from multiple clients/tabs
    // cannot exhaust ESP32 heap or FatFs descriptors.
    std::atomic<int> activeLibStreams{0};

    // Cached deterministic ETag for GET /libraryList; invalidated whenever the library changes.
    bool listEtagValid = false;
    char listEtag[HttpCache::ETAG_BUF_SIZE] = {0};

    void invalidateListEtag() {
        listEtagValid = false;
    }

    // Ids come from the UI: 4 to 16 lowercase hex characters. This also keeps paths safe.
    bool validId(const String &id) {
        if (id.length() < 4 || id.length() > 16) return false;
        for (size_t i = 0; i < id.length(); i++) {
            const char c = id[i];
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
        return true;
    }

    // Allowed file names inside an entry: meta.json, thumb.png, source.<1-4 alphanumerics>.
    bool validFileName(const String &name) {
        if (name == "meta.json" || name == "thumb.png") return true;
        if (!name.startsWith("source.")) return false;
        const String ext = name.substring(7);
        if (ext.length() < 1 || ext.length() > 4) return false;
        for (size_t i = 0; i < ext.length(); i++) {
            if (!isalnum((unsigned char)ext[i])) return false;
        }
        return true;
    }

    String entryDir(const String &id) {
        return String(ROOT) + "/" + id;
    }

    void ensureRoot() {
        if (!SD.exists(ROOT)) SD.mkdir(ROOT);
    }

    void sendNotModified(AsyncWebServerRequest *request, const char *etag, const char *cacheControl) {
        AsyncWebServerResponse *response = request->beginResponse(304);
        if (!response) {
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("ETag", etag);
        response->addHeader("Cache-Control", cacheControl);
        request->send(response);
    }

    void sendRetryLater(AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(503, "text/plain", "Too many concurrent file requests");
        if (!response) {
            request->send(503, "text/plain", "Busy");
            return;
        }
        response->addHeader("Retry-After", "1");
        response->addHeader("Cache-Control", HttpCache::NO_STORE);
        request->send(response);
    }

    // Wraps AsyncFileResponse so the concurrency slot is always released on completion or abort.
    class GuardedFileResponse : public AsyncFileResponse {
    public:
        GuardedFileResponse(fs::File content, const String &path)
            : AsyncFileResponse(content, path) {
            activeLibStreams.fetch_add(1, std::memory_order_relaxed);
        }
        ~GuardedFileResponse() override {
            activeLibStreams.fetch_sub(1, std::memory_order_relaxed);
        }
    };

    // Deterministic strong ETag from path, size, mtime, and head/tail bytes. Survives board
    // restarts and detects same-size overwrites even when the ESP32 has no RTC clock.
    void computeFileEtag(File &f, const String &sdPath, char out[HttpCache::ETAG_BUF_SIZE]) {
        HttpCache::Fnv1a64 hash;
        const size_t fileSize = f.size();
        hash.updateString(sdPath.c_str());
        hash.updateUint64(fileSize);
        hash.updateUint64(static_cast<uint64_t>(f.getLastWrite()));

        uint8_t sample[256];
        const size_t headLen = std::min(fileSize, sizeof(sample));
        if (headLen > 0) {
            const size_t got = f.read(sample, headLen);
            hash.update(sample, got);
        }
        if (fileSize > sizeof(sample)) {
            const size_t tailLen = std::min(fileSize - sizeof(sample), sizeof(sample));
            if (f.seek(fileSize - tailLen)) {
                const size_t got = f.read(sample, tailLen);
                hash.update(sample, got);
            }
        }
        f.seek(0);
        hash.formatEtag(out);
    }

    // Collects valid sorted entry IDs from /library without opening child directory handles.
    void collectEntryIds(std::vector<String> &ids) {
        ids.clear();
        File root = SD.open(ROOT);
        if (!root || !root.isDirectory()) {
            if (root) root.close();
            return;
        }
        bool isDir = false;
        String fullPath = root.getNextFileName(&isDir);
        while (fullPath.length() > 0) {
            if (isDir) {
                const int slash = fullPath.lastIndexOf('/');
                const String id = slash >= 0 ? fullPath.substring(slash + 1) : fullPath;
                if (validId(id)) {
                    ids.push_back(id);
                }
            }
            isDir = false;
            fullPath = root.getNextFileName(&isDir);
        }
        root.close();
        std::sort(ids.begin(), ids.end());
    }

    // Computes (and caches) a deterministic ETag for /libraryList, optionally returning the
    // sorted list of IDs that have a readable meta.json.
    void computeListEtag(std::vector<String> *validIdsOut) {
        ensureRoot();
        std::vector<String> candidates;
        collectEntryIds(candidates);

        std::vector<String> validIds;
        if (validIdsOut) validIds.reserve(candidates.size());

        HttpCache::Fnv1a64 hash;
        uint8_t buf[256];
        for (const String &id : candidates) {
            File meta = SD.open(entryDir(id) + "/meta.json", "r");
            if (!meta || meta.isDirectory() || meta.size() == 0) {
                if (meta) meta.close();
                continue;
            }
            meta.setBufferSize(LIB_FILE_BUFFER_BYTES);
            hash.updateString(id.c_str());
            hash.updateUint64(meta.size());
            while (true) {
                const size_t n = meta.read(buf, sizeof(buf));
                if (n == 0) break;
                hash.update(buf, n);
            }
            meta.close();
            if (validIdsOut) validIds.push_back(id);
        }
        hash.formatEtag(listEtag);
        listEtagValid = true;
        if (validIdsOut) *validIdsOut = std::move(validIds);
    }

    // Streams the JSON array of meta.json files one file at a time with constant RAM,
    // avoiding AsyncResponseStream's byte-by-byte cbuf reallocation.
    struct ListStreamState {
        std::vector<String> ids;
        size_t index = 0;
        bool wroteAny = false;
        bool openedBracket = false;
        bool closedBracket = false;
        File currentMeta;

        ~ListStreamState() {
            if (currentMeta) currentMeta.close();
        }

        size_t fill(uint8_t *out, size_t maxLen) {
            if (maxLen == 0 || closedBracket) return 0;
            size_t written = 0;

            if (!openedBracket) {
                out[written++] = '[';
                openedBracket = true;
            }

            while (written < maxLen) {
                if (!currentMeta) {
                    if (index >= ids.size()) {
                        out[written++] = ']';
                        closedBracket = true;
                        break;
                    }
                    const String path = entryDir(ids[index++]) + "/meta.json";
                    File f = SD.open(path, "r");
                    if (!f || f.isDirectory() || f.size() == 0) {
                        if (f) f.close();
                        continue;
                    }
                    f.setBufferSize(LIB_FILE_BUFFER_BYTES);
                    if (wroteAny) {
                        out[written++] = ',';
                    }
                    wroteAny = true;
                    currentMeta = f;
                    if (written >= maxLen) break;
                }

                const size_t n = currentMeta.read(out + written, maxLen - written);
                if (n > 0) {
                    written += n;
                } else {
                    currentMeta.close();
                }
            }
            return written;
        }
    };

    void removeEntry(const String &dir) {
        File d = SD.open(dir);
        if (!d) return;
        File f = d.openNextFile();
        while (f) {
            const String path = dir + "/" + f.name();
            f.close();
            SD.remove(path);
            f = d.openNextFile();
        }
        d.close();
        SD.rmdir(dir);
    }

    void handleList(AsyncWebServerRequest *request) {
        const String inm = request->hasHeader("If-None-Match") ? request->header("If-None-Match") : String();
        if (listEtagValid && inm.length() > 0 && HttpCache::etagMatches(inm.c_str(), listEtag)) {
            sendNotModified(request, listEtag, HttpCache::REVALIDATE);
            return;
        }

        std::vector<String> ids;
        computeListEtag(&ids);
        if (inm.length() > 0 && HttpCache::etagMatches(inm.c_str(), listEtag)) {
            sendNotModified(request, listEtag, HttpCache::REVALIDATE);
            return;
        }

        const int count = static_cast<int>(ids.size());
        auto state = std::make_shared<ListStreamState>();
        state->ids = std::move(ids);

        AsyncWebServerResponse *response = request->beginChunkedResponse(
            "application/json",
            [state](uint8_t *buffer, size_t maxLen, size_t) -> size_t {
                return state->fill(buffer, maxLen);
            });
        if (!response) {
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("ETag", listEtag);
        response->addHeader("Cache-Control", HttpCache::REVALIDATE);
        request->send(response);
        dlog("Library list: %d entries", count);
    }

    // GET /lib/<id>/<file>[?v=<token>]
    void handleLibFile(AsyncWebServerRequest *request) {
        const String &url = request->url();
        constexpr size_t PREFIX_LEN = 5;  // "/lib/"
        if (url.length() <= PREFIX_LEN || !url.startsWith("/lib/")) {
            request->send(404, "text/plain", "Not found");
            return;
        }
        const int slash = url.indexOf('/', PREFIX_LEN);
        if (slash <= static_cast<int>(PREFIX_LEN) || url.indexOf('/', slash + 1) >= 0) {
            request->send(404, "text/plain", "Not found");
            return;
        }
        const String id = url.substring(PREFIX_LEN, slash);
        const String fileName = url.substring(slash + 1);
        if (!validId(id) || !validFileName(fileName)) {
            request->send(404, "text/plain", "Not found");
            return;
        }

        const String sdPath = entryDir(id) + "/" + fileName;
        File f = SD.open(sdPath, "r");
        if (!f || f.isDirectory()) {
            if (f) f.close();
            request->send(404, "text/plain", "Not found");
            return;
        }
        f.setBufferSize(LIB_FILE_BUFFER_BYTES);

        const bool versioned = request->hasParam("v") &&
                               HttpCache::isSafeVersionToken(request->getParam("v")->value().c_str());
        const char *cacheControl = versioned ? HttpCache::IMMUTABLE : HttpCache::REVALIDATE;

        char etag[HttpCache::ETAG_BUF_SIZE];
        computeFileEtag(f, sdPath, etag);

        if (request->hasHeader("If-None-Match") &&
            HttpCache::etagMatches(request->header("If-None-Match").c_str(), etag)) {
            f.close();
            sendNotModified(request, etag, cacheControl);
            return;
        }

        if (activeLibStreams.load(std::memory_order_relaxed) >= MAX_CONCURRENT_LIB_STREAMS) {
            f.close();
            sendRetryLater(request);
            return;
        }

        GuardedFileResponse *response = new (std::nothrow) GuardedFileResponse(f, sdPath);
        if (!response) {
            f.close();
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("ETag", etag);
        response->addHeader("Cache-Control", cacheControl);
        request->send(response);
    }

    // Called once per chunk of each uploaded file. One request carries several files.
    void handleSaveUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data,
                          size_t len, bool final) {
        if (!index) {
            if (busy && busy()) {
                dlog("Library save refused: Mural is drawing");
                return;
            }
            const String id = request->hasParam("id") ? request->getParam("id")->value() : "";
            if (!validId(id) || !validFileName(filename)) {
                dlog("Library save rejected: id=%s file=%s", id.c_str(), filename.c_str());
                return;
            }
            ensureRoot();
            const String dir = entryDir(id);
            if (!SD.exists(dir)) SD.mkdir(dir);
            request->_tempFile = SD.open(dir + "/" + filename, FILE_WRITE);
        }
        if (len && request->_tempFile) {
            request->_tempFile.write(data, len);
        }
        if (final && request->_tempFile) {
            dlog("Library saved %s (%u bytes)", filename.c_str(), (unsigned)(index + len));
            request->_tempFile.close();
            if (filename == "meta.json") {
                invalidateListEtag();
            }
        }
    }

    void handleSaveDone(AsyncWebServerRequest *request) {
        const String id = request->hasParam("id") ? request->getParam("id")->value() : "";
        if (!validId(id) || !SD.exists(entryDir(id) + "/meta.json")) {
            request->send(400, "text/plain", "Library save failed");
            return;
        }
        invalidateListEtag();
        if (request->hasParam("saveCommands") && request->getParam("saveCommands")->value() == "1") {
            const String dest = entryDir(id) + "/commands";
            if (CommandStore::moveCurrentTo(dest)) {
                dlog("Library cached commands for %s", id.c_str());
                if (manager) manager->updateFreeKb();
            } else {
                dlog("Library could not cache commands for %s", id.c_str());
            }
        }
        request->send(200, "text/plain", "OK");
    }

    void handleSelect(AsyncWebServerRequest *request) {
        if ((busy && busy()) || (manager && manager->isTracing())) {
            request->send(409, "text/plain", "Mural is busy");
            return;
        }
        const String id = request->arg("id");
        if (!validId(id)) {
            request->send(400, "text/plain", "Bad select request");
            return;
        }
        String error;
        if (!CommandStore::selectFile(entryDir(id) + "/commands", error)) {
            request->send(error == "No cached commands" ? 404 : 400, "text/plain", error);
            return;
        }
        dlog("Library selected cached commands for %s", id.c_str());
        manager->setCommandsReady(true);
        manager->setPhase(manager->isHomed() ? PhaseManager::PenCalibration : PhaseManager::RetractBelts);
        manager->respondWithState(request);
    }

    void handleRename(AsyncWebServerRequest *request) {
        const String id = request->arg("id");
        const String name = request->arg("name");
        const String path = entryDir(id) + "/meta.json";
        if (!validId(id) || name.length() == 0 || name.length() > 100 || !SD.exists(path)) {
            request->send(400, "text/plain", "Bad rename request");
            return;
        }
        File in = SD.open(path, "r");
        if (!in) {
            request->send(500, "text/plain", "Cannot read from the SD card");
            return;
        }
        const String text = in.readString();
        in.close();
        DynamicJsonBuffer buffer;
        JsonObject &meta = buffer.parseObject(text);
        if (!meta.success()) {
            request->send(500, "text/plain", "meta.json is not valid JSON");
            return;
        }
        meta["name"] = name;
        // Write a new file, then swap it in, so a power cut cannot leave half a meta.json.
        const String temp = path + ".tmp";
        File out = SD.open(temp, FILE_WRITE);
        if (!out) {
            request->send(500, "text/plain", "Cannot write to the SD card");
            return;
        }
        meta.printTo(out);
        out.close();
        SD.remove(path);
        SD.rename(temp, path);
        invalidateListEtag();
        dlog("Library rename %s -> %s", id.c_str(), name.c_str());
        request->send(200, "text/plain", "OK");
    }

    void handleDelete(AsyncWebServerRequest *request) {
        const String id = request->arg("id");
        if (!validId(id) || !SD.exists(entryDir(id))) {
            request->send(400, "text/plain", "Bad delete request");
            return;
        }
        CommandStore::clearIfPath(entryDir(id) + "/commands");
        removeEntry(entryDir(id));
        invalidateListEtag();
        if (manager) manager->updateFreeKb();
        dlog("Library delete %s", id.c_str());
        request->send(200, "text/plain", "OK");
    }
}

void Library::registerRoutes(AsyncWebServer &server, PhaseManager *phaseManager, std::function<bool()> isBusy) {
    manager = phaseManager;
    busy = isBusy;
    server.on("/libraryList", HTTP_GET, handleList);
    server.on("/librarySave", HTTP_POST, handleSaveDone, handleSaveUpload);
    server.on("/librarySelect", HTTP_POST, handleSelect);
    server.on("/libraryRename", HTTP_POST, handleRename);
    server.on("/libraryDelete", HTTP_POST, handleDelete);
    server.on("/lib/*", HTTP_GET, handleLibFile);
}
