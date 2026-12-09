#include "library.h"
#include "commandstore.h"
#include "phases/phasemanager.h"
#include <SD.h>
#include "ArduinoJson.h"
#include "debuglog.h"

namespace {
    PhaseManager *manager = nullptr;
    std::function<bool()> busy;   // true while Mural draws

    const char *ROOT = "/library";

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
        ensureRoot();
        AsyncResponseStream *response = request->beginResponseStream("application/json");
        response->print('[');
        bool first = true;
        int count = 0;
        File root = SD.open(ROOT);
        File entry = root.openNextFile();
        while (entry) {
            if (entry.isDirectory()) {
                File meta = SD.open(entryDir(entry.name()) + "/meta.json");
                if (meta) {
                    if (!first) response->print(',');
                    first = false;
                    while (meta.available()) {
                        response->write((char)meta.read());
                    }
                    meta.close();
                    count++;
                }
            }
            entry.close();
            entry = root.openNextFile();
        }
        root.close();
        response->print(']');
        request->send(response);
        dlog("Library list: %d entries", count);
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
        }
    }

    void handleSaveDone(AsyncWebServerRequest *request) {
        const String id = request->hasParam("id") ? request->getParam("id")->value() : "";
        if (!validId(id) || !SD.exists(entryDir(id) + "/meta.json")) {
            request->send(400, "text/plain", "Library save failed");
            return;
        }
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
        File in = SD.open(path);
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
    server.serveStatic("/lib/", SD, "/library/").setCacheControl("no-cache");
}
