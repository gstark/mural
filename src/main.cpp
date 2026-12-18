#include <Arduino.h>
#include <WiFiManager.h>
#include <AsyncTCP.h>
#include <ESPAsyncWebServer.h>
#include <FS.h>
#include <LittleFS.h>
#include <SPI.h>
#include <SD.h>
#include <Wire.h>
#include <ESPmDNS.h>
#include <ArduinoOTA.h>
#include "movement.h"
#include "runner.h"
#include "pen.h"
#include "display.h"
#include "sdcard.h"
#include "commandstore.h"
#include "shiftregister.h"
#include "portalhtml.h"
#include "phases/phasemanager.h"
#include "phases/pencalibrationphase.h"
#include "phases/commandhandlingphase.h"
#include "debuglog.h"
#include "httpcache.h"
#include "library.h"
#include "places.h"
#include "crashinfo.h"
#include "ArduinoJson.h"
#include <cerrno>
#include <cstdint>

AsyncWebServer server(80);
// Server-sent events: the board sends the drawing status to every open web page. The page sends
// nothing back on this connection.
AsyncEventSource events("/events");
constexpr unsigned long DRAWING_STATUS_INTERVAL_MS = 500;

Movement *movement;
Runner *runner;
Pen *pen;
Display *display;

PhaseManager* phaseManager;

// The screen that the display shows when Mural waits for the web UI.
String readyIpAddress;
bool readyInHotspot = false;
void showReadyScreen() {
    if (readyInHotspot) {
        display->showHotspotReady(readyIpAddress);
    } else {
        display->showConnected(readyIpAddress);
    }
}

void logRequest(AsyncWebServerRequest *request);

// Reads a positive 32-bit decimal ID. Returns false for an empty, non-numeric, zero or too large value.
bool parseDrawingId(const String &raw, uint32_t &out) {
    if (raw.isEmpty()) return false;
    const char *s = raw.c_str();
    if (*s < '0' || *s > '9') return false;
    errno = 0;
    char *end = nullptr;
    unsigned long v = strtoul(s, &end, 10);
    if (errno != 0 || end == s || *end != '\0' || v == 0 || v > UINT32_MAX) return false;
    out = (uint32_t)v;
    return true;
}

// Pause, resume and stop take the drawing ID and answer 409 when no drawing runs or another drawing
// runs. A stale page then reads /getState instead of acting on someone else's drawing.
void handleDrawingControl(AsyncWebServerRequest *request, void (Runner::*action)()) {
    logRequest(request);
    uint32_t id = 0;
    if (!parseDrawingId(request->arg("id"), id)) {
        request->send(400, "text/plain", "Missing or invalid drawing ID");
        return;
    }
    if (!runner->isRunning()) {
        request->send(409, "text/plain", "No drawing runs");
        return;
    }
    if (id != runner->getDrawingId()) {
        request->send(409, "text/plain", "Another drawing runs");
        return;
    }
    (runner->*action)();
    request->send(200, "text/plain", "OK");
}

void notFound(AsyncWebServerRequest *request)
{
    request->send(404, "text/plain", "Not found");
}

// While Mural draws, the web server reports, and it takes pause, resume and stop. These requests
// are safe then: they do not move the motors from the web server, and they do not read the SD
// card, which the runner reads the drawing from.
bool allowedWhileDrawing(AsyncWebServerRequest *request) {
    const String &url = request->url();
    // Qualify with AsyncWebRequestMethod: WiFiManager pulls in WebServer's enum http_method
    // (HTTP_GET=1, HTTP_POST=3), whereas ESPAsyncWebServer uses bitmasks (1<<1, 1<<3).
    if (request->method() == AsyncWebRequestMethod::HTTP_POST) {
        return url == "/pauseDrawing" || url == "/resumeDrawing" || url == "/stopDrawing";
    }
    if (request->method() != AsyncWebRequestMethod::HTTP_GET) return false;
    return !url.startsWith("/lib") && !url.startsWith("/places") && !url.startsWith("/downloadCommands")
        && !url.startsWith("/coredump");
}

// Sends the progress, the position and the pen state to the open web pages, from memory only.
void IRAM_ATTR publishDrawingStatus() {
    static unsigned long lastMs = 0;
    if (!runner->isRunning()) return;
    const unsigned long now = millis();
    if (now - lastMs < DRAWING_STATUS_INTERVAL_MS) return;
    lastMs = now;
    if (events.count() == 0) return;   // after the time check: count() takes a lock, and loop() makes the steps
    const Movement::DebugSnapshot m = movement->debugSnapshot();
    char json[256];
    snprintf(json, sizeof(json), "{\"id\":%lu,\"progress\":%d,\"commandIndex\":%lu,\"x\":%.1f,\"y\":%.1f,\"penDown\":%s,\"width\":%.1f,\"height\":%.1f,\"paused\":%s,\"returningHome\":%s}",
             (unsigned long)runner->getDrawingId(), runner->getProgress(), (unsigned long)runner->getCommandIndex(),
             m.x, m.y, pen->isDown() ? "true" : "false", movement->getWidth(), runner->getHeight(),
             runner->isPaused() ? "true" : "false", runner->isReturningHome() ? "true" : "false");
    events.send(json, "drawing", now);
}

void handleUpload(AsyncWebServerRequest *request, String filename, size_t index, uint8_t *data, size_t len, bool final) {
    phaseManager->getCurrentPhase()->handleUpload(request, filename, index, data, len, final);
}

void handleGetState(AsyncWebServerRequest *request) {
    phaseManager->respondWithState(request);
}

// Logs each UI action with its form parameters and the phase that receives it.
void logRequest(AsyncWebServerRequest *request) {
    String params;
    for (size_t i = 0; i < request->params(); i++) {
        const AsyncWebParameter *p = request->getParam(i);
        if (p->isFile()) continue;
        params += " " + p->name() + "=" + p->value();
    }
    dlog("HTTP %s%s [phase %s]", request->url().c_str(), params.c_str(),
         phaseManager->getCurrentPhase()->getName());
    // For the OLED: the path and the parameter values, for example "penTo up".
    String text = request->url().substring(1);
    for (size_t i = 0; i < request->params(); i++) {
        const AsyncWebParameter *p = request->getParam(i);
        if (!p->isFile()) text += " " + p->value();
    }
    display->setLastCommand(text);
}

// GET /debug?since=N: log lines newer than N, plus a live motion snapshot.
void handleDebug(AsyncWebServerRequest *request) {
    uint32_t since = 0;
    if (request->hasParam("since")) {
        since = strtoul(request->getParam("since")->value().c_str(), nullptr, 10);
    }
    static DebugLog::Entry entries[DebugLog::CAPACITY];   // static: too large for the async task stack
    const int n = DebugLog::copySince(since, entries, DebugLog::CAPACITY);

    DynamicJsonBuffer jsonBuffer;
    JsonObject &root = jsonBuffer.createObject();
    root["uptimeMs"] = millis();
    root["phase"] = phaseManager->getCurrentPhase()->getName();
    root["freeHeap"] = ESP.getFreeHeap();
    root["resetReason"] = CrashInfo::resetReason();
    root["coreDump"] = CrashInfo::hasCoreDump();
    const Movement::DebugSnapshot m = movement->debugSnapshot();
    JsonObject &motion = root.createNestedObject("motion");
    motion["moving"] = m.moving;
    motion["homed"] = m.homed;
    motion["x"] = m.x;
    motion["y"] = m.y;
    motion["leftPos"] = m.leftPos;
    motion["leftTarget"] = m.leftTarget;
    motion["leftSpeed"] = m.leftSpeed;
    motion["rightPos"] = m.rightPos;
    motion["rightTarget"] = m.rightTarget;
    motion["rightSpeed"] = m.rightSpeed;
    JsonArray &lines = root.createNestedArray("lines");
    for (int i = 0; i < n; i++) {
        JsonObject &line = lines.createNestedObject();
        line["seq"] = entries[i].seq;
        line["ms"] = entries[i].ms;
        line["msg"] = entries[i].msg;
    }
    String body;
    if (!body.reserve(root.measureLength() + 1)) {
        request->send(503, "text/plain", "Out of memory");
        return;
    }
    root.printTo(body);
    AsyncWebServerResponse *response = request->beginResponse(200, "application/json", body);
    if (!response) {
        request->send(503, "text/plain", "Out of memory");
        return;
    }
    response->addHeader("Cache-Control", HttpCache::NO_STORE);
    request->send(response);
}

const char *HOTSPOT_SSID = "Mural";

// Survives ESP.restart() but not a power cycle, so "use without WiFi" only applies to the next boot.
// RTC memory holds garbage after power-on, hence the magic value rather than a plain bool.
const uint32_t HOTSPOT_BOOT_MAGIC = 0x4D555241; // "MURA"
RTC_NOINIT_ATTR uint32_t hotspotBootFlag;

void setup()
{
#if defined(MURAL_BOARD_MKS_DLC32)
    // The shift register outputs (motor step/dir/enable) are undefined after power-on, so
    // latch all outputs low (motors enabled and holding) before anything else.
    ShiftRegister::begin();
#endif

    delay(10);
    Serial.setTxBufferSize(4096);   // log lines must not block loop() and the stepping
    Serial.begin(115200);
    DebugLog::begin();
    dlog("Mural starting");
    CrashInfo::logBoot();

    if (!LittleFS.begin(true)) {
        Serial.println("An Error has occurred while mounting LittleFS");
        return;
    }

    display = new Display();
    display->showStarting();
    Serial.println("Initialized display");

    if (initSdCard(display)) {
        Serial.println("Initialized SD card");
    }

    // initialize movement right away or the motors can start creeping due to floating output
    movement = new Movement(display);
    Serial.println("Initialized steppers");
    movement->wiggleMotors();

    // Consume the flag so any later restart goes back to the normal WiFi flow
    bool hotspotMode = hotspotBootFlag == HOTSPOT_BOOT_MAGIC;
    hotspotBootFlag = 0;

    String ipAddress;
    if (hotspotMode) {
        Serial.println("Running without WiFi, starting hotspot");
        WiFi.mode(WIFI_AP);
        WiFi.softAP(HOTSPOT_SSID);
        ipAddress = WiFi.softAPIP().toString();
    } else {
        WiFiManager wifiManager;

        bool resetAfterConnect = false;
        std::function<void()> serverCallback = [&] () {
            resetAfterConnect = true;
            // Lets the user skip WiFi setup and run Mural off its own hotspot after a restart
            wifiManager.server->on("/offline", HTTP_POST, [&] () {
                hotspotBootFlag = HOTSPOT_BOOT_MAGIC;
                wifiManager.server->send(200, "text/html", OFFLINE_PAGE_HTML);
                wifiManager.stopConfigPortal();
            });
        };

        wifiManager.setConnectTimeout(20);
        applyPortalTheme(wifiManager);
        wifiManager.setWebServerCallback(serverCallback);
        wifiManager.setAPCallback([](WiFiManager*) {
            display->showHotspot();
        });

        display->showConnecting();
        Serial.println("Connecting to wifi");

        wifiManager.autoConnect(HOTSPOT_SSID);

        if (resetAfterConnect) {
            Serial.println(hotspotBootFlag == HOTSPOT_BOOT_MAGIC
                ? "Hotspot mode chosen in captive portal, restarting..."
                : "Connected to WiFi through captive portal, restarting...");
            ESP.restart();
        }

        Serial.println("Connected to wifi");
        ipAddress = WiFi.localIP().toString();
    }

    MDNS.begin("mural");

    Serial.println("Started mDNS for mural");

    // Over-the-air updates, on every board. platformio.ini has an upload env for them only for the
    // MKS DLC32 (pio run -e mks_dlc32_ota -t upload / uploadfs). mDNS already runs.
    ArduinoOTA.setHostname("mural");
    ArduinoOTA.setMdnsEnabled(false);
    ArduinoOTA.onStart([]() {
        dlog(ArduinoOTA.getCommand() == U_FLASH ? "OTA firmware update started" : "OTA web UI update started");
        LittleFS.end();
    });
    ArduinoOTA.onError([](ota_error_t error) {
        dlog("OTA update failed: error %u", (unsigned) error);
    });
    ArduinoOTA.begin();

    pen = new Pen();
    Serial.println("Initialized servo");

    runner = new Runner(movement, pen, display);
    Serial.println("Initialized runner");
    // Mural keeps its position: the next drawing needs no new homing. The commands of this drawing
    // are done, so the next homing goes to the drawing step, not to the pen.
    runner->beforeIdle = [] {
        phaseManager->setCommandsReady(false);
        phaseManager->setPhase(PhaseManager::SvgSelect);
    };
    runner->onFinished = [](uint32_t id, bool stoppedEarly, bool atHome, const String &error) {
        showReadyScreen();
        DynamicJsonBuffer jsonBuffer;
        JsonObject &root = jsonBuffer.createObject();
        root["id"] = id;
        root["done"] = true;
        root["stopped"] = stoppedEarly;
        root["atHome"] = atHome;
        if (!error.isEmpty()) root["error"] = error;
        String json;
        root.printTo(json);
        events.send(json.c_str(), "drawing", millis());
    };

    server.addMiddleware([](AsyncWebServerRequest *request, ArMiddlewareNext next) {
        if (runner->isRunning() && !allowedWhileDrawing(request)) {
            request->send(409, "text/plain", "Mural is drawing");
            return;
        }
        next();
    });
    server.addHandler(&events);

    server.on("/command", HTTP_POST, [](AsyncWebServerRequest *request) {
        if (!CommandHandlingPhase::isJogKeepAlive(request, movement)) logRequest(request);
        phaseManager->getCurrentPhase()->handleCommand(request);
    });

    server.on("/setTopDistance", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->setTopDistance(request); });

    server.on("/setPulleyDiameter", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->setPulleyDiameter(request); });

    server.on("/extendToHome", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->extendToHome(request); });

    server.on("/setServo", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->setServo(request); });

    server.on("/setPenDistance", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->setPenDistance(request); });

#if MURAL_PEN_PUSHER
    // Pusher pen mechanism: move to a named position ('up', 'insert', 'down'). Not while Mural moves.
    server.on("/penTo", HTTP_POST, [](AsyncWebServerRequest *request) {
        logRequest(request);
        if (movement->isMoving() || phaseManager->isTracing()) { request->send(409, "text/plain", "Mural is moving"); return; }
        String position = request->arg("position");
        Pen::Position target;
        if (position == "up") {
            target = Pen::Up;
        } else if (position == "insert") {
            target = Pen::Insert;
        } else if (position == "down") {
            target = Pen::Down;
        } else {
            request->send(400, "text/plain", "position must be up, insert or down");
            return;
        }
        int angle = pen->requestMoveTo(target);
        request->send(200, "text/plain", String(angle));
    });
#endif

    // The Home and Pen buttons of the web UI, at any step.
    server.on("/startHoming", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->startHoming(request); });

    server.on("/cancelHoming", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->cancelHoming(request); });

    server.on("/penMove", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); handlePenMove(request, phaseManager, pen, movement, display); });

    server.on("/savePen", HTTP_POST, [](AsyncWebServerRequest *request) {
        logRequest(request);
        if (movement->isMoving() || phaseManager->isTracing()) { request->send(409, "text/plain", "Mural is moving"); return; }
        if (savePen(request, pen)) handleGetState(request);
    });

    server.on("/estepsCalibration", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->estepsCalibration(request); });

    server.on("/doneWithPhase", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->doneWithPhase(request); });

    server.on("/run", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->run(request); });

    server.on("/traceFrame", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->traceFrame(request); });

    server.on("/drawRegistrationMarks", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->drawRegistrationMarks(request); });

    server.on("/stopTrace", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->stopTrace(request); });

    // While Mural draws. The runner acts on them between two moves of at most 1 mm.
    server.on("/pauseDrawing", HTTP_POST, [](AsyncWebServerRequest *request)
              { handleDrawingControl(request, &Runner::pause); });

    server.on("/resumeDrawing", HTTP_POST, [](AsyncWebServerRequest *request)
              { handleDrawingControl(request, &Runner::resume); });

    server.on("/stopDrawing", HTTP_POST, [](AsyncWebServerRequest *request)
              { handleDrawingControl(request, &Runner::stop); });

    server.on("/resume", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->getCurrentPhase()->resumeTopDistance(request); });

    server.on("/goBack", HTTP_POST, [](AsyncWebServerRequest *request)
              { logRequest(request); phaseManager->goBack(request); });

    server.on("/displayPrompt", HTTP_POST, [](AsyncWebServerRequest *request) {
        if (request->hasParam("clear", true) && request->getParam("clear", true)->value() == "1") {
            showReadyScreen();
            request->send(200, "text/plain", "OK");
            return;
        }
        String line1 = request->hasParam("line1", true) ? request->getParam("line1", true)->value() : "";
        String line2 = request->hasParam("line2", true) ? request->getParam("line2", true)->value() : "";
        bool blink = !request->hasParam("blink", true) || request->getParam("blink", true)->value() != "0";
        if (line1.isEmpty() && line2.isEmpty()) {
            showReadyScreen();
            request->send(200, "text/plain", "OK");
            return;
        }
        dlog("HTTP /displayPrompt line1=%s line2=%s blink=%d", line1.c_str(), line2.c_str(), blink ? 1 : 0);
        display->showPrompt(line1, line2, blink);
        request->send(200, "text/plain", "OK");
    });

    server.on("/getState", HTTP_GET, [](AsyncWebServerRequest *request)
              { handleGetState(request); });

    server.on("/debug", HTTP_GET, [](AsyncWebServerRequest *request)
              { handleDebug(request); });

    // The web UI asks this every few seconds to see if the board is reachable. The answer is the
    // uptime in ms: a lower value than before tells the UI that the board restarted.
    server.on("/ping", HTTP_GET, [](AsyncWebServerRequest *request) {
        AsyncWebServerResponse *response = request->beginResponse(200, "text/plain", String(millis()));
        if (!response) {
            request->send(503, "text/plain", "Out of memory");
            return;
        }
        response->addHeader("Cache-Control", HttpCache::NO_STORE);
        request->send(response);
    });

    server.on(
        "/uploadCommands", HTTP_POST,
        [](AsyncWebServerRequest *request) {
            if (!phaseManager->answerFailedUpload(request)) handleGetState(request);
        },
        handleUpload
    );

    server.on(
        "/downloadCommands", HTTP_GET,
        [](AsyncWebServerRequest *request) {
            CommandStore::send(request);
        }
    );

    phaseManager = new PhaseManager(movement, pen, runner, display);

    // A save while Mural draws would write to the SD card that the runner reads.
    Library::registerRoutes(server, phaseManager, [] { return runner->isRunning(); });
    Places::registerRoutes(server);
    CrashInfo::registerRoutes(server);

    // Last: handlers match in the order they are added. Registered first, the static handler
    // tried 4 LittleFS paths for every API call and logged a "does not exist" error for each.
    // Hashed build bundles under /assets/ never change at the same URL, so browsers can cache them
    // immutably without revalidating; index.html and /worker/ revalidate via ETag/If-None-Match.
    server.serveStatic("/assets/", LittleFS, "/www/assets/").setCacheControl(HttpCache::IMMUTABLE);
    server.serveStatic("/", LittleFS, "/www/").setDefaultFile("index.html").setCacheControl(HttpCache::REVALIDATE);

    server.onNotFound(notFound);

    Serial.println("Finished setting up the server");

    server.begin();
    dlog("Server started");

    readyIpAddress = ipAddress;
    readyInHotspot = hotspotMode;
    showReadyScreen();
}

// The functions that run in each pass of loop() while the motors move are in instruction RAM
// (IRAM_ATTR). Code in flash runs through a small cache with 2 ways. When 3 functions of the
// loop share a cache set, each pass reads the flash again: one build on 2026-12-03 made a pass
// take 36 us and not 13 us, and a zig-zag line 5 % longer.
void IRAM_ATTR loop()
{
    movement->runSteppers();
    pen->update();
    // Wait for a queued pen-up move from the web UI before a drawing starts moving.
    if (!pen->isMoving()) {
        runner->run();
    }
    publishDrawingStatus();
    phaseManager->getCurrentPhase()->loopPhase();

    // An update blocks loop() for its whole transfer, so the steppers would stop mid-move.
    if (!movement->isMoving() && !pen->isMoving() && !phaseManager->isTracing()) {
        ArduinoOTA.handle();
    }
}
