#include "display.h"
#include "board.h"
#include <Adafruit_SSD1306.h>

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 32
#define TEXT_HEIGHT 8

Display::Display() {
    auto i2c_valid = Wire.begin(I2C_SDA_PIN, I2C_SCL_PIN);
    Serial.printf("I2C on SDA %d / SCL %d: %d\n", I2C_SDA_PIN, I2C_SCL_PIN, i2c_valid);
    display = new Adafruit_SSD1306(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire, -1);
    if (!display->begin(SSD1306_SWITCHCAPVCC, 0x3C)) {
        Serial.println(F("SSD1306 allocation failed"));
        throw std::invalid_argument("not ready");
    }
    display->setRotation(0);
    display->clearDisplay();
    display->setTextColor(WHITE);
    display->setTextSize(1);
    display->setTextWrap(false);
    display->display();
    // Core 0: loop() and the steps run on core 1.
    xTaskCreatePinnedToCore(taskLoop, "display", 4096, this, 1, &task, 0);
}

void Display::taskLoop(void *self) {
    auto *d = static_cast<Display *>(self);
    constexpr TickType_t BLINK_HALF_PERIOD = pdMS_TO_TICKS(500);  // 500 ms normal + 500 ms inverse = 1 Hz
    bool blinking = false;
    bool inverted = false;
    TickType_t lastToggle = 0;
    for (;;) {
        TickType_t wait = portMAX_DELAY;
        if (blinking) {
            const TickType_t elapsed = xTaskGetTickCount() - lastToggle;
            wait = elapsed >= BLINK_HALF_PERIOD ? 0 : (BLINK_HALF_PERIOD - elapsed);
        }
        ulTaskNotifyTake(pdTRUE, wait);
        portENTER_CRITICAL(&d->mux);
        const bool pending = d->pending;
        const Screen s = d->screen;
        char last[TEXT_LEN];
        strlcpy(last, d->lastCommand, sizeof(last));
        d->pending = false;
        portEXIT_CRITICAL(&d->mux);
        if (pending) {
            if (s.drawing) {
                d->drawDrawing(s.progress, s.lines[0]);
            } else {
                const char *lines[3] = {s.lines[0], s.lines[1], last};
                int n = s.lineCount;
                if (s.withLastCommand && last[0] != '\0') {
                    lines[n++] = last;
                }
                d->drawLines(lines, n);
            }
            if (inverted) {
                d->display->invertDisplay(false);
                inverted = false;
            }
            blinking = s.blink;
            if (blinking) {
                lastToggle = xTaskGetTickCount();
            } else {
                vTaskDelay(pdMS_TO_TICKS(100));   // at most 10 screens a second; the last one wins
            }
        } else if (blinking && (xTaskGetTickCount() - lastToggle >= BLINK_HALF_PERIOD)) {
            inverted = !inverted;
            d->display->invertDisplay(inverted);
            lastToggle = xTaskGetTickCount();
        }
    }
}

void Display::show(const String &line1, const String &line2, bool withLastCommand) {
    portENTER_CRITICAL(&mux);
    screen.drawing = false;
    strlcpy(screen.lines[0], line1.c_str(), TEXT_LEN);
    strlcpy(screen.lines[1], line2.c_str(), TEXT_LEN);
    screen.lineCount = line2.isEmpty() ? 1 : 2;
    screen.withLastCommand = withLastCommand;
    screen.blink = false;
    pending = true;
    portEXIT_CRITICAL(&mux);
    xTaskNotifyGive(task);
}

void Display::showPrompt(const String &line1, const String &line2, bool blink) {
    portENTER_CRITICAL(&mux);
    screen.drawing = false;
    // 21 characters fill one line cleanly without horizontal clipping.
    strlcpy(screen.lines[0], line1.c_str(), 22);
    strlcpy(screen.lines[1], line2.c_str(), 22);
    screen.lineCount = line2.isEmpty() ? 1 : 2;
    screen.withLastCommand = false;
    screen.blink = blink;
    pending = true;
    portEXIT_CRITICAL(&mux);
    xTaskNotifyGive(task);
}

void Display::setLastCommand(const String &text) {
    portENTER_CRITICAL(&mux);
    // 21 characters fill one line.
    strlcpy(lastCommand, text.c_str(), 22);
    const bool notify = screen.withLastCommand;
    if (notify) pending = true;
    portEXIT_CRITICAL(&mux);
    if (notify) xTaskNotifyGive(task);
}

void Display::drawLines(const char *lines[], int n) {
    display->clearDisplay();
    int16_t x1, y1;
    uint16_t w, h;
    int zoneH = SCREEN_HEIGHT / n;
    for (int i = 0; i < n; i++) {
        int y = i * zoneH + (zoneH - TEXT_HEIGHT) / 2;
        display->getTextBounds(lines[i], 0, 0, &x1, &y1, &w, &h);
        display->setCursor((SCREEN_WIDTH - w) / 2, y);
        display->print(lines[i]);
    }
    display->display();
}

void Display::showStarting() {
    show("Starting up...", "", false);
}

void Display::showConnecting() {
    show("Connecting", "to WiFi...", false);
}

void Display::showHotspot() {
    show("Connect to hotspot", "SSID: Mural", false);
}

void Display::showHotspotReady(String ipAddress) {
    show("SSID: Mural", "http://" + ipAddress, true);
}

void Display::showConnected(String ipAddress) {
    show(ipAddress, "http://mural.local", true);
}

void Display::showCalibration(double x, double y) {
    show("X:" + String(x, 1) + " Y:" + String(y, 1), "", true);
}

void Display::showNoCard() {
    show("NO CARD", "", false);
}

void Display::showFormatCountdown(int secondsLeft) {
    show("Formatting SD in", String(secondsLeft) + "s...", false);
}

void Display::showFormatting() {
    show("Formatting", "SD Card...", false);
}

void Display::showDrawing(int progress, const char *command) {
    portENTER_CRITICAL(&mux);
    screen.drawing = true;
    screen.progress = progress;
    strlcpy(screen.lines[0], command, TEXT_LEN);
    screen.withLastCommand = false;
    screen.blink = false;
    pending = true;
    portEXIT_CRITICAL(&mux);
    xTaskNotifyGive(task);
}

// Top: a progress bar with the percent in it. Bottom: the command that Mural does now.
void Display::drawDrawing(int progress, const char *command) {
    display->clearDisplay();

    const int barHeight = 12;
    display->drawRect(0, 0, SCREEN_WIDTH, barHeight, WHITE);
    int fillWidth = (SCREEN_WIDTH - 2) * progress / 100;
    if (fillWidth > 0) {
        display->fillRect(1, 1, fillWidth, barHeight - 2, WHITE);
    }

    String label = String(progress) + "%";
    int16_t x1, y1;
    uint16_t w, h;
    display->getTextBounds(label, 0, 0, &x1, &y1, &w, &h);
    display->setCursor((SCREEN_WIDTH - w) / 2, (barHeight - h) / 2 - y1);
    display->setTextColor(INVERSE);
    display->print(label);
    display->setTextColor(WHITE);

    // Two lines of 21 characters. The command text breaks at its first '\n'.
    const char *newline = strchr(command, '\n');
    String first = newline ? String(command).substring(0, newline - command) : String(command);
    display->setCursor(0, 14);
    display->print(first);
    if (newline) {
        display->setCursor(0, 24);
        display->print(newline + 1);
    }

    display->display();
}
